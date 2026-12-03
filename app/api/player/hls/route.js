import { NextResponse } from "next/server";
import { publicError } from "@/lib/public-data";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  extractDailymotionStream,
  isAllowedDailymotionHost,
  dmResilientUpstreamFetch,
  rewriteM3u8Playlist,
} from "@/lib/dm-hls";
import { isSavedPoolProxy } from "@/lib/dm-proxy";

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

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Range",
  "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
};

// Short-lived in-memory cache for rewritten VOD child `.m3u8` playlists so quality switches
// or concurrent viewers don't re-fetch & re-parse the same manifest repeatedly on Koyeb 0.1 vCPU
const childPlaylistCache = new Map();
const CHILD_PLAYLIST_TTL_MS = 60 * 1000;

function pipeAbortOnDisconnect(clientSignal, upstreamRes) {
  if (!clientSignal || !upstreamRes?.body) return upstreamRes.body;
  const onAbort = () => {
    try {
      upstreamRes.body?.cancel?.();
    } catch {}
  };
  if (clientSignal.aborted) {
    onAbort();
  } else {
    clientSignal.addEventListener("abort", onAbort, { once: true });
  }
  return upstreamRes.body;
}

/** Cookie passthrough for Dailymotion CDN — strip anything that is not a header-safe value. */
function sanitizeCookieParam(raw) {
  return String(raw || "")
    .replace(/[\r\n]/g, "")
    .slice(0, 512);
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

/**
 * GET /api/player/hls?video=<videoId>[&seg=1][&refresh=1]
 *   -> Serves the rewritten master `.m3u8` for `<videoId>` with `v1st` cookies.
 *
 * GET /api/player/hls?u=<upstream_dailymotion_url>[&p=<proxyUrl>][&c=<cookie>][&vid=<videoId>][&seg=1]
 *   -> Fetches child quality/audio `.m3u8` playlists (or media segments when `seg=1`)
 *      with automatic multi-proxy fallback (`dmResilientUpstreamFetch`) so a public
 *      proxy dropping mid-episode NEVER breaks playback!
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
    const videoId = (searchParams.get("video") || "").trim();
    const targetUrl = (searchParams.get("u") || "").trim();
    const requestedProxy = (searchParams.get("p") || "").trim();
    const proxyUrl = requestedProxy && (await isSavedPoolProxy(requestedProxy)) ? requestedProxy : null;
    const cookieParam = sanitizeCookieParam(searchParams.get("c"));
    const parentVid = (searchParams.get("vid") || "").trim();
    const proxySegments = searchParams.get("seg") === "1";
    const forceRefresh = searchParams.get("refresh") === "1";

    // Mode 1: Serve master playlist by videoId
    if (videoId) {
      const extracted = await extractDailymotionStream(videoId, { forceRefresh });
      if (!extracted || !extracted.ok || !extracted.masterUrl || !extracted.masterBody) {
        return NextResponse.json(
          { error: "Unable to load Dailymotion HLS master manifest" },
          { status: 502, headers: CORS_HEADERS }
        );
      }

      const rewritten = rewriteM3u8Playlist(extracted.masterBody, extracted.masterUrl, {
        proxyUrl: extracted.proxyUrl,
        proxySegments,
        cookie: extracted.cookie || "",
        videoId,
      });

      return new Response(rewritten, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    // Mode 2: Serve child playlist or segment from allowed Dailymotion CDN host
    if (!targetUrl || !isAllowedDailymotionHost(targetUrl)) {
      return NextResponse.json(
        { error: "Missing or disallowed target URL" },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const rangeHeader = request.headers.get("range");
    const extraHeaders = {};
    if (rangeHeader) extraHeaders.Range = rangeHeader;
    if (cookieParam) extraHeaders.Cookie = cookieParam;

    const isManifestUrl =
      /\.m3u8(\?|$)/i.test(targetUrl) || /\/manifest\//i.test(targetUrl);

    if (isManifestUrl && !forceRefresh) {
      const mKey = `${targetUrl}|${proxySegments ? "1" : "0"}`;
      const hit = childPlaylistCache.get(mKey);
      if (hit && Date.now() - hit.at < CHILD_PLAYLIST_TTL_MS) {
        return new Response(hit.body, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
            "Cache-Control": "private, max-age=30",
          },
        });
      }
    }

    const upstreamRes = await dmResilientUpstreamFetch(
      targetUrl,
      proxyUrl,
      extraHeaders,
      {
        requirePartialContent: Boolean(rangeHeader && !isManifestUrl),
        timeoutMs: isManifestUrl ? 5000 : 12000,
      }
    );

    if (!upstreamRes || (!upstreamRes.ok && upstreamRes.status !== 206)) {
      return NextResponse.json(
        { error: `Upstream returned HTTP ${upstreamRes?.status || 0}` },
        { status: 502, headers: CORS_HEADERS }
      );
    }

    const contentType = (upstreamRes.headers.get("content-type") || "").toLowerCase();
    const looksLikePlaylist =
      /mpegurl|m3u8/i.test(contentType) || isManifestUrl;

    if (looksLikePlaylist) {
      const text = await upstreamRes.text();
      if (text.trimStart().startsWith("#EXTM3U")) {
        const finalBaseUrl = upstreamRes.url || targetUrl;
        const rewritten = rewriteM3u8Playlist(text, finalBaseUrl, {
          proxyUrl,
          proxySegments,
          cookie: cookieParam,
          videoId: parentVid,
        });
        if (rewritten.includes("#EXT-X-ENDLIST")) {
          if (childPlaylistCache.size >= 80) {
            const oldestKey = childPlaylistCache.keys().next().value;
            if (oldestKey) childPlaylistCache.delete(oldestKey);
          }
          childPlaylistCache.set(`${targetUrl}|${proxySegments ? "1" : "0"}`, {
            body: rewritten,
            at: Date.now(),
          });
        }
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

    const outHeaders = {
      ...CORS_HEADERS,
      "Content-Type": contentType || "video/mp2t",
      "Accept-Ranges": upstreamRes.headers.get("accept-ranges") || "bytes",
      "Cache-Control": "public, max-age=600",
    };
    const contentLength = upstreamRes.headers.get("content-length");
    if (contentLength) outHeaders["Content-Length"] = contentLength;
    const contentRange = upstreamRes.headers.get("content-range");
    if (contentRange) outHeaders["Content-Range"] = contentRange;

    return new Response(pipeAbortOnDisconnect(request.signal, upstreamRes), {
      status: upstreamRes.status === 206 ? 206 : 200,
      headers: outHeaders,
    });
  } catch (e) {
    return NextResponse.json(
      { error: publicError(e, "Stream unavailable") },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

export async function HEAD(request) {
  const res = await GET(request);
  return new Response(null, {
    status: res.status,
    headers: res.headers,
  });
}
