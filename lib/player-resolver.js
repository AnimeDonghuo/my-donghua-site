import {
  toEmbedUrl,
  unwrapIframeSrc,
  getDailymotionVideoId,
  hasDailymotionPlayerId,
  DEFAULT_DM_PLAYER_ID,
  isRumbleUrl,
  isOdyseeUrl,
} from "./embed-url.js";
import { resolveRumbleEmbedUrl } from "./rumble-resolver.js";
import { extractOdyseeVideo } from "./odysee-resolver.js";
import {
  getDmPool,
  fetchViaProxy,
  setDirectStatus,
  loadDmPool,
  saveDmPool,
  touchDmPool,
} from "./dm-proxy.js";
import { connectDB } from "./db.js";
import Setting from "../models/Setting.js";

/**
 * Server-side Dailymotion geo-player resolver (with proxy pool + permanent DB cache).
 *
 * Dailymotion's working iframe player lives on `geo.dailymotion.com`:
 *   - `https://geo.dailymotion.com/player/<player_id>.html?video=<video_id>`
 *     (when the channel/video exposes a custom Studio Player ID via oEmbed,
 *     the Data API `embed_html`/`embed_url`, or the watch page meta tags —
 *     REQUIRED for channels that syndicate only through a Studio player and
 *     return "forbidden" on the generic default player), or
 *   - `https://geo.dailymotion.com/player.html?video=<video_id>`
 *     (Dailymotion's universal default geo-player when no Studio player ID exists).
 *
 * CRITICAL STABILITY GUARANTEES:
 * 1. Resolved `<player_id>` mappings are persisted in MongoDB (`dm_player_id_cache`)
 *    so they survive Koyeb cold restarts and never revert to `"forbidden"` after
 *    the 1-hour in-memory cache expires.
 * 2. Transient request timeouts during SSR races NEVER mark verified proxies
 *    `"offline"` unless a proxy fails 5 consecutive times (preventing proxy-pool
 *    poisoning over time).
 * 3. If all proxies were previously marked `"offline"`, the resolver still tries
 *    the saved proxies with lowest failCount as a self-healing fallback.
 */

const DM_API_BASE = process.env.DM_API_BASE || "https://api.dailymotion.com";
const DM_PAGE_BASE = process.env.DM_PAGE_BASE || "https://www.dailymotion.com";

const PLAYER_ID_SETTING_KEY = "dm_player_id_cache";
const POSITIVE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours in-memory for resolved playerId
const DEFAULT_CONFIRMED_TTL_MS = 30 * 60 * 1000; // 30 minutes when confirmed default player
const NEGATIVE_TTL_MS = 2 * 60 * 1000; // 2 minutes when unconfirmed
const MAX_CACHE_ENTRIES = 1000;
const MAX_DB_PLAYER_IDS = 2000;

const DIRECT_TIMEOUT_MS = 2200;
const RACE_DEADLINE_MS = 1800;
const MAX_RACE_PROXIES = 4;
const MAX_CONSECUTIVE_PROXY_FAILS = 5;

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const cache = new Map(); // videoId -> { url, playerId, at, ttl }
const inflight = new Map(); // videoId -> Promise<string>
const proxyFailStreaks = new Map(); // proxyUrl -> consecutive failure count

let dbPlayerMapLoaded = false;
let dbPlayerMapPromise = null;
const dbPlayerMap = new Map(); // videoId -> playerId (permanent Studio player IDs)
let dbPersistTimer = null;

const lastStatusWrite = { direct: 0, proxies: {} };
const STATUS_WRITE_INTERVAL_MS = 60 * 1000;

function remember(videoId, url, { playerId = null, ttl = POSITIVE_TTL_MS } = {}) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const keys = [...cache.keys()];
    for (const k of keys.slice(0, keys.length - MAX_CACHE_ENTRIES + 1)) {
      cache.delete(k);
    }
  }
  cache.set(videoId, { url, playerId, at: Date.now(), ttl });
}

