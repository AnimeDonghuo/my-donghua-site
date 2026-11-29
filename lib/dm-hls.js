import { getDmPool, fetchViaProxy } from "./dm-proxy.js";

/**
 * Direct Dailymotion HLS / MP4 extractor + playlist rewriter (using `dm_proxy_pool`).
 *
 * WHY THIS EXISTS:
 * Dailymotion's iframe embed (`geo.dailymotion.com/player*.html` &
 * `www.dailymotion.com/embed/video/<id>`) displays `"forbidden"` whenever an
 * already-uploaded video or channel has third-party iframe syndication disabled
 * ("embed forbidden" / domain restriction).
 *
 * Just like CloudStream / Aniyomi / yt-dlp, Dailymotion's own player metadata API:
 *   `https://www.dailymotion.com/player/metadata/video/<video_id>`
 * returns the direct HLS `.m3u8` master playlist (`qualities.auto[0].url`) and
 * subtitle tracks (`subtitles.data`) for ANY public or unlisted (`k...`) video,
 * COMPLETELY BYPASSING iframe embed restrictions!
 *
 * IMPORTANT IP-PINNING RULE:
 * Dailymotion signs the master `.m3u8` URL (`sec(...)` token) for the IP and
 * User-Agent that requested `/player/metadata/video/<id>`.
 * Therefore:
 *  1. When we extract through `proxyUrl` (or `direct`), we fetch the master `.m3u8`
 *     immediately through that SAME `proxyUrl` + `User-Agent`.
 *  2. We parse the master `.m3u8` and rewrite relative/absolute sub-playlist URLs
 *     so `/api/player/hls` fetches them through the SAME `proxyUrl` if needed,
 *     while checking if media playlists/segments are open directly to the browser CDN
 *     (which avoids proxying heavy video bytes when possible, and seamlessly proxies
 *     segments when IP-locked!).
 */

const DM_BASE = "https://www.dailymotion.com";
const MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

const STREAM_CACHE_TTL_MS = 12 * 60 * 1000; // 12 minutes (Dailymotion tokens last ~30–120m)
const MAX_STREAM_CACHE = 300;
const EXTRACT_DEADLINE_MS = 6500;
const DIRECT_TIMEOUT_MS = 3500;

// Allowed upstream domains for `/api/player/hls` & `/api/player/vtt` (SSRF guard)
const ALLOWED_UPSTREAM_HOSTS = [
  "dailymotion.com",
  "dmcdn.net",
  "dmxleo.com",
];

export function isAllowedDailymotionHost(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_UPSTREAM_HOSTS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    );
  } catch {
    return false;
  }
}

const streamCache = new Map(); // videoId -> { data, at }
const streamInflight = new Map(); // videoId -> Promise

function rememberStream(videoId, data) {
  if (streamCache.size >= MAX_STREAM_CACHE) {
    const oldest = streamCache.keys().next().value;
    if (oldest) streamCache.delete(oldest);
  }
  streamCache.set(videoId, { data, at: Date.now() });
}

export function clearCachedStream(videoId) {
  if (videoId) streamCache.delete(videoId);
}

async function fetchDirectWithTimeout(url, options = {}, timeoutMs = DIRECT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      cache: "no-store",
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches `url` via `proxyUrl` (if non-null) or directly from the server,
 * always sending Dailymotion-compatible headers.
 */
export async function dmUpstreamFetch(url, proxyUrl = null, extraHeaders = {}) {
  const headers = {
    "User-Agent": MOBILE_UA,
    Accept: "*/*",
    Referer: `${DM_BASE}/`,
    Origin: DM_BASE,
    Cookie: "ff=off",
    ...extraHeaders,
  };

  if (proxyUrl) {
    return fetchViaProxy(proxyUrl, url, { headers });
  }
  return fetchDirectWithTimeout(url, { headers });
}

/**
 * Extracts `ts` and `v1st` internal tokens from Dailymotion's embed/watch HTML
 * (used as fallback when bare metadata call asks for visitor tokens).
 */
function parseDmInternalTokens(html) {
  if (!html) return { ts: "", v1st: "" };
  const tsMatch = html.match(/"ts"\s*:\s*(\d+)/);
  const v1stMatch = html.match(/"v1st"\s*:\s*"([^"]+)"/);
  return {
    ts: tsMatch ? tsMatch[1] : "",
    v1st: v1stMatch ? v1stMatch[1] : "",
  };
}

/**
 * Parses subtitle tracks from Dailymotion metadata JSON.
 */
function extractSubtitlesFromMetadata(meta) {
  const subs = [];
  const data = meta?.subtitles?.data;
  if (!data || typeof data !== "object") return subs;

  for (const [langKey, item] of Object.entries(data)) {
    if (!item) continue;
    const urls = Array.isArray(item.urls) ? item.urls : [];
    const firstUrl = urls.find((u) => typeof u === "string" && u.startsWith("http"));
    if (firstUrl) {
      subs.push({
        lang: langKey,
        label: item.label || langKey.toUpperCase(),
        url: firstUrl,
      });
    }
  }
  return subs;
}

