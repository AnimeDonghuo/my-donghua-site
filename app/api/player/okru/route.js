import { NextResponse } from "next/server";
import { publicError } from "@/lib/public-data";
import { isSavedPoolProxy } from "@/lib/dm-proxy";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { isOkRuUrl } from "@/lib/embed-url";
import {
  extractOkRuVideo,
  isAllowedOkCdnHost,
  fetchOkCdnStream,
} from "@/lib/okru-resolver";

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
  "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges, ETag",
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function rewriteOkM3u8(body = "", baseUrl = "", proxyUrl = null) {
  return String(body)
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (_, uri) => {
          try {
            const abs = new URL(uri, baseUrl).toString();
            const qs = new URLSearchParams({ stream: "1", u: abs });
            if (proxyUrl) qs.set("p", proxyUrl);
            return `URI="/api/player/okru?${qs.toString()}"`;
          } catch {
            return `URI="${uri}"`;
          }
        });
      }
      try {
        const abs = new URL(trimmed, baseUrl).toString();
        const qs = new URLSearchParams({ stream: "1", u: abs });
        if (proxyUrl) qs.set("p", proxyUrl);
        return `/api/player/okru?${qs.toString()}`;
      } catch {
        return line;
      }
    })
    .join("\n");
}

/**
 * Mode 1 — Resolve OK.ru metadata:
 *   `GET /api/player/okru?url=https://ok.ru/video/7034710002228`
 *   Returns `{ ok: true, videoId, embedUrl, poster, mp4Qualities, hlsUrl }`, where every
 *   URL points to our own same-origin stream proxy (`/api/player/okru?stream=1&...`) so
 *   ISP blocks / `ERR_CONNECTION_RESET` on `ok.ru` are completely bypassed!
 *
 * Mode 2 — Stream byte-ranges / HLS playlists from OK.ru CDN:
 *   `GET /api/player/okru?stream=1&u=<okcdn_url>[&p=<proxyUrl>]`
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
      const requestedProxy = (searchParams.get("p") || "").trim();
      // SSRF guard: only a proxy from our own pool is accepted.
      const proxyUrl =
        requestedProxy && (await isSavedPoolProxy(requestedProxy)) ? requestedProxy : null;

      if (!targetUrl || !isAllowedOkCdnHost(targetUrl)) {
        return NextResponse.json(
          { error: "Missing or disallowed OK.ru CDN URL" },
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const range = request.headers.get("range") || "";
      const upstreamRes = await fetchOkCdnStream(targetUrl, { proxyUrl, range });

      if (!upstreamRes || (!upstreamRes.ok && upstreamRes.status !== 206)) {
        return NextResponse.json(
          { error: `OK.ru CDN returned HTTP ${upstreamRes?.status || 0}` },
          { status: 502, headers: CORS_HEADERS }
        );
      }

      const contentType = (upstreamRes.headers.get("content-type") || "").toLowerCase();
      const looksLikeM3u8 =
        /mpegurl|m3u8/i.test(contentType) || /\.m3u8(\?|$)/i.test(targetUrl);

      if (looksLikeM3u8) {
        const rawText = await upstreamRes.text();
        const rewritten = rewriteOkM3u8(rawText, upstreamRes.url || targetUrl, proxyUrl);
        return new Response(rewritten, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }

      const passthroughHeaders = {
        ...CORS_HEADERS,
        "Content-Type": upstreamRes.headers.get("content-type") || "video/mp4",
        "Accept-Ranges": upstreamRes.headers.get("accept-ranges") || "bytes",
        "Cache-Control": "public, max-age=3600",
      };

      const contentLength = upstreamRes.headers.get("content-length");
      if (contentLength) passthroughHeaders["Content-Length"] = contentLength;

      const contentRange = upstreamRes.headers.get("content-range");
      if (contentRange) passthroughHeaders["Content-Range"] = contentRange;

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

    // Mode 1: Resolve OK.ru watch or embed URL
    const rawUrl = (searchParams.get("url") || "").trim();
    const forceRefresh = searchParams.get("refresh") === "1";

    if (!rawUrl || !isOkRuUrl(rawUrl)) {
      return NextResponse.json(
        { ok: false, error: "Valid ok.ru video URL required" },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const data = await extractOkRuVideo(rawUrl, { forceRefresh });
    if (!data) {
      return NextResponse.json(
        { ok: false, error: "Could not extract OK.ru stream metadata" },
        { status: 502, headers: CORS_HEADERS }
      );
    }

    const mp4Qualities = (data.qualities || []).map((q) => {
      const qs = new URLSearchParams({ stream: "1", u: q.cdnUrl });
      if (data.proxyUrl) qs.set("p", data.proxyUrl);
      const label = q.label || (q.height ? `${q.height}p` : "HD");
      return {
        quality: label,
        label,
        height: q.height,
        url: `/api/player/okru?${qs.toString()}`,
      };
    });

    let hlsUrl = "";
    if (data.hlsManifestUrl) {
      const qs = new URLSearchParams({ stream: "1", u: data.hlsManifestUrl });
      if (data.proxyUrl) qs.set("p", data.proxyUrl);
      hlsUrl = `/api/player/okru?${qs.toString()}`;
    }

    return NextResponse.json(
      {
        ok: true,
        videoId: data.videoId,
        title: data.title,
        poster: data.poster,
        embedUrl: data.embedUrl,
        mp4Qualities,
        hlsUrl,
        via: data.via,
      },
      { headers: CORS_HEADERS }
    );
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: publicError(e, "OK.ru stream unavailable") },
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