async function ensureDbPlayerMap() {
  if (dbPlayerMapLoaded) return dbPlayerMap;
  if (dbPlayerMapPromise) return dbPlayerMapPromise;

  dbPlayerMapPromise = (async () => {
    try {
      const conn = await connectDB();
      if (conn) {
        const doc = await Setting.findOne({ key: PLAYER_ID_SETTING_KEY }).lean();
        const entries = doc?.value && typeof doc.value === "object" ? doc.value : {};
        for (const [vid, pid] of Object.entries(entries)) {
          if (vid && typeof pid === "string" && /^[A-Za-z0-9_-]{2,}$/.test(pid)) {
            dbPlayerMap.set(vid, pid);
          }
        }
      }
    } catch {
      // non-fatal if DB unavailable
    } finally {
      dbPlayerMapLoaded = true;
      dbPlayerMapPromise = null;
    }
    return dbPlayerMap;
  })();

  return dbPlayerMapPromise;
}

function scheduleDbPlayerMapPersist() {
  if (!process.env.MONGODB_URI) return;
  if (dbPersistTimer) return;
  dbPersistTimer = setTimeout(async () => {
    dbPersistTimer = null;
    try {
      const conn = await connectDB();
      if (!conn) return;
      // Keep most recent MAX_DB_PLAYER_IDS entries
      const allEntries = [...dbPlayerMap.entries()];
      const trimmed =
        allEntries.length > MAX_DB_PLAYER_IDS
          ? allEntries.slice(allEntries.length - MAX_DB_PLAYER_IDS)
          : allEntries;
      const obj = Object.fromEntries(trimmed);
      await Setting.findOneAndUpdate(
        { key: PLAYER_ID_SETTING_KEY },
        { value: obj, description: "Cached Dailymotion Studio player IDs per video" },
        { upsert: true }
      );
    } catch {
      // ignore background persistence failure
    }
  }, 800);
}

/**
 * Permanently records a discovered Dailymotion Studio `playerId` for `videoId`
 * in both memory and MongoDB so it never degrades back to `player.html`.
 */
export function recordResolvedPlayerId(videoId, playerId) {
  if (!videoId || !playerId || !/^[A-Za-z0-9_-]{2,}$/.test(playerId)) return null;
  const final = `https://geo.dailymotion.com/player/${playerId}.html?video=${videoId}`;
  remember(videoId, final, { playerId, ttl: POSITIVE_TTL_MS });
  if (dbPlayerMap.get(videoId) !== playerId) {
    dbPlayerMap.set(videoId, playerId);
    scheduleDbPlayerMapPersist();
    if (dbPersistTimer && typeof dbPersistTimer.unref === "function") {
      dbPersistTimer.unref();
    }
  }
  return final;
}

