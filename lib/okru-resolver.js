import { getDmPool, fetchViaProxy } from "./dm-proxy.js";
import { safeFollowFetch } from "./url-safety.js";
import { getOkRuVideoId } from "./embed-url.js";

/**
 * OK.ru (Odnoklassniki) Direct HD Stream Resolver & ISP-Block Bypass.
 *
 * WHY `https://ok.ru/video/7034710002228` FAILED WITH "THE CONNECTION WAS RESET":
 * 1. `ok.ru/video/<id>` is the full social watch page (`X-Frame-Options: SAMEORIGIN`), NOT
 *    the embed endpoint (`ok.ru/videoembed/<id>`).
 * 2. More importantly, Indian ISPs (Jio, Airtel, Vi, BSNL, etc.) and several regions
 *    reset TLS SNI connections to `ok.ru` (`ERR_CONNECTION_RESET` / "The connection was reset"),
 *    so ANY browser `<iframe>` pointing at `https://ok.ru/...` fails on the viewer's device!
 * 3. Solution:
 *    - Our server fetches `https://ok.ru/videoembed/<videoId>` (racing direct + configured proxies
 *      + edge relays) and decodes `data-options -> flashvars.metadata` to extract the real
 *      `videos` MP4 qualities (`ultra` 2160p, `quad` 1440p, `full` 1080p, `hd` 720p, `sd` 480p,
 *      `low` 360p) + `hlsManifestUrl` + poster!
 *    - Each MP4 URL is wrapped through our same-origin HTTP Range streaming proxy
 *      (`/api/player/okru?stream=1&u=...`) with `Referer: https://ok.ru/` and minted from our
 *      server's own IP (`srcIp` match!), so the viewer's browser streams straight from YOUR
 *      domain with full seeking, quality selector, and ZERO `ok.ru` connection resets!
 */

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CACHE_TTL_MS = 20 * 60 * 1000; // 20 min cache (OK.ru CDN tokens last several hours)
const okCache = new Map(); // videoId -> { data, at }

const QUALITY_MAP = {
  ultra: { label: "4K (2160p)", height: 2160 },
  quad: { label: "2K (1440p)", height: 1440 },
  full: { label: "1080p", height: 1080 },
  hd: { label: "720p", height: 720 },
  sd: { label: "480p", height: 480 },
  low: { label: "360p", height: 360 },
  lowest: { label: "240p", height: 240 },
  mobile: { label: "144p", height: 144 },
};

export function isAllowedOkCdnHost(rawUrl = "") {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const h = u.hostname.toLowerCase();
    return (
      h === "ok.ru" ||
      h.endsWith(".ok.ru") ||
      h === "okcdn.ru" ||
      h.endsWith(".okcdn.ru") ||
      h === "mycdn.me" ||
      h.endsWith(".mycdn.me") ||
      h === "vkuser.net" ||
      h.endsWith(".vkuser.net") ||
      h === "userapi.com" ||
      h.endsWith(".userapi.com")
    );
  } catch {
    return false;
  }
}

function decodeHtmlEntities(str = "") {
  return String(str)
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

export function parseOkRuEmbedHtml(html = "", videoId = "") {
  const s = String(html || "");
  if (!s || s.length < 200) return null;

  // Match `data-options="..."` or `data-options='...'`
  const optMatch =
    s.match(/data-options="([^"]+)"/i) || s.match(/data-options='([^']+)'/i);
  if (!optMatch) return null;

  try {
    const decodedJson = decodeHtmlEntities(optMatch[1]);
    const parsed = JSON.parse(decodedJson);
    const rawMeta = parsed?.flashvars?.metadata;
    if (!rawMeta) return null;

    const meta = typeof rawMeta === "string" ? JSON.parse(rawMeta) : rawMeta;
    if (!meta || typeof meta !== "object") return null;

    const rawVideos = Array.isArray(meta.videos) ? meta.videos : [];
    const qualities = [];

    for (const v of rawVideos) {
      if (!v || !v.url || v.disallowed) continue;
      const spec = QUALITY_MAP[String(v.name || "").toLowerCase()] || {
        label: v.name || "HD",
        height: 720,
      };
      qualities.push({
        name: v.name || "hd",
        label: spec.label,
        height: spec.height,
        cdnUrl: v.url,
      });
    }

    // Sort highest resolution first (4K / 1080p -> 360p)
    qualities.sort((a, b) => b.height - a.height);

    const hlsUrl = meta.hlsManifestUrl || meta.hlsMasterPlaylistUrl || "";
    const poster =
      meta.movie?.poster ||
      meta.poster ||
      "";
    const title = meta.movie?.title || "";

    if (qualities.length === 0 && !hlsUrl) return null;

    return {
      videoId,
      title,
      poster: poster.startsWith("//") ? `https:${poster}` : poster,
      embedUrl: `https://ok.ru/videoembed/${videoId}`,
      qualities,
      hlsManifestUrl: hlsUrl,
    };
  } catch {
    return null;
  }
}

