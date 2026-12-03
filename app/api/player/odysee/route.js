import { NextResponse } from "next/server";
import { publicError } from "@/lib/public-data";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { isOdyseeUrl } from "@/lib/embed-url";
import {
  extractOdyseeVideo,
  isAllowedOdyseeCdnHost,
} from "@/lib/odysee-resolver";

/**
 * Per-IP limiter for player resolver endpoints.
 * 300 requests / minute is generous for HLS segment playback while still
 * blocking bulk stream-URL harvesting scripts and 1DM-style crawlers.
 */
function rateLimitPlayer(request) {
  const ip = getClientIp(request);
  const rate = checkRateLimit(`player:${ip}`, 300, 60 * 1000);
  if (rate.allowed) return null;
  return NextResponse.json(
    { ok: false, error: "Too many stream requests. Slow down." },
    { status: 429, headers: { "Retry-After": String(rate.resetInSeconds) } }
  );
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Range",
  "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges, ETag",
};

// Cache redirect resolution (`player.odycdn.com/api/v3/streams/free/...` -> actual `sX.odycdn.com/...` CDN node)
// so Range seeks go directly to the storage node without 302 redirect hops dropping `Range` headers!
const odyseeRedirectCache = new Map();
const REDIRECT_CACHE_TTL_MS = 20 * 60 * 1000;

async function fetchOdyseeWithRangePreserved(initialUrl, reqHeaders) {
  let currentUrl = initialUrl;

  const cachedTarget = odyseeRedirectCache.get(initialUrl);
  if (cachedTarget && Date.now() - cachedTarget.at < REDIRECT_CACHE_TTL_MS) {
    currentUrl = cachedTarget.url;
  }

  for (let hop = 0; hop < 6; hop += 1) {
    const res = await fetch(currentUrl, {
      redirect: "manual",
      headers: reqHeaders,
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      try {
        await res.body?.cancel?.();
      } catch {}
      if (!loc) return res;
      const nextUrl = new URL(loc, currentUrl).toString();
      if (!isAllowedOdyseeCdnHost(nextUrl)) return res;
      currentUrl = nextUrl;
      if (odyseeRedirectCache.size >= 150) {
        const oldestKey = odyseeRedirectCache.keys().next().value;
        if (oldestKey) odyseeRedirectCache.delete(oldestKey);
      }
      odyseeRedirectCache.set(initialUrl, { url: currentUrl, at: Date.now() });
      continue;
    }

    // If cached CDN node expired (403/404/410), clear cache and retry once from `initialUrl`
    if ((res.status === 403 || res.status === 404 || res.status === 410) && currentUrl !== initialUrl) {
      odyseeRedirectCache.delete(initialUrl);
      try {
        await res.body?.cancel?.();
      } catch {}
      currentUrl = initialUrl;
      continue;
    }

    return Object.assign(res, { _finalUrl: currentUrl });
  }

  return fetch(currentUrl, { redirect: "follow", headers: reqHeaders });
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function rewriteOdyseeM3u8(body = "", baseUrl = "") {
  const lines = String(body).split(/\r?\n/);
  const isMaster = lines.some((l) => l.trim().startsWith("#EXT-X-STREAM-INF"));

  const wrapPlaylistOnly = (uri) => {
    try {
      const abs = new URL(uri, baseUrl).toString();
      const isPlaylist = isMaster || /\.m3u8(\?|$)/i.test(abs);
      if (!isPlaylist) {
        // Offload heavy `.ts` / `.m4s` video segments directly to `odycdn.com`!
        // Saves 100% of Koyeb Free Tier CPU & RAM while keeping playlist resolution same-origin.
        return abs;
      }
      const qs = new URLSearchParams({ stream: "1", u: abs });
      return `/api/player/odysee?${qs.toString()}`;
    } catch {
      return uri;
    }
  };

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${wrapPlaylistOnly(uri)}"`);
      }
      return wrapPlaylistOnly(trimmed);
    })
    .join("\n");
}

/**
 * Mode 1 — Resolve Odysee metadata & direct stream:
 *   `GET /api/player/odysee?url=<odysee_watch_or_embed_url>[&refresh=1]`
 *   Resolves ANY Odysee URL (even with `%24/embed/`, renamed channels, or old hashes!)
 *   into:
 *     - `directStreamUrl`: same-origin native MP4/HLS stream (`/api/player/odysee?stream=1&u=...`)
 *       that plays directly inside `<NativeStreamVideo>` — completely immune to Odysee's
 *       embedded SPA 404 screen!
 *     - `embedUrl`: canonical `https://odysee.com/$/embed/<name>/<40-char-claimId>` fallback.
 *
 * Mode 2 — Stream byte-ranges / HLS playlists from Odysee CDN (`odycdn.com`):
 *   `GET /api/player/odysee?stream=1&u=<odycdn_url>`
 */
