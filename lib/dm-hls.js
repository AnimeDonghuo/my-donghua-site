import { safeFollowFetch, assertPublicTarget } from "./url-safety.js";
import { getDmPool, fetchViaProxy } from "./dm-proxy.js";
import { DEFAULT_DM_PLAYER_ID } from "./embed-url.js";

/**
 * Direct Dailymotion HLS / MP4 extractor + playlist rewriter (using `dm_proxy_pool`).
 *
 * CRITICAL DAILYMOTION CDN (`cdndirector` / `dmcdn.net`) FIXES:
 * 1. `v1st` Cookie Matching:
 *    Dailymotion's `cdndirector` refuses `.m3u8` / segment requests with HTTP 403
 *    unless the request carries `Cookie: v1st=<token>; ff=off` matching the `dmV1st`
 *    query parameter inside the signed manifest URL (or the `Set-Cookie: v1st=...`
 *    returned by `/player/metadata/video/<id>`) AND a valid Studio player Referer
 *    (`https://geo.dailymotion.com/player/<pid>.html?video=<id>`).
 * 2. Why playback froze into "loading -> forbidden" after a few minutes:
 *    - Previously `streamCache` cached the signed `.m3u8` body for 12 minutes, AND
 *      sub-playlists only used `proxyUrl` (which could drop mid-episode since public
 *      proxies are short-lived).
 *    - Now `extractDailymotionStream` caches for only 4 minutes, harvests & forwards
 *      the exact `v1st` / `dmvk` / `ts` cookies on every manifest & sub-playlist call,
 *      AND `/api/player/hls` automatically falls back across ALL online proxies in
 *      `dm_proxy_pool` (and re-extracts a fresh manifest transparently!) if a public
 *      proxy dies mid-episode!
 */

const DM_BASE = "https://www.dailymotion.com";
// The geo (embed) host serves the same player metadata as the main site and is
// the endpoint the embedded player itself calls. Datacenter IPs are frequently
// blocked on www.dailymotion.com but allowed here, which is what lets the site
// play Dailymotion with OUR player (native volume/fullscreen) instead of handing
// the user to Dailymotion's own player.
const DM_GEO_BASE = "https://geo.dailymotion.com";
const HTML_SCRAPE_TIMEOUT_MS = 2600;
const MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

