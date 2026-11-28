import { getDailymotionVideoId, isDailymotionGeoPlayerUrl } from "./embed-url.js";

/**
 * Server-side player URL resolution.
 *
 * Dailymotion's working embed URL (the one its own "Embed" dialog outputs, and
 * the one sites like animexin use) is:
 *
 *   https://geo.dailymotion.com/player/<media_hash>.html?video=<video_id>
 *
 * The <media_hash> can only be obtained from Dailymotion's public API, so we
 * resolve it here (on the server) with an in-memory cache. Every other host
 * (YouTube, Vimeo, mixdrop, direct files, ...) is returned untouched.
 */

const CACHE_TTL_MS = 60 * 60 * 1000; // hashes rarely change -> cache 1 hour
const MAX_CACHE_ENTRIES = 500;
const FETCH_TIMEOUT_MS = 5000;

const cache = new Map(); // videoId -> { url, at }
const inflight = new Map(); // videoId -> Promise<string>

function remember(videoId, url) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    // Drop the oldest entries first
    const keys = [...cache.keys()];
    for (const k of keys.slice(0, keys.length - MAX_CACHE_ENTRIES + 1)) {
      cache.delete(k);
    }
  }
  cache.set(videoId, { url, at: Date.now() });
}

async function fetchDailymotionHash(videoId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://api.dailymotion.com/video/${encodeURIComponent(videoId)}?fields=id,media_hash`,
      { signal: controller.signal }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return data?.media_hash || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves a raw player URL into an embeddable one.
 * - Dailymotion links -> https://geo.dailymotion.com/player/<hash>.html?video=<id>
 *   (falls back to https://www.dailymotion.com/embed/video/<id> when the
 *   Dailymotion API cannot be reached).
 * - Everything else -> unchanged.
 */
export async function resolvePlayerUrl(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) return url;

  const id = getDailymotionVideoId(url);
  if (!id) return url; // not a Dailymotion link: pass through as-is

  if (isDailymotionGeoPlayerUrl(url)) return url; // already the final form

  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.url;

  if (inflight.has(id)) return inflight.get(id);

  const promise = (async () => {
    const hash = await fetchDailymotionHash(id);
    if (hash) {
      const final = `https://geo.dailymotion.com/player/${hash}.html?video=${id}`;
      remember(id, final);
      return final;
    }
    // API unreachable or video not public: best official fallback
    const final = `https://www.dailymotion.com/embed/video/${id}`;
    remember(id, final);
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
 * Resolves every player URL in a server list (and the servers inside an
 * episodes list). Safe to call on arbitrary payloads.
 */
export async function resolveServerList(servers) {
  if (!Array.isArray(servers)) return [];
  return Promise.all(
    servers.map(async (s) =>
      s && typeof s === "object" ? { ...s, embedUrl: await resolvePlayerUrl(s.embedUrl) } : s
    )
  );
}
