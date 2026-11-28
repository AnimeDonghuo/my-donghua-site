import { getDailymotionVideoId, isDailymotionGeoPlayerUrl } from "./embed-url.js";
import {
  getDmPool,
  fetchViaProxy,
  setDirectStatus,
  loadDmPool,
  saveDmPool,
  touchDmPool,
} from "./dm-proxy.js";

/**
 * Player URL resolution with a Dailymotion proxy pool.
 *
 * The working Dailymotion embed URL needs a media hash:
 *   https://geo.dailymotion.com/player/<media_hash>.html?video=<video_id>
 *
 * Getting that hash requires REACHING Dailymotion. The hosting server
 * (Koyeb) often cannot reach it directly, so we race every possible route
 * at once — direct access and each online proxy from the pool (managed via
 * the Telegram bot / admin status bar) — and use the first one that
 * answers. All attempts run in parallel, so the page never waits serially.
 *
 * Every other host (YouTube, Vimeo, mixdrop, direct files, ...) is returned
 * untouched.
 */

// Base URLs (env overrides exist for diagnostics only)
const DM_API_BASE = process.env.DM_API_BASE || "https://api.dailymotion.com";
const DM_PAGE_BASE = process.env.DM_PAGE_BASE || "https://www.dailymotion.com";

const POSITIVE_TTL_MS = 60 * 60 * 1000; // resolved geo URLs: 1 hour
const NEGATIVE_TTL_MS = 5 * 60 * 1000; // failed resolutions: retry after 5 min
const MAX_CACHE_ENTRIES = 500;
const DIRECT_API_TIMEOUT_MS = 4000;
const DIRECT_PAGE_TIMEOUT_MS = 5000;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const cache = new Map(); // videoId -> { url, at, ttl }
const inflight = new Map(); // videoId -> Promise<string>

// Throttled status persistence (so the admin status bar reflects reality
// without writing to the DB on every render)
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

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 5000);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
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
        p.latencyMs = latencyMs;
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

/** Try to get the media hash from the public API (directly or via a proxy). */
async function hashFromApi(videoId, proxyUrl = null) {
  const url = `${DM_API_BASE}/video/${encodeURIComponent(videoId)}?fields=id,media_hash`;
  try {
    const res = proxyUrl
      ? await fetchViaProxy(proxyUrl, url, { headers: { "User-Agent": BROWSER_UA } })
      : await fetchWithTimeout(url, { timeoutMs: DIRECT_API_TIMEOUT_MS });
    if (!res) return null;
    if (!res.ok) {
      if (proxyUrl) noteProxy(proxyUrl, true, 0, ""); // answered = reachable
      return null;
    }
    const data = await res.json();
    if (proxyUrl) noteProxy(proxyUrl, true, 0, "");
    return data?.media_hash || null;
  } catch {
    if (proxyUrl) noteProxy(proxyUrl, false, 0, "api fetch failed");
    return null;
  }
}

/** Try to get the media hash from the video's watch page (direct or proxy). */
async function hashFromPage(videoId, proxyUrl = null) {
  const url = `${DM_PAGE_BASE}/video/${encodeURIComponent(videoId)}`;
  try {
    const res = proxyUrl
      ? await fetchViaProxy(proxyUrl, url, { headers: { "User-Agent": BROWSER_UA, Accept: "text/html" } })
      : await fetchWithTimeout(url, {
          timeoutMs: DIRECT_PAGE_TIMEOUT_MS,
          headers: { "User-Agent": BROWSER_UA, Accept: "text/html" },
        });
    if (!res) return null;
    if (!res.ok) {
      if (proxyUrl) noteProxy(proxyUrl, true, 0, "");
      return null;
    }
    const html = await res.text();
    if (proxyUrl) noteProxy(proxyUrl, true, 0, "");
    const m1 = html.match(/geo\.dailymotion\.com\/player\/([a-zA-Z0-9]{3,})\.html\?video=/);
    if (m1) return m1[1];
    const m2 = html.match(/"media_hash"\s*:\s*"([a-zA-Z0-9]{3,})"/);
    if (m2) return m2[1];
    return null;
  } catch {
    if (proxyUrl) noteProxy(proxyUrl, false, 0, "page fetch failed");
    return null;
  }
}

/**
 * Resolves a raw player URL into an embeddable one.
 * - Dailymotion links -> https://geo.dailymotion.com/player/<hash>.html?video=<id>,
 *   obtained by racing direct access and all online proxies in parallel.
 *   Falls back to https://www.dailymotion.com/embed/video/<id> when nothing
 *   can reach Dailymotion (the browser player then tries again client-side).
 * - Everything else -> unchanged.
 */
export async function resolvePlayerUrl(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) return url;

  const id = getDailymotionVideoId(url);
  if (!id) return url; // not a Dailymotion link: pass through as-is

  if (isDailymotionGeoPlayerUrl(url)) return url; // already the final form

  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.url;

  if (inflight.has(id)) return inflight.get(id);

  const promise = (async () => {
    const pool = await getDmPool();
    const onlineProxies = pool.proxies.filter((p) => p.status === "online");

    // Every possible route, fired at the same time:
    const attempts = [
      async () => {
        const h = await hashFromApi(id, null);
        noteDirect(Boolean(h), 0, h ? "" : "api failed");
        if (h) return h;
        throw new Error("direct api: no hash");
      },
      async () => {
        const h = await hashFromPage(id, null);
        if (h) noteDirect(true, 0, "");
        if (h) return h;
        throw new Error("direct page: no hash");
      },
      ...onlineProxies.map((p) => async () => {
        const h = (await hashFromApi(id, p.url)) || (await hashFromPage(id, p.url));
        if (h) return h;
        throw new Error(`proxy ${p.url}: no hash`);
      }),
    ];

    let hash = null;
    try {
      hash = await Promise.any(attempts.map((fn) => fn()));
    } catch {
      hash = null; // every route failed
    }

    if (hash) {
      const final = `https://geo.dailymotion.com/player/${hash}.html?video=${id}`;
      remember(id, final);
      return final;
    }

    // Nothing could reach Dailymotion: official generic fallback.
    // VideoPlayer will retry the upgrade in the user's browser.
    const final = `https://www.dailymotion.com/embed/video/${id}`;
    remember(id, final, true);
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