async function fetchDirect(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DIRECT_TIMEOUT_MS);
  try {
    return await fetch(url, {
      signal: controller.signal,
      cache: "no-store",
      headers: { "User-Agent": BROWSER_UA, ...headers },
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function doFetch(url, proxyUrl = null, headers = {}) {
  const started = Date.now();
  const res = proxyUrl
    ? await fetchViaProxy(proxyUrl, url, { headers: { "User-Agent": BROWSER_UA, ...headers } })
    : await fetchDirect(url, headers);
  const latencyMs = Date.now() - started;

  if (proxyUrl) {
    if (res && res.status >= 200 && res.status < 500 && res.status !== 403 && res.status !== 407 && res.status !== 429) {
      proxyFailStreaks.set(proxyUrl, 0);
      noteProxy(proxyUrl, true, latencyMs, "");
    } else if (!res || res.status === 407 || res.status >= 502) {
      const fails = (proxyFailStreaks.get(proxyUrl) || 0) + 1;
      proxyFailStreaks.set(proxyUrl, fails);
      // Only mark offline after MAX_CONSECUTIVE_PROXY_FAILS consecutive failures
      // so a single transient timeout never poisons the proxy pool!
      if (fails >= MAX_CONSECUTIVE_PROXY_FAILS) {
        noteProxy(proxyUrl, false, latencyMs, "consecutive proxy timeouts");
      }
    }
  }
  return res;
}

function noteDirect(reachable, latencyMs, error) {
  if (Date.now() - lastStatusWrite.direct < STATUS_WRITE_INTERVAL_MS) return;
  lastStatusWrite.direct = Date.now();
  setDirectStatus({ ok: reachable, latencyMs, error }).catch(() => {});
}

function noteProxy(proxyUrl, reachable, latencyMs, error) {
  if (Date.now() - (lastStatusWrite.proxies[proxyUrl] || 0) < STATUS_WRITE_INTERVAL_MS) return;
  lastStatusWrite.proxies[proxyUrl] = Date.now();
  loadDmPool()
    .then((pool) => {
      const p = pool.proxies.find((x) => x.url === proxyUrl);
      if (!p) return;
      p.lastChecked = Date.now();
      if (reachable) {
        p.status = "online";
        p.lastSuccess = Date.now();
        if (latencyMs > 0) p.latencyMs = latencyMs;
        p.lastError = "";
      } else {
        p.status = "offline";
        p.lastError = error || "unreachable";
      }
      return saveDmPool(pool);
    })
    .then((pool) => {
      if (pool) touchDmPool(pool);
    })
    .catch(() => {});
}

/**
 * Extracts a custom Dailymotion Studio player ID (e.g. `x5poh`, `xbz0m`) from
 * an embed URL, iframe HTML, JSON string, or watch page HTML.
 */
export function extractPlayerIdFromText(raw) {
  if (!raw) return null;
  const normalized = String(raw)
    .replace(/\\u002[fF]/g, "/")
    .replace(/\\\//g, "/");
  const m = normalized.match(/geo\.dailymotion\.com\/player\/([A-Za-z0-9_-]{2,})\.html/i);
  if (m && m[1]) return m[1];
  const mJson = normalized.match(/"player_id"\s*:\s*"([A-Za-z0-9_-]{2,})"/i);
  if (mJson && mJson[1] && mJson[1].toLowerCase() !== "default") return mJson[1];
  return null;
}

/** 1) Official oEmbed endpoint: returns `<iframe src="https://geo.dailymotion.com/player/...">` */
async function lookupViaOembed(videoId, proxyUrl = null) {
  const target = `${DM_PAGE_BASE}/video/${encodeURIComponent(videoId)}`;
  const url = `${DM_PAGE_BASE}/services/oembed?url=${encodeURIComponent(target)}&format=json`;
  try {
    const res = await doFetch(url, proxyUrl, { Accept: "application/json" });
    if (!res || !res.ok) return null;
    const data = await res.json();
    const pid = extractPlayerIdFromText(data?.html);
    if (pid) return { playerId: pid, confirmed: true };
    if (data?.html && /geo\.dailymotion\.com\/player\.html/i.test(data.html)) {
      return { playerId: null, confirmed: true };
    }
    return null;
  } catch {
    return null;
  }
}

/** 2) Public Data API v2 using REAL fields (`id,embed_url,embed_html`) */
async function lookupViaApi(videoId, proxyUrl = null) {
  const url = `${DM_API_BASE}/video/${encodeURIComponent(videoId)}?fields=id,embed_url,embed_html`;
  try {
    const res = await doFetch(url, proxyUrl, { Accept: "application/json" });
    if (!res || !res.ok) return null;
    const data = await res.json();
    const pid =
      extractPlayerIdFromText(data?.embed_html) ||
      extractPlayerIdFromText(data?.embed_url);
    if (pid) return { playerId: pid, confirmed: true };
    if (data?.id) return { playerId: null, confirmed: true };
    return null;
  } catch {
    return null;
  }
}

/** 3) Watch page HTML (`twitter:player` / `og:video:url` / inline player config) */
async function lookupViaPage(videoId, proxyUrl = null) {
  const url = `${DM_PAGE_BASE}/video/${encodeURIComponent(videoId)}`;
  try {
    const res = await doFetch(url, proxyUrl, { Accept: "text/html" });
    if (!res || !res.ok) return null;
    const html = await res.text();
    const pid = extractPlayerIdFromText(html);
    if (pid) return { playerId: pid, confirmed: true };
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves a raw player URL into an embeddable URL.
 *
 * Options:
 *   `deadlineMs` — maximum wait time before returning the geo-player URL while
 *                  continuing resolution in the background (e.g. WatchPage passes
 *                  `{ deadlineMs: 450 }` for instant SSR when uncached, while
 *                  admin/save endpoints use the full deadline).
 */
export async function resolvePlayerUrl(rawUrl, options = {}) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return url;

  // Resolve Rumble watch links (`https://rumble.com/v7j3378-...html`) -> `https://rumble.com/embed/<embedId>/`
  if (isRumbleUrl(url)) {
    const deadlineMs =
      typeof options.deadlineMs === "number" && options.deadlineMs >= 0
        ? options.deadlineMs
        : RACE_DEADLINE_MS;
    return resolveRumbleEmbedUrl(url, { deadlineMs });
  }

  // Normalize & resolve Odysee URLs:
  // - On WatchPage SSR (`deadlineMs === 0`): instant `toEmbedUrl(url)` decoding `%24/embed/`, `%40`, etc.
  // - On Admin Save (`deadlineMs > 0`): resolves to canonical `https://odysee.com/$/embed/<name>/<40-char-claimId>`!
  if (isOdyseeUrl(url)) {
    const deadlineMs =
      typeof options.deadlineMs === "number" && options.deadlineMs >= 0
        ? options.deadlineMs
        : RACE_DEADLINE_MS;
    if (deadlineMs === 0) {
      return toEmbedUrl(url);
    }
    try {
      const resolvedOdy = await Promise.race([
        extractOdyseeVideo(url),
        new Promise((resolve) => setTimeout(() => resolve(null), deadlineMs)),
      ]);
      if (resolvedOdy?.found && resolvedOdy.embedUrl) {
        return resolvedOdy.embedUrl;
      }
    } catch {
      // fall through to synchronous normalization
    }
    return toEmbedUrl(url);
  }

  const id = getDailymotionVideoId(url);
  if (!id) return toEmbedUrl(url); // normalize OK.ru / Odysee watch URLs -> embed URLs; pass others through

  // Only treat a custom Studio `/player/<pid>.html` as final when `<pid>` is NOT
  // just our fallback default (`DEFAULT_DM_PLAYER_ID`), so we can still discover
  // a channel's dedicated player ID if one exists.
  if (hasDailymotionPlayerId(url)) {
    const existingPid = extractPlayerIdFromText(url);
    if (existingPid && existingPid !== DEFAULT_DM_PLAYER_ID) {
      recordResolvedPlayerId(id, existingPid);
      return url;
    }
  }

  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.url;

  // Check persistent MongoDB map (survives Koyeb container restarts & cache expiry!)
  await ensureDbPlayerMap();
  const persistedPid = dbPlayerMap.get(id);
  if (persistedPid) {
    const persistedUrl = `https://geo.dailymotion.com/player/${persistedPid}.html?video=${id}`;
    remember(id, persistedUrl, { playerId: persistedPid, ttl: POSITIVE_TTL_MS });
    return persistedUrl;
  }

  const effectiveDeadline =
    typeof options.deadlineMs === "number" && options.deadlineMs >= 0
      ? options.deadlineMs
      : RACE_DEADLINE_MS;

  const studioFallbackUrl = `https://geo.dailymotion.com/player/${DEFAULT_DM_PLAYER_ID}.html?video=${id}`;

  // CRITICAL FOR KOYEB FREE TIER (`0.1 vCPU` / `512MB RAM`):
  // When `deadlineMs === 0` (WatchPage SSR), return the cached/persisted Studio URL immediately
  // WITHOUT spawning background multi-proxy HTTP + HTML-parsing storms on every page view!
  if (effectiveDeadline === 0) {
    return studioFallbackUrl;
  }

  let job = inflight.get(id);
  if (!job) {
    job = (async () => {
      try {
        let anyConfirmed = false;

        // Stage 1: Try Direct server lookup first (lightweight JSON API + oEmbed only)
        const tryLightweightLookup = async (proxyUrl) => {
          const [oembedRes, apiRes] = await Promise.all([
            lookupViaOembed(id, proxyUrl),
            lookupViaApi(id, proxyUrl),
          ]);
          if (!proxyUrl && (oembedRes || apiRes)) {
            noteDirect(true, 0, "");
          }
          if (oembedRes?.confirmed || apiRes?.confirmed) anyConfirmed = true;
          const pid = oembedRes?.playerId || apiRes?.playerId;
          if (pid) return { pid, reached: true };
          if (oembedRes?.confirmed || apiRes?.confirmed) return { pid: null, reached: true };

          // Only fetch watch page HTML if lightweight JSON endpoints didn't confirm
          const pageRes = await lookupViaPage(id, proxyUrl);
          if (!proxyUrl && pageRes) noteDirect(true, 0, "");
          if (pageRes?.confirmed) anyConfirmed = true;
          if (pageRes?.playerId) return { pid: pageRes.playerId, reached: true };
          return { pid: null, reached: Boolean(pageRes) };
        };

        let playerId = null;

        const directAttempt = await tryLightweightLookup(null);
        if (directAttempt?.pid) {
          playerId = directAttempt.pid;
        } else if (!directAttempt?.reached) {
          // Stage 2: only if Direct could not reach Dailymotion, try the fastest
          // saved proxies. The first wave is small so a healthy pool stays fast;
          // if none of them works, a second wave walks further down the list
          // instead of giving up while 200 working proxies sit unused.
          const pool = await getDmPool();
          const allSavedProxies = Array.isArray(pool.proxies) ? pool.proxies : [];
          const online = [...allSavedProxies]
            .filter((p) => p.status === "online")
            .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999));
          const recent = [...allSavedProxies].sort(
            (a, b) => (b.lastSuccess || 0) - (a.lastSuccess || 0)
          );
          const ranked = online.length ? online : recent;
          let candidateProxies = ranked.slice(0, 2);

          if (!candidateProxies.length && allSavedProxies.length > 0) {
            candidateProxies = recent.slice(0, 2);
          }

          if (candidateProxies.length > 0) {
            const routes = candidateProxies.map(async (p) => {
              const r = await tryLightweightLookup(p.url);
              if (r?.pid) return r.pid;
              throw new Error("no custom player id");
            });

            let fullTimer = null;
            try {
              const raceWinner = Promise.any(routes).catch(() => null);
              const fullDeadline = new Promise((resolve) => {
                fullTimer = setTimeout(() => resolve(null), RACE_DEADLINE_MS);
              });
              playerId = await Promise.race([raceWinner, fullDeadline]);
            } finally {
              if (fullTimer) clearTimeout(fullTimer);
            }
          }

          // Second wave: the first two may simply be dead upstream. Walk a few
          // more of the pool (never the whole thing — a 25k list would hang).
          if (!playerId && ranked.length > 2) {
            const more = ranked.slice(2, 8);
            const moreRoutes = more.map(async (p) => {
              const r = await tryLightweightLookup(p.url);
              if (r?.pid) return r.pid;
              throw new Error("no custom player id");
            });
            let moreTimer = null;
            try {
              const winner = Promise.any(moreRoutes).catch(() => null);
              const deadline = new Promise((resolve) => {
                moreTimer = setTimeout(() => resolve(null), RACE_DEADLINE_MS);
              });
              playerId = await Promise.race([winner, deadline]);
            } finally {
              if (moreTimer) clearTimeout(moreTimer);
            }
          }
        }

        if (playerId) {
          return recordResolvedPlayerId(id, playerId);
        }

        // CRITICAL: Never return bare `player.html?video=<id>`! Dailymotion's
        // traffic control policy returns 403 "forbidden" without a Studio player ID.
        const final = `https://geo.dailymotion.com/player/${DEFAULT_DM_PLAYER_ID}.html?video=${id}`;
        remember(id, final, {
          playerId: null,
          ttl: anyConfirmed ? DEFAULT_CONFIRMED_TTL_MS : NEGATIVE_TTL_MS,
        });
        return final;
      } finally {
        inflight.delete(id);
      }
    })();

    inflight.set(id, job);
  }

  let callerTimer = null;
  try {
    const callerDeadline = new Promise((resolve) => {
      callerTimer = setTimeout(() => resolve(studioFallbackUrl), effectiveDeadline);
    });
    return await Promise.race([job, callerDeadline]);
  } finally {
    if (callerTimer) clearTimeout(callerTimer);
  }
}

/**
 * Resolves every player URL in a server list. Safe to call on arbitrary payloads.
 */
export async function resolveServerList(servers, options = {}) {
  if (!Array.isArray(servers)) return [];
  return Promise.all(
    servers.map(async (s) =>
      s && typeof s === "object"
        ? { ...s, embedUrl: await resolvePlayerUrl(s.embedUrl, options) }
        : s
    )
  );
}
