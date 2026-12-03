import { getDmPool, fetchViaProxy } from "./dm-proxy.js";
import { unwrapIframeSrc, getRumbleEmbedId, isRumbleUrl } from "./embed-url.js";

/**
 * Rumble Watch-Page -> Embed URL & Direct MP4/HLS Stream Resolver.
 *
 * WHY PASTING `https://rumble.com/v7j3378-wdqk-s7-ep-1-eng.html` SHOWED A BLACK SCREEN:
 * 1. Rumble watch pages (`rumble.com/v7j3378-...html`) send `X-Frame-Options: SAMEORIGIN`
 *    / `frame-ancestors 'self'`, so browsers block them inside an `<iframe>` (black screen!).
 * 2. Even worse, on Rumble, the watch-page ID (`v7j3378`) is NOT the embed ID!
 *    Rumble's real embed ID is different (e.g. `v7guep2`) and must be looked up via:
 *      a) Rumble's official oEmbed API:
 *         `https://rumble.com/api/Media/oembed.json?url=https://rumble.com/v7j3378-...html`
 *         -> returns `html: '<iframe src="https://rumble.com/embed/v7guep2/?pub=4" ...>'`
 *      b) Or scraping `embedUrl` / `/embed/v.../` from the watch page HTML.
 * 3. Once we have the real `embedId`, we BOTH:
 *      - Return the official `https://rumble.com/embed/<embedId>/` iframe URL (which
 *        can be saved right into MongoDB at Admin save time!), AND
 *      - Query `https://rumble.com/embedJS/u3/?request=video&ver=2&v=<embedId>` to get
 *        direct 1080p/720p/480p MP4 + HLS `.m3u8` URLs + subtitle `.vtt` tracks so it
 *        also plays natively with zero ads/popups if an iframe is ever blocked!
 */

const RUMBLE_ORIGIN = "https://rumble.com";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const RUMBLE_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes for stream URLs
const MAX_RUMBLE_CACHE = 300;
const DIRECT_TIMEOUT_MS = 4000;
const RACE_DEADLINE_MS = 5500;

const embedIdCache = new Map(); // normalizedWatchUrl -> embedId (permanent in-memory)
const streamCache = new Map(); // embedId -> { data, at }

async function fetchDirect(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DIRECT_TIMEOUT_MS);
  try {
    return await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: `${RUMBLE_ORIGIN}/`,
        ...headers,
      },
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function rumbleFetch(url, proxyUrl = null, headers = {}) {
  if (proxyUrl) {
    return fetchViaProxy(proxyUrl, url, {
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: `${RUMBLE_ORIGIN}/`,
        ...headers,
      },
    });
  }
  return fetchDirect(url, headers);
}