/**
 * Parses an HLS `.m3u8` playlist (master or media) and rewrites every URI
 * (`URI="..."` attributes + non-comment media/playlist lines) so they route
 * through `/api/player/hls` pinned to the exact `routeProxy` that signed them!
 *
 * NOTE on media segments (`.ts`, `.m4s`, `.mp4`, `.aac`):
 * Dailymotion's `vod*.dmcdn.net` / `dmxleo.com` segment URLs in sub-playlists
 * work directly in the user's browser UNLESS `proxySegments` is requested.
 * Routing `.m3u8` manifests through `/api/player/hls` while letting high-bandwidth
 * `.ts`/`.m4s` CDN chunks stream straight from `dmcdn.net` to the user's phone
 * makes 1080p/4K playback blazingly fast! And if a segment ever needs proxying,
 * `proxySegments=1` proxies segments too.
 */
export function rewriteM3u8Playlist(m3u8Text, baseUrl, { proxyUrl = null, proxySegments = false } = {}) {
  const lines = String(m3u8Text || "").split(/\r?\n/);
  const isMaster = lines.some((l) => l.startsWith("#EXT-X-STREAM-INF"));

  const wrapUrl = (rawTarget, forceProxy = false) => {
    let abs;
    try {
      abs = new URL(rawTarget, baseUrl).href;
    } catch {
      return rawTarget;
    }
    if (!isAllowedDailymotionHost(abs)) return abs;

    const cleanAbs = abs.split("#")[0];
    const isPlaylist =
      isMaster ||
      /\.m3u8(\?|$)/i.test(cleanAbs) ||
      /\/manifest\//i.test(cleanAbs);

    if (!isPlaylist && !forceProxy && !proxySegments) {
      // Direct CDN segment (`.ts` / `.m4s` / `.mp4`) — stream straight to viewer's browser for max speed!
      return cleanAbs;
    }

    const params = new URLSearchParams();
    params.set("u", cleanAbs);
    if (proxyUrl) params.set("p", proxyUrl);
    if (proxySegments) params.set("seg", "1");
    return `/api/player/hls?${params.toString()}`;
  };

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      // Rewrite URI="..." inside #EXT-X-MEDIA (separate audio tracks!) or #EXT-X-MAP (fMP4 init segment)
      if (trimmed.startsWith("#")) {
        if (!trimmed.includes("URI=")) return line;
        const isInitMap = trimmed.startsWith("#EXT-X-MAP");
        return line.replace(/URI="([^"]+)"/g, (_, uriVal) => {
          // Audio rendition playlists (#EXT-X-MEDIA) are .m3u8 -> always wrap;
          // #EXT-X-MAP init segments go direct to dmcdn unless proxySegments
          const force = !isInitMap;
          return `URI="${wrapUrl(uriVal, force)}"`;
        });
      }

      // Non-comment line = child playlist URL (in master) or media segment URL (in media playlist)
      return wrapUrl(trimmed, isMaster);
    })
    .join("\n");
}

/**
 * Extracts available quality heights from a master `.m3u8` text for UI display.
 */
function parseAvailableQualities(m3u8Text) {
  const heights = new Set();
  for (const line of String(m3u8Text || "").split(/\r?\n/)) {
    const m = line.match(/RESOLUTION=\d+x(\d+)/i);
    if (m && m[1]) heights.add(Number(m[1]));
  }
  return [...heights].sort((a, b) => b - a);
}

/**
 * Attempts full metadata + master `.m3u8` extraction over ONE specific route
 * (`proxyUrl = null` for direct, or `http://host:port` from `dm_proxy_pool`).
 */