const STREAM_CACHE_TTL_MS = 4 * 60 * 1000; // 4 minutes so tokens are always fresh
const MAX_STREAM_CACHE = 80; // Keep memory lean on Koyeb Free Tier (512MB RAM)
const EXTRACT_DEADLINE_MS = 6500;
// Time cap for walking past the first two proxies; keeps the player responsive.
const WALK_BUDGET_MS = 12000;
const DIRECT_TIMEOUT_MS = 3500;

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
    // Manual redirect handling: a CDN (or a pool proxy) that answers with a
    // 302 to an internal address must not be followed blindly.
    return await safeFollowFetch(url, {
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
 * Harvests `v1st`, `dmvk`, and `ts` cookies from `Set-Cookie` headers and/or
 * from `dmV1st=...` in the manifest URL so `cdndirector` never returns 403.
 */
export function buildDmCookieHeader(setCookieRaw = "", targetUrl = "", existingCookie = "") {
  const pairs = new Map();
  pairs.set("ff", "off");
  pairs.set("usprivacy", "1---");

  for (const src of [existingCookie, setCookieRaw]) {
    if (!src) continue;
    for (const name of ["v1st", "dmvk", "ts", "client_token"]) {
      const m = String(src).match(new RegExp(`(?:^|[,;\\s])${name}=([^;,\\s]+)`));
      if (m && m[1]) pairs.set(name, m[1]);
    }
  }

  if (!pairs.has("v1st") && targetUrl) {
    const mUrl = String(targetUrl).match(/[?&]dmV1st=([A-Za-z0-9_-]+)/);
    if (mUrl && mUrl[1]) pairs.set("v1st", mUrl[1]);
  }

  return [...pairs.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function getSetCookieString(res) {
  if (!res || !res.headers) return "";
  try {
    if (typeof res.headers.getSetCookie === "function") {
      return res.headers.getSetCookie().join("; ");
    }
    return res.headers.get("set-cookie") || "";
  } catch {
    return "";
  }
}

/**
 * Fetches `url` via `proxyUrl` (if non-null) or directly from the server,
 * always sending Dailymotion Studio player Referer + `v1st` visitor cookie.
 */
export async function dmUpstreamFetch(
  url,
  proxyUrl = null,
  extraHeaders = {},
  timeoutMs = undefined
) {
  const cookieHeader = buildDmCookieHeader("", url, extraHeaders.Cookie || "");
  const headers = {
    "User-Agent": MOBILE_UA,
    Accept: "*/*",
    "Accept-Encoding": "identity",
    Referer: `https://geo.dailymotion.com/player/${DEFAULT_DM_PLAYER_ID}.html`,
    Origin: "https://geo.dailymotion.com",
    ...extraHeaders,
    Cookie: cookieHeader,
  };

  if (proxyUrl) {
    // A proxy can resolve the target itself, so the target AND the proxy host must
    // be public before anything is tunnelled through it (SSRF via ProxyAgent).
    try {
      await assertPublicTarget(url);
      await assertPublicTarget(proxyUrl);
    } catch {
      return null;
    }
    return fetchViaProxy(proxyUrl, url, {
      headers,
      ...(timeoutMs ? { timeoutMs } : {}),
    });
  }
  return fetchDirectWithTimeout(url, { headers }, timeoutMs || DIRECT_TIMEOUT_MS);
}

/**
 * Multi-route resilient upstream fetch for child `.m3u8` playlists / segments:
 * 1) Tries the pinned `preferredProxy` first (matches `sec(...)` IP signature).
 * 2) If that public proxy died mid-episode, tries direct + up to 3 other
 *    online proxies from `dm_proxy_pool`.
 * 3) If `requirePartialContent` is true (when the browser sent a `Range:` header),
 *    rejects broken transparent proxies that stripped `Range:` and returned `200`!
 */
export async function dmResilientUpstreamFetch(
  url,
  preferredProxy = null,
  extraHeaders = {},
  { requirePartialContent = false, timeoutMs = undefined } = {}
) {
  const isAcceptable = (res) => {
    if (!res) return false;
    if (requirePartialContent) {
      return res.status === 206;
    }
    return res.ok || res.status === 206;
  };

  if (preferredProxy) {
    const primary = await dmUpstreamFetch(url, preferredProxy, extraHeaders, timeoutMs);
    if (isAcceptable(primary)) {
      return primary;
    }
    try {
      await primary?.body?.cancel?.();
    } catch {}
  }

  const directRes = await dmUpstreamFetch(url, null, extraHeaders, timeoutMs);
  if (isAcceptable(directRes)) {
    return directRes;
  }
  try {
    await directRes?.body?.cancel?.();
  } catch {}

  const pool = await getDmPool();
  const backups = Array.isArray(pool?.proxies)
    ? [...pool.proxies]
        .filter((p) => p.url !== preferredProxy && p.status === "online")
        .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))
        .slice(0, 3)
    : [];

  for (const b of backups) {
    const res = await dmUpstreamFetch(url, b.url, extraHeaders, timeoutMs);
    if (isAcceptable(res)) return res;
    try {
      await res?.body?.cancel?.();
    } catch {}
  }
  return null;
}

function parseDmInternalTokens(html) {
  if (!html) return { ts: "", v1st: "" };
  const tsMatch = html.match(/"ts"\s*:\s*(\d+)/);
  const v1stMatch = html.match(/"v1st"\s*:\s*"([^"]+)"/);
  return {
    ts: tsMatch ? tsMatch[1] : "",
    v1st: v1stMatch ? v1stMatch[1] : "",
  };
}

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
 * Rewrites `.m3u8` master & media playlists, carrying `videoId`, `proxyUrl`,
 * and `cookie` (`v1st`) so child playlist refreshes mid-episode never 403!
 */
export function rewriteM3u8Playlist(
  m3u8Text,
  baseUrl,
  { proxyUrl = null, proxySegments = false, cookie = "", videoId = "" } = {}
) {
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
      return cleanAbs;
    }

    const params = new URLSearchParams();
    params.set("u", cleanAbs);
    if (proxyUrl) params.set("p", proxyUrl);
    if (cookie) params.set("c", cookie);
    if (videoId) params.set("vid", videoId);
    if (proxySegments) params.set("seg", "1");
    return `/api/player/hls?${params.toString()}`;
  };

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      if (trimmed.startsWith("#")) {
        if (!trimmed.includes("URI=")) return line;
        const isInitMap = trimmed.startsWith("#EXT-X-MAP");
        return line.replace(/URI="([^"]+)"/g, (_, uriVal) => {
          const force = !isInitMap;
          return `URI="${wrapUrl(uriVal, force)}"`;
        });
      }

      return wrapUrl(trimmed, isMaster);
    })
    .join("\n");
}