export function extractRumbleEmbedIdFromText(text) {
  if (!text) return null;
  const norm = String(text)
    .replace(/\\u002[fF]/g, "/")
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&");

  // 1) Direct /embed/<id> match in oEmbed HTML, JSON-LD embedUrl, or link rel=alternate
  const mEmbed = norm.match(/rumble\.com\/embed\/(?:[0-9a-z]+\.)?(v[0-9a-z]+)\b/i);
  if (mEmbed && mEmbed[1]) return mEmbed[1];

  // 2) URL-encoded oEmbed link in HTML head: oembed.json?url=https%3A%2F%2Frumble.com%2Fembed%2Fv7abc%2F
  const mEncoded = norm.match(/rumble\.com%2Fembed%2F(?:[0-9a-z]+\.)?(v[0-9a-z]+)%2F/i);
  if (mEncoded && mEncoded[1]) return mEncoded[1];

  // 3) Rumble("play", {"video":"v7abc"...})
  const mPlay = norm.match(/Rumble\(\s*["']play["']\s*,\s*\{[^}]*["']?video["']?\s*:\s*["'](v[0-9a-z]+)["']/i);
  if (mPlay && mPlay[1]) return mPlay[1];

  return null;
}

async function lookupEmbedIdSingleRoute(watchUrl, proxyUrl = null) {
  // 1) Official Rumble oEmbed JSON API (fastest, tiny JSON payload)
  const oembedUrl = `${RUMBLE_ORIGIN}/api/Media/oembed.json?url=${encodeURIComponent(watchUrl)}`;
  const oRes = await rumbleFetch(oembedUrl, proxyUrl, { Accept: "application/json" });
  if (oRes && oRes.ok) {
    try {
      const data = await oRes.json();
      const id = extractRumbleEmbedIdFromText(data?.html);
      if (id) return id;
    } catch {
      // fall through to page HTML
    }
  }

  // 2) Watch page HTML (`"embedUrl":"https://rumble.com/embed/v.../"` or oEmbed `<link>`)
  const pageRes = await rumbleFetch(watchUrl, proxyUrl, { Accept: "text/html" });
  if (pageRes && pageRes.ok) {
    try {
      const html = await pageRes.text();
      const id = extractRumbleEmbedIdFromText(html);
      if (id) return id;
    } catch {
      // ignore
    }
  }

  throw new Error("Could not resolve Rumble embed ID");
}

/**
 * Resolves ANY Rumble URL (`https://rumble.com/v7j3378-wdqk-s7-ep-1-eng.html` or
 * `https://rumble.com/embed/v7guep2/`) into its real `embedId` (e.g. `v7guep2`).
 */
export async function resolveRumbleEmbedId(rawUrl, { deadlineMs = RACE_DEADLINE_MS } = {}) {
  const cleanUrl = unwrapIframeSrc(rawUrl);
  if (!cleanUrl || !isRumbleUrl(cleanUrl)) return null;

  const alreadyEmbed = getRumbleEmbedId(cleanUrl);
  if (alreadyEmbed) return alreadyEmbed;

  let canonicalWatch = cleanUrl.split("#")[0];
  try {
    const u = new URL(canonicalWatch);
    u.search = "";
    canonicalWatch = u.toString();
  } catch {
    // keep as-is
  }

  if (embedIdCache.has(canonicalWatch)) {
    return embedIdCache.get(canonicalWatch);
  }

  if (deadlineMs <= 0) return null;

  // Stage 1: Try Direct server lookup FIRST (0 proxy sockets, 0 CPU fanout!)
  let embedId = null;
  try {
    embedId = await lookupEmbedIdSingleRoute(canonicalWatch, null);
  } catch {
    embedId = null;
  }

  // Stage 2: Only if Direct failed (Cloudflare block), try up to 2 fastest proxies
  if (!embedId) {
    const pool = await getDmPool();
    const proxies = Array.isArray(pool?.proxies)
      ? [...pool.proxies]
          .filter((p) => p.status === "online")
          .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))
          .slice(0, 2)
      : [];

    if (proxies.length > 0) {
      let timer = null;
      try {
        const routes = proxies.map((p) => lookupEmbedIdSingleRoute(canonicalWatch, p.url));
        const winner = Promise.any(routes).catch(() => null);
        const deadline = new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), deadlineMs);
        });
        embedId = await Promise.race([winner, deadline]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  }

  if (embedId) {
    if (embedIdCache.size >= MAX_RUMBLE_CACHE) {
      const oldest = embedIdCache.keys().next().value;
      if (oldest) embedIdCache.delete(oldest);
    }
    embedIdCache.set(canonicalWatch, embedId);
  }
  return embedId || null;
}

/**
 * Converts a Rumble watch URL (`https://rumble.com/v7j3378-...html`) into its
 * official embeddable iframe URL (`https://rumble.com/embed/<embedId>/`).
 */
export async function resolveRumbleEmbedUrl(rawUrl, options = {}) {
  const cleanUrl = unwrapIframeSrc(rawUrl);
  if (!cleanUrl || !isRumbleUrl(cleanUrl)) return cleanUrl;

  const existingId = getRumbleEmbedId(cleanUrl);
  if (existingId) return `https://rumble.com/embed/${existingId}/`;

  const resolvedId = await resolveRumbleEmbedId(cleanUrl, options);
  if (resolvedId) return `https://rumble.com/embed/${resolvedId}/`;

  return cleanUrl;
}

/**
 * Extracts direct MP4 qualities (2160p/1440p/1080p/720p/480p/360p) + HLS `.m3u8`
 * + closed captions from `rumble.com/embedJS/u3/?request=video&ver=2&v=<embedId>`.
 */
