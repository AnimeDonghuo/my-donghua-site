import { NextResponse } from "next/server";
import {
  extractDailymotionStream,
  isAllowedDailymotionHost,
  dmResilientUpstreamFetch,
  rewriteM3u8Playlist,
} from "@/lib/dm-hls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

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
  try {
    const { searchParams } = new URL(request.url);
    const videoId = (searchParams.get("video") || "").trim();
    const targetUrl = (searchParams.get("u") || "").trim();
    const proxyUrl = (searchParams.get("p") || "").trim() || null;
    const cookieParam = (searchParams.get("c") || "").trim();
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

    const upstreamRes = await dmResilientUpstreamFetch(targetUrl, proxyUrl, extraHeaders);

    if (!upstreamRes || (!upstreamRes.ok && upstreamRes.status !== 206)) {
      return NextResponse.json(
        { error: `Upstream returned HTTP ${upstreamRes?.status || 0}` },
        { status: 502, headers: CORS_HEADERS }
      );
    }

    const contentType = (upstreamRes.headers.get("content-type") || "").toLowerCase();
    const looksLikePlaylist =
      /mpegurl|m3u8/i.test(contentType) ||
      /\.m3u8(\?|$)/i.test(targetUrl) ||
      /\/manifest\//i.test(targetUrl);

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

    const buf = await upstreamRes.arrayBuffer();
    const outHeaders = {
      ...CORS_HEADERS,
      "Content-Type": contentType || "video/mp2t",
      "Cache-Control": "public, max-age=600",
    };
    const contentRange = upstreamRes.headers.get("content-range");
    if (contentRange) outHeaders["Content-Range"] = contentRange;

    return new Response(buf, {
      status: upstreamRes.status === 206 ? 206 : 200,
      headers: outHeaders,
    });
  } catch (e) {
    return NextResponse.json(
      { error: e.message },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