async function fetchDirectText(url, signal) {
  const res = await fetch(url, {
    signal,
    cache: "no-store",
    headers: {
      "User-Agent": BROWSER_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      Referer: "https://ok.ru/",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

export async function extractOkRuVideo(rawUrl, { forceRefresh = false } = {}) {
  const videoId = getOkRuVideoId(rawUrl);
  if (!videoId) return null;

  if (!forceRefresh && okCache.has(videoId)) {
    const cached = okCache.get(videoId);
    if (Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const embedUrl = `https://ok.ru/videoembed/${videoId}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    // Try Direct server fetch FIRST so CDN `srcIp` matches our server IP for zero-proxy Range streaming!
    try {
      const directController = new AbortController();
      const dTimer = setTimeout(() => directController.abort(), 4000);
      try {
        const directHtml = await fetchDirectText(embedUrl, directController.signal);
        const parsedDirect = parseOkRuEmbedHtml(directHtml, videoId);
        if (parsedDirect) {
          const result = { ...parsedDirect, proxyUrl: null, via: "direct" };
          if (okCache.size >= 120) {
            const oldestKey = okCache.keys().next().value;
            if (oldestKey) okCache.delete(oldestKey);
          }
          okCache.set(videoId, { data: result, at: Date.now() });
          return result;
        }
      } finally {
        clearTimeout(dTimer);
      }
    } catch {
      // Direct blocked or timed out on cloud host -> race at most 2 proxies + relays
    }

    const pool = await getDmPool().catch(() => null);
    const onlineProxies = (pool?.proxies || [])
      .filter((p) => p.status === "online" && p.url)
      .slice(0, 2);

    const tasks = [];

    for (const p of onlineProxies) {
      tasks.push(
        (async () => {
          const pRes = await fetchViaProxy(p.url, embedUrl, {
            headers: {
              "User-Agent": BROWSER_UA,
              Accept: "text/html,application/xhtml+xml",
              Referer: "https://ok.ru/",
            },
          });
          if (!pRes || !pRes.ok) throw new Error("proxy failed");
          const html = await pRes.text();
          const parsed = parseOkRuEmbedHtml(html, videoId);
          if (!parsed) throw new Error("proxy parse empty");
          return { ...parsed, proxyUrl: p.url, via: "proxy" };
        })()
      );
    }

    const relays = [
      {
        name: "codetabs",
        url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(embedUrl)}`,
        extract: (t) => t,
      },
      {
        name: "allorigins",
        url: `https://api.allorigins.win/raw?url=${encodeURIComponent(embedUrl)}`,
        extract: (t) => t,
      },
    ];

    for (const relay of relays) {
      tasks.push(
        (async () => {
          const text = await fetchDirectText(relay.url, controller.signal);
          const parsed = parseOkRuEmbedHtml(relay.extract(text), videoId);
          if (!parsed) throw new Error(`${relay.name} parse empty`);
          return { ...parsed, proxyUrl: null, via: relay.name };
        })()
      );
    }

    if (tasks.length === 0) return null;
    const winner = await Promise.any(tasks);
    controller.abort();
    if (okCache.size >= 120) {
      const oldestKey = okCache.keys().next().value;
      if (oldestKey) okCache.delete(oldestKey);
    }
    okCache.set(videoId, { data: winner, at: Date.now() });
    return winner;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchOkCdnStream(targetUrl, { proxyUrl = null, range = "" } = {}) {
  const headers = {
    "User-Agent": BROWSER_UA,
    Accept: "*/*",
    "Accept-Encoding": "identity",
    Referer: "https://ok.ru/",
    Origin: "https://ok.ru",
  };
  if (range) headers.Range = range;

  const isManifest = /\.m3u8(\?|$)/i.test(targetUrl);

  if (proxyUrl) {
    const pRes = await fetchViaProxy(proxyUrl, targetUrl, {
      headers,
      timeoutMs: 12000,
    });
    if (pRes) {
      // For byte-range video requests, reject broken transparent proxies that stripped `Range:` and returned 200!
      if (range && !isManifest) {
        if (pRes.status === 206) return pRes;
        try {
          await pRes.body?.cancel?.();
        } catch {}
      } else if (pRes.ok || pRes.status === 206) {
        return pRes;
      } else {
        try {
          await pRes.body?.cancel?.();
        } catch {}
      }
    }
  }

  // Redirect hops are validated (SSRF guard), never followed blindly.
  return await safeFollowFetch(targetUrl, { headers });
}