async function fetchRumbleStreamsByEmbedId(embedId, proxyUrl = null) {
  const apiUrl = `${RUMBLE_ORIGIN}/embedJS/u3/?request=video&ver=2&v=${encodeURIComponent(embedId)}`;
  const res = await rumbleFetch(apiUrl, proxyUrl, { Accept: "application/json" });
  if (!res || !res.ok) {
    throw new Error(`embedJS HTTP ${res?.status || 0}`);
  }

  const data = await res.json();
  if (!data || data === false) {
    throw new Error("Rumble returned empty video payload");
  }

  const ua = data.ua || {};
  const mp4List = [];

  // Parse modern `ua.mp4` qualities (`360`, `480`, `720`, `1080`, `1440`, `2160`)
  if (ua.mp4 && typeof ua.mp4 === "object") {
    for (const [k, val] of Object.entries(ua.mp4)) {
      if (val && typeof val.url === "string" && val.url.startsWith("http")) {
        const height = Number(val?.meta?.h) || Number(k) || 0;
        mp4List.push({
          height,
          quality: height ? `${height}p` : k,
          url: val.url,
          bitrate: Number(val?.meta?.bitrate) || 0,
        });
      }
    }
  }

  // Also check `ua.tar` / `u.mp4` legacy shapes
  if (mp4List.length === 0 && data.u?.mp4?.url) {
    mp4List.push({
      height: Number(data.u.mp4?.h) || 720,
      quality: data.u.mp4?.h ? `${data.u.mp4.h}p` : "HD",
      url: data.u.mp4.url,
      bitrate: 0,
    });
  }

  mp4List.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);

  let hlsUrl = ua?.hls?.auto?.url || data?.u?.hls?.url || "";
  if (hlsUrl && /\/hls-vod\//.test(hlsUrl) && /playlist\.m3u8/.test(hlsUrl) && !hlsUrl.includes("?")) {
    hlsUrl += "?u=0&b=0";
  }

  // Closed captions / subtitles (`cc` object in embedJS response)
  const subtitles = [];
  if (data.cc && typeof data.cc === "object") {
    for (const [lang, track] of Object.entries(data.cc)) {
      if (track?.path && typeof track.path === "string") {
        subtitles.push({
          lang,
          label: track.language || lang.toUpperCase(),
          url: track.path,
        });
      }
    }
  }

  if (mp4List.length === 0 && !hlsUrl) {
    throw new Error("No direct MP4/HLS streams in Rumble response");
  }

  return {
    embedId,
    embedUrl: `https://rumble.com/embed/${embedId}/`,
    title: data.title || "",
    poster: data.i || "",
    duration: Number(data.duration) || 0,
    mp4Qualities: mp4List,
    hlsUrl: hlsUrl || null,
    subtitles,
  };
}

/**
 * Full Rumble resolver: given any Rumble watch URL or embed URL, returns BOTH
 * the official `embedUrl` (`https://rumble.com/embed/<embedId>/`) AND direct
 * MP4/HLS streams when available!
 */
export async function extractRumbleVideo(rawUrl, { forceRefresh = false } = {}) {
  const embedId = await resolveRumbleEmbedId(rawUrl);
  if (!embedId) return null;

  if (!forceRefresh) {
    const cached = streamCache.get(embedId);
    if (cached && Date.now() - cached.at < RUMBLE_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  // Stage 1: Try Direct server lookup FIRST (0 proxy sockets, 0 CPU fanout!)
  let streamData = null;
  try {
    streamData = await fetchRumbleStreamsByEmbedId(embedId, null);
  } catch {
    streamData = null;
  }

  // Stage 2: Only if Direct failed, race at most 2 fastest proxies
  if (!streamData) {
    const pool = await getDmPool();
    const proxies = Array.isArray(pool?.proxies)
      ? [...pool.proxies]
          .filter((p) => p.status === "online")
          .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))
          .slice(0, 2)
      : [];

    if (proxies.length > 0) {
      let timer = null;
      try {
        const routes = proxies.map((p) => fetchRumbleStreamsByEmbedId(embedId, p.url));
        const winner = Promise.any(routes).catch(() => null);
        const deadline = new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), RACE_DEADLINE_MS);
        });
        streamData = await Promise.race([winner, deadline]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  }

  const result = streamData || {
    embedId,
    embedUrl: `https://rumble.com/embed/${embedId}/`,
    title: "",
    poster: "",
    duration: 0,
    mp4Qualities: [],
    hlsUrl: null,
    subtitles: [],
  };

  if (streamCache.size >= MAX_RUMBLE_CACHE) {
    const oldest = streamCache.keys().next().value;
    if (oldest) streamCache.delete(oldest);
  }
  streamCache.set(embedId, { data: result, at: Date.now() });
  return result;
}