export async function GET(request) {
  // Anti-scrape guard: the player resolvers are the most abusable endpoints
  // (each hit costs an upstream request), so cap them per IP.
  {
    const limited = rateLimitPlayer(request);
    if (limited) return limited;
  }

  try {
    const { searchParams } = new URL(request.url);
    const isStream = searchParams.get("stream") === "1";

    if (isStream) {
      const targetUrl = (searchParams.get("u") || "").trim();
      if (!targetUrl || !isAllowedOdyseeCdnHost(targetUrl)) {
        return NextResponse.json(
          { error: "Missing or disallowed Odysee CDN URL" },
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const range = request.headers.get("range") || "";
      const reqHeaders = {
        "User-Agent": UA,
        Accept: "*/*",
        "Accept-Encoding": "identity",
        Referer: "https://odysee.com/",
        Origin: "https://odysee.com",
      };
      if (range) reqHeaders.Range = range;

      const upstreamRes = await fetchOdyseeWithRangePreserved(targetUrl, reqHeaders);

      if (!upstreamRes.ok && upstreamRes.status !== 206) {
        return NextResponse.json(
          { error: `Odysee CDN returned HTTP ${upstreamRes.status}` },
          { status: 502, headers: CORS_HEADERS }
        );
      }

      const contentType = (upstreamRes.headers.get("content-type") || "").toLowerCase();
      const finalBaseUrl = upstreamRes._finalUrl || upstreamRes.url || targetUrl;
      const looksLikeM3u8 =
        /mpegurl|m3u8/i.test(contentType) || /\.m3u8(\?|$)/i.test(finalBaseUrl);

      if (looksLikeM3u8) {
        const text = await upstreamRes.text();
        if (text.trimStart().startsWith("#EXTM3U")) {
          const rewritten = rewriteOdyseeM3u8(text, finalBaseUrl);
          return new Response(rewritten, {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
              "Cache-Control": "no-store",
            },
          });
        }
      }

      const passthroughHeaders = new Headers(CORS_HEADERS);
      passthroughHeaders.set("Content-Type", contentType || "video/mp4");
      passthroughHeaders.set("Cache-Control", "public, max-age=3600");
      for (const h of ["content-length", "content-range", "accept-ranges", "etag"]) {
        const val = upstreamRes.headers.get(h);
        if (val) passthroughHeaders.set(h, val);
      }
      if (!passthroughHeaders.has("accept-ranges")) {
        passthroughHeaders.set("Accept-Ranges", "bytes");
      }

      if (request.signal && upstreamRes.body) {
        const cancelUpstream = () => {
          try {
            upstreamRes.body?.cancel?.();
          } catch {}
        };
        if (request.signal.aborted) cancelUpstream();
        else request.signal.addEventListener("abort", cancelUpstream, { once: true });
      }

      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        headers: passthroughHeaders,
      });
    }

    // Mode 1: Resolve Odysee URL
    const rawUrl = (searchParams.get("url") || "").trim();
    const forceRefresh = searchParams.get("refresh") === "1";

    if (!rawUrl || !isOdyseeUrl(rawUrl)) {
      return NextResponse.json(
        { ok: false, error: "Valid odysee.com URL required" },
        { status: 400 }
      );
    }

    const resolved = await extractOdyseeVideo(rawUrl, { forceRefresh });
    if (!resolved) {
      return NextResponse.json(
        { ok: false, error: "Could not resolve Odysee URL" },
        { status: 502 }
      );
    }

    const proxiedStreamUrl = resolved.streamUrl
      ? `/api/player/odysee?${new URLSearchParams({
          stream: "1",
          u: resolved.streamUrl,
        }).toString()}`
      : "";

    // Offload Odysee MP4 streaming directly to `odycdn.com` by default so Koyeb Free Tier
    // (`0.1 vCPU` / `512MB RAM`) uses ZERO bandwidth/CPU/RAM for video bytes, while keeping
    // `proxiedStreamUrl` ready as automatic fallback!
    const primaryStreamUrl =
      resolved.streamType === "hls"
        ? proxiedStreamUrl
        : resolved.streamUrl || proxiedStreamUrl;

    return NextResponse.json({
      ok: true,
      found: resolved.found,
      claimId: resolved.claimId || "",
      title: resolved.title || "",
      poster: resolved.poster || "",
      embedUrl: resolved.embedUrl,
      streamType: resolved.streamType || "mp4",
      streamUrl: primaryStreamUrl,
      proxiedStreamUrl,
      rawStreamUrl: resolved.streamUrl || "",
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: publicError(e, "Stream unavailable") }, { status: 500 });
  }
}

export async function HEAD(request) {
  const res = await GET(request);
  return new Response(null, {
    status: res.status,
    headers: res.headers,
  });
}
