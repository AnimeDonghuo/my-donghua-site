import { getDailymotionVideoId, isDailymotionGeoPlayerUrl } from "./embed-url.js";

/**
 * Server-side player URL resolution.
 *
 * Dailymotion's working embed URL (the one its own "Embed" dialog outputs, and
 * the one sites like animexin use) is:
 *
 *   https://geo.dailymotion.com/player/<media_hash>.html?video=<video_id>
 *
 * The <media_hash> is obtained with two independent methods, in order:
 *   1. the public Dailymotion REST API (fields=media_hash)
 *   2. reading the video's watch page and extracting the geo-player URL /
 *      media_hash from the page source
 * Results are cached in memory. Every other host (YouTube, Vimeo, mixdrop,
 * direct files, ...) is returned untouched.
 *
 * If both methods fail, the official generic embed endpoint is returned as a
 * last resort — the client (VideoPlayer) will then try to upgrade it in the
 * user's browser, which can always reach Dailymotion.
 */

const POSITIVE_TTL_MS = 60 * 60 * 1000; // resolved geo URLs: 1 hour
const NEGATIVE_TTL_MS = 10 * 60 * 1000; // failed resolutions: retry after 10 min
const MAX_CACHE_ENTRIES = 500;
const FETCH_TIMEOUT_MS = 6000;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const cache = new Map(); // videoId -> { url, at, ttl }
const inflight = new Map(); // videoId -> Promise<string>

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
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Method 1: public Dailymotion REST API */
async function hashFromApi(videoId) {
  try {
    const res = await fetchWithTimeout(
      `https://api.dailymotion.com/video/${encodeURIComponent(videoId)}?fields=id,media_hash`
    );
    if (!res.ok) return null;
    const data = await res.json();
    return data?.media_hash || null;
  } catch {
    return null;
  }
}

/** Method 2: read the watch page and extract the geo-player URL / hash */
async function hashFromPage(videoId) {
  try {
    const res = await fetchWithTimeout(
      `https://www.dailymotion.com/video/${encodeURIComponent(videoId)}`,
      { headers: { "User-Agent": BROWSER_UA, Accept: "text/html" } }
    );
    if (!res.ok) return null;
    const html = await res.text();
    // The page contains the official embed code with the geo player URL
    const m1 = html.match(/geo\.dailymotion\.com\/player\/([a-zA-Z0-9]{3,})\.html\?video=/);
    if (m1) return m1[1];
    // ...or the inline player data with the media hash
    const m2 = html.match(/"media_hash"\s*:\s*"([a-zA-Z0-9]{3,})"/);
    if (m2) return m2[1];
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves a raw player URL into an embeddable one.
 * - Dailymotion links -> https://geo.dailymotion.com/player/<hash>.html?video=<id>
 *   (falls back to https://www.dailymotion.com/embed/video/<id> when neither
 *   server-side method can reach Dailymotion).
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
    let hash = await hashFromApi(id);
    if (!hash) hash = await hashFromPage(id);
    if (hash) {
      const final = `https://geo.dailymotion.com/player/${hash}.html?video=${id}`;
      remember(id, final);
      return final;
    }
    // Dailymotion unreachable from the server: best official fallback.
    // VideoPlayer will attempt the upgrade again in the user's browser.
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