async function extractViaSingleRoute(videoId, proxyUrl = null) {
  const embedReferer = `${DM_BASE}/embed/video/${encodeURIComponent(videoId)}`;

  // Step 1: Try fast direct metadata endpoint (works for 95%+ of x... and k... videos)
  let metaUrl = `${DM_BASE}/player/metadata/video/${encodeURIComponent(videoId)}?locale=en-US&is_native_app=0&app=com.dailymotion.neon`;
  let metaRes = await dmUpstreamFetch(metaUrl, proxyUrl, { Referer: embedReferer });
  let meta = null;

  if (metaRes && metaRes.ok) {
    try {
      meta = await metaRes.json();
    } catch {
      meta = null;
    }
  }

  // Step 2: If bare metadata didn't include `qualities`, grab `dmV1st` & `dmTs` from embed HTML
  if (!meta?.qualities?.auto?.length) {
    const htmlRes = await dmUpstreamFetch(embedReferer, proxyUrl);
    if (htmlRes && htmlRes.ok) {
      const html = await htmlRes.text();
      const { ts, v1st } = parseDmInternalTokens(html);
      if (ts || v1st) {
        metaUrl = `${DM_BASE}/player/metadata/video/${encodeURIComponent(videoId)}?locale=en-US&dmV1st=${encodeURIComponent(v1st)}&dmTs=${encodeURIComponent(ts)}&is_native_app=0`;
        metaRes = await dmUpstreamFetch(metaUrl, proxyUrl, { Referer: embedReferer });
        if (metaRes && metaRes.ok) {
          try {
            meta = await metaRes.json();
          } catch {
            meta = null;
          }
        }
      }
    }
  }

  if (!meta || meta.error || !meta.qualities) {
    throw new Error(meta?.error?.title || meta?.error?.message || "metadata unavailable");
  }

  // Locate HLS `.m3u8` master URL (or fallback progressive MP4 if any)
  const autoList = Array.isArray(meta.qualities.auto) ? meta.qualities.auto : [];
  let masterM3u8Url =
    autoList.find((q) => q?.url && (/\.m3u8/i.test(q.url) || /mpegURL/i.test(q.type || "")))?.url ||
    null;

  if (!masterM3u8Url) {
    for (const qList of Object.values(meta.qualities)) {
      if (!Array.isArray(qList)) continue;
      const hit = qList.find((q) => q?.url && /\.m3u8/i.test(q.url));
      if (hit) {
        masterM3u8Url = hit.url;
        break;
      }
    }
  }

  // Also check progressive MP4 qualities just in case
  let directMp4Url = null;
  for (const key of ["1080", "720", "480", "380", "240", "auto"]) {
    const qList = meta.qualities[key];
    if (!Array.isArray(qList)) continue;
    const mp4Hit = qList.find((q) => q?.url && /video\/mp4/i.test(q.type || ""));
    if (mp4Hit) {
      directMp4Url = mp4Hit.url.split("#")[0];
      break;
    }
  }

  if (!masterM3u8Url && !directMp4Url) {
    throw new Error("no playable stream in metadata");
  }

  const subtitles = extractSubtitlesFromMetadata(meta);
  const posters = meta.posters || meta.thumbnails || {};
  const poster =
    posters["1080"] || posters["720"] || posters["480"] || posters["360"] || Object.values(posters)[0] || "";

  // Fetch the master `.m3u8` right now through the SAME `proxyUrl` so we:
  // 1) Prove this route isn't blocked on the manifest (HTTP 200 + `#EXTM3U`)
  // 2) Cache the master `.m3u8` body so playback starts in 0ms!
  if (masterM3u8Url) {
    const cleanMasterUrl = masterM3u8Url.split("#")[0];
    const m3u8Res = await dmUpstreamFetch(cleanMasterUrl, proxyUrl, { Referer: embedReferer });
    if (!m3u8Res || !m3u8Res.ok) {
      throw new Error(`manifest HTTP ${m3u8Res?.status || 0}`);
    }
    const masterBody = await m3u8Res.text();
    if (!masterBody.includes("#EXTM3U")) {
      throw new Error("manifest did not return #EXTM3U");
    }

    return {
      ok: true,
      videoId,
      title: meta.title || "",
      duration: meta.duration || 0,
      poster,
      streamType: "hls",
      masterUrl: cleanMasterUrl,
      masterBody,
      qualities: parseAvailableQualities(masterBody),
      subtitles,
      proxyUrl: proxyUrl || null,
    };
  }

  return {
    ok: true,
    videoId,
    title: meta.title || "",
    duration: meta.duration || 0,
    poster,
    streamType: "mp4",
    mp4Url: directMp4Url,
    qualities: [],
    subtitles,
    proxyUrl: proxyUrl || null,
  };
}

/**
 * Races ALL online proxies in `dm_proxy_pool` + direct server connection in parallel
 * to extract a playable HLS/MP4 stream for `videoId`.
 */
export async function extractDailymotionStream(videoId, { forceRefresh = false } = {}) {
  if (!videoId) return null;

  if (!forceRefresh) {
    const cached = streamCache.get(videoId);
    if (cached && Date.now() - cached.at < STREAM_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  if (!forceRefresh && streamInflight.has(videoId)) {
    return streamInflight.get(videoId);
  }

  const job = (async () => {
    try {
      const pool = await getDmPool();
      const allProxies = Array.isArray(pool?.proxies) ? pool.proxies : [];
      let onlineProxies = [...allProxies]
        .filter((p) => p.status === "online")
        .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))
        .slice(0, 6);

      // Self-healing fallback: if all saved proxies were marked offline earlier,
      // still try up to 3 saved proxies!
      if (onlineProxies.length === 0 && allProxies.length > 0) {
        onlineProxies = [...allProxies]
          .sort((a, b) => (b.lastSuccess || 0) - (a.lastSuccess || 0))
          .slice(0, 3);
      }

      const attempts = [
        extractViaSingleRoute(videoId, null),
        ...onlineProxies.map((p) => extractViaSingleRoute(videoId, p.url)),
      ];

      let timer = null;
      try {
        const winner = Promise.any(attempts).catch(() => null);
        const deadline = new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), EXTRACT_DEADLINE_MS);
        });
        const result = await Promise.race([winner, deadline]);
        if (result && result.ok) {
          rememberStream(videoId, result);
          return result;
        }
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    } finally {
      streamInflight.delete(videoId);
    }
  })();

  streamInflight.set(videoId, job);
  return job;
}