function parseAvailableQualities(m3u8Text) {
  const heights = new Set();
  for (const line of String(m3u8Text || "").split(/\r?\n/)) {
    const m = line.match(/RESOLUTION=\d+x(\d+)/i);
    if (m && m[1]) heights.add(Number(m[1]));
  }
  return [...heights].sort((a, b) => b - a);
}

async function extractViaSingleRoute(videoId, proxyUrl = null) {
  const studioReferer = `https://geo.dailymotion.com/player/${DEFAULT_DM_PLAYER_ID}.html?video=${encodeURIComponent(videoId)}`;

  const metaQuery =
    `?embedder=${encodeURIComponent("https://www.dailymotion.com/")}` +
    "&locale=en-US&is_native_app=0&app=com.dailymotion.neon";

  let meta = null;
  let setCookies = "";
  let metaUrl = `${DM_BASE}/player/metadata/video/${encodeURIComponent(videoId)}${metaQuery}`;

  // Ask BOTH hosts in parallel and keep whichever answers with qualities:
  //  • geo.dailymotion.com is the embed host the player itself talks to — it is
  //    far more permissive for datacenter IPs than www.dailymotion.com, which is
  //    what lets the site stream Dailymotion with OUR player (native volume and
  //    fullscreen) instead of handing the user to Dailymotion's own player.
  //  • www.dailymotion.com stays as the fallback it always was.
  {
    const candidates = [DM_GEO_BASE, DM_BASE].map(
      (base) => `${base}/player/metadata/video/${encodeURIComponent(videoId)}${metaQuery}`
    );
    const settled = await Promise.all(
      candidates.map(async (candidate) => {
        const res = await dmUpstreamFetch(candidate, proxyUrl, { Referer: studioReferer });
        if (!res) return null;
        if (!res.ok) return { candidate, res, meta: null };
        try {
          const parsed = await res.json();
          return { candidate, res, meta: parsed?.qualities ? parsed : null };
        } catch {
          return { candidate, res, meta: null };
        }
      })
    );
    for (const item of settled) {
      if (!item) continue;
      setCookies = `${setCookies}; ${getSetCookieString(item.res)}`;
      if (item.meta && !meta) {
        meta = item.meta;
        metaUrl = item.candidate;
      }
    }
  }

  if (!meta?.qualities?.auto?.length) {
    const htmlRes = await dmUpstreamFetch(studioReferer, proxyUrl);
    if (htmlRes && htmlRes.ok) {
      setCookies = `${setCookies}; ${getSetCookieString(htmlRes)}`;
      const html = await htmlRes.text();
      const { ts, v1st } = parseDmInternalTokens(html);
      if (ts || v1st) {
        const cookieStr = buildDmCookieHeader(setCookies, "", v1st ? `v1st=${v1st}` : "");
        metaUrl = `${DM_BASE}/player/metadata/video/${encodeURIComponent(videoId)}?locale=en-US&dmV1st=${encodeURIComponent(v1st)}&dmTs=${encodeURIComponent(ts)}&is_native_app=0`;
        const metaRes = await dmUpstreamFetch(metaUrl, proxyUrl, {
          Referer: studioReferer,
          Cookie: cookieStr,
        });
        setCookies = `${setCookies}; ${getSetCookieString(metaRes)}`;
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
    // Last resort that needs no proxy: the embed page ships the stream info in
    // its HTML. Scrape the first HLS master URL from it and validate it.
    const embedCandidates = [
      `${DM_BASE}/embed/video/${encodeURIComponent(videoId)}`,
      `${DM_GEO_BASE}/player/${DEFAULT_DM_PLAYER_ID}.html?video=${encodeURIComponent(videoId)}`,
    ];
    for (const candidate of embedCandidates) {
      const htmlRes = await dmUpstreamFetch(
        candidate,
        proxyUrl,
        { Referer: studioReferer },
        HTML_SCRAPE_TIMEOUT_MS
      );
      if (!htmlRes || !htmlRes.ok) continue;
      const html = await htmlRes.text();
      const match = html.match(/https:\/\/[^"'\\\s]+\.m3u8[^"'\\\s]*/i);
      if (!match) continue;
      const scrapedUrl = match[0].replace(/\\u002F/gi, "/").split("#")[0];
      const manifestRes = await dmUpstreamFetch(scrapedUrl, proxyUrl, { Referer: studioReferer });
      if (!manifestRes || !manifestRes.ok) continue;
      const body = await manifestRes.text();
      if (!body.includes("#EXTM3U")) continue;
      return {
        ok: true,
        videoId,
        title: "",
        duration: 0,
        poster: "",
        streamType: "hls",
        masterUrl: scrapedUrl,
        masterBody: body,
        qualities: parseAvailableQualities(body),
        subtitles: [],
        proxyUrl: proxyUrl || null,
        cookie: buildDmCookieHeader(setCookies, scrapedUrl),
      };
    }
    throw new Error(meta?.error?.title || meta?.error?.message || "metadata unavailable");
  }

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

  if (masterM3u8Url) {
    const cleanMasterUrl = masterM3u8Url.split("#")[0];
    const sessionCookie = buildDmCookieHeader(setCookies, cleanMasterUrl);
    const m3u8Res = await dmUpstreamFetch(cleanMasterUrl, proxyUrl, {
      Referer: studioReferer,
      Cookie: sessionCookie,
    });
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
      cookie: sessionCookie,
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
    cookie: buildDmCookieHeader(setCookies, directMp4Url || ""),
  };
}

export async function extractDailymotionStream(videoId, { forceRefresh = false } = {}) {
  if (!videoId) return null;

  if (!forceRefresh) {
    const cached = streamCache.get(videoId);
    if (cached && Date.now() - cached.at < STREAM_CACHE_TTL_MS) {
      return cached.data;
    }
  } else {
    streamCache.delete(videoId);
  }

  if (!forceRefresh && streamInflight.has(videoId)) {
    return streamInflight.get(videoId);
  }

  const job = (async () => {
    try {
      // Stage 1: Try Direct server fetch FIRST (0 proxy sockets, 0 CPU fanout!)
      // Most cloud/Koyeb nodes can fetch Dailymotion player metadata directly in ~250ms.
      try {
        const directRes = await extractViaSingleRoute(videoId, null);
        if (directRes && directRes.ok) {
          rememberStream(videoId, directRes);
          return directRes;
        }
      } catch {
        // Direct blocked or rate-limited -> fall back to top 2 fastest proxies
      }

      // Stage 2: Only if Direct failed, race at most top 2 fastest online proxies
      // (instead of blasting 7 parallel TLS handshakes + HTML parses on Koyeb 0.1 vCPU!)
      const pool = await getDmPool();
      const allProxies = Array.isArray(pool?.proxies) ? pool.proxies : [];
      const ranked = [...allProxies]
        .filter((p) => p.status === "online")
        .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999));
      // A bought pool is useless if only two of it are ever tried. The first two
      // are raced (fast when they are healthy), then a few more are walked.
      const fallback = [...allProxies]
        .sort((a, b) => (b.lastSuccess || 0) - (a.lastSuccess || 0))
        .slice(0, 2);
      let onlineProxies = ranked.slice(0, 2);
      if (onlineProxies.length === 0 && allProxies.length > 0) onlineProxies = fallback;
      if (onlineProxies.length === 0) return null;

      // Everything not raced yet, a few entries deep. Bounded, because a 25k pool
      // must never be walked serially inside one player request.
      const walked = new Set(onlineProxies.map((p) => p.url));
      const walkList = ranked.filter((p) => !walked.has(p.url)).slice(0, 6);

      const attempts = onlineProxies.map((p) => extractViaSingleRoute(videoId, p.url));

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

        // Everything raced so far failed: walk further down the pool instead of
        // reporting "no stream" while working proxies are still saved.
        const walkUntil = Date.now() + WALK_BUDGET_MS;
        for (const p of walkList) {
          if (Date.now() > walkUntil) break;
          // eslint-disable-next-line no-await-in-loop
          const next = await extractViaSingleRoute(videoId, p.url).catch(() => null);
          if (next && next.ok) {
            rememberStream(videoId, next);
            return next;
          }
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
