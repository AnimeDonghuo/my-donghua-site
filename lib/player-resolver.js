import {
  unwrapIframeSrc,
  getDailymotionVideoId,
  hasDailymotionPlayerId,
} from "./embed-url.js";
import {
  getDmPool,
  fetchViaProxy,
  setDirectStatus,
  loadDmPool,
  saveDmPool,
  touchDmPool,
} from "./dm-proxy.js";

/**
 * Server-side Dailymotion geo-player resolver (with proxy pool support).
 *
 * Dailymotion's working iframe player lives on `geo.dailymotion.com`:
 *   - `https://geo.dailymotion.com/player/<player_id>.html?video=<video_id>`
 *     (when the channel/video exposes a custom Studio Player ID via oEmbed,
 *     the Data API `embed_html`/`embed_url`, or the watch page meta tags), or
 *   - `https://geo.dailymotion.com/player.html?video=<video_id>`
 *     (Dailymotion's universal default geo-player — works for both `x...`
 *     public videos and `k...` private/unlisted videos).
 *
 * IMPORTANT:
 * - Never query `?fields=id,media_hash` on `api.dailymotion.com` (`media_hash`
 *   is not a valid Dailymotion Video API field and causes HTTP 400). Use real
 *   v2 fields `id,embed_url,embed_html` plus Dailymotion's `/services/oembed`.
 * - Never fall back to `www.dailymotion.com/embed/video/<id>` (legacy endpoint
 *   that triggers "forbidden" on private/geo-protected embeds).
 * - Cap the SSR race at 2.5s and top 4 fastest proxies so watch pages render
 *   fast even if public proxies slow down.
 */

const DM_API_BASE = process.env.DM_API_BASE || "https://api.dailymotion.com";
const DM_PAGE_BASE = process.env.DM_PAGE_BASE || "https://www.dailymotion.com";

const POSITIVE_TTL_MS = 60 * 60 * 1000; // 1 hour
const NEGATIVE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_ENTRIES = 500;
const DIRECT_TIMEOUT_MS = 2500;
const RACE_DEADLINE_MS = 2500;
const MAX_RACE_PROXIES = 4;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const cache = new Map(); // videoId -> { url, at, ttl }
const inflight = new Map(); // videoId -> Promise<string>

const lastStatusWrite = { direct: 0, proxies: {} };
const STATUS_WRITE_INTERVAL_MS = 60 * 1000;

function remember(videoId, url, negative = false) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const keys = [...cache.keys()];
    for (const k of keys.slice(0, keys.length - MAX_CACHE_ENTRIES + 1)) {
      cache.delete(k);
    }
  }
  cache.set(videoId, { url, at: Date.now(), ttl: negative ? NEGATIVE_TTL_MS : POSITIVE_TTL_MS });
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
    if (!res) {
      noteProxy(proxyUrl, false, latencyMs, "proxy request failed");
    } else if (res.status >= 200 && res.status < 500 && res.status !== 403 && res.status !== 407 && res.status !== 429) {
      noteProxy(proxyUrl, true, latencyMs, "");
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
    .then(() => touchDmPool())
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
 * - Dailymotion links -> `https://geo.dailymotion.com/player/<pid>.html?video=<id>`
 *   when Dailymotion exposes a custom player ID, or
 *   `https://geo.dailymotion.com/player.html?video=<id>` (the official default
 *   geo-player) otherwise. Never returns `www.dailymotion.com/embed/video/<id>`.
 * - Every other host -> unchanged (with `<iframe src>` unwrapped if pasted).
 */
export async function resolvePlayerUrl(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return url;

  const id = getDailymotionVideoId(url);
  if (!id) return url; // not a Dailymotion link: pass through as-is

  if (hasDailymotionPlayerId(url)) return url; // already has explicit /player/<pid>.html

  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.url;

  if (inflight.has(id)) return inflight.get(id);

  const promise = (async () => {
    const pool = await getDmPool();
    const onlineProxies = [...pool.proxies]
      .filter((p) => p.status === "online")
      .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))
      .slice(0, MAX_RACE_PROXIES);

    let anyConfirmed = false;

    const runRoute = async (proxyUrl) => {
      const [oembedRes, apiRes] = await Promise.all([
        lookupViaOembed(id, proxyUrl),
        lookupViaApi(id, proxyUrl),
      ]);
      if (!proxyUrl && (oembedRes || apiRes)) {
        noteDirect(true, 0, "");
      }
      if (oembedRes?.confirmed || apiRes?.confirmed) anyConfirmed = true;
      const pid = oembedRes?.playerId || apiRes?.playerId;
      if (pid) return pid;

      const pageRes = await lookupViaPage(id, proxyUrl);
      if (!proxyUrl && pageRes) noteDirect(true, 0, "");
      if (pageRes?.confirmed) anyConfirmed = true;
      if (pageRes?.playerId) return pageRes.playerId;

      throw new Error("no custom player id");
    };

    const routes = [
      runRoute(null),
      ...onlineProxies.map((p) => runRoute(p.url)),
    ];

    let playerId = null;
    let deadlineTimer = null;
    try {
      const raceWinner = Promise.any(routes).catch(() => null);
      const deadline = new Promise((resolve) => {
        deadlineTimer = setTimeout(() => resolve(null), RACE_DEADLINE_MS);
      });
      playerId = await Promise.race([raceWinner, deadline]);
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }

    if (playerId) {
      const final = `https://geo.dailymotion.com/player/${playerId}.html?video=${id}`;
      remember(id, final, false);
      return final;
    }

    // Default official geo-player URL (works for both public x... and private k... videos)
    const final = `https://geo.dailymotion.com/player.html?video=${id}`;
    remember(id, final, !anyConfirmed);
    return final;
  })();

  inflight.set(id, promise);
  try {
    return await promise;
  } finally {
    inflight.delete(id);
  }
}

/**
 * Resolves every player URL in a server list. Safe to call on arbitrary payloads.
 */
export async function resolveServerList(servers) {
  if (!Array.isArray(servers)) return [];
  return Promise.all(
    servers.map(async (s) =>
      s && typeof s === "object" ? { ...s, embedUrl: await resolvePlayerUrl(s.embedUrl) } : s
    )
  );
}
