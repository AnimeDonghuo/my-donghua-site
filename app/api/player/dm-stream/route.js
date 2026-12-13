import { NextResponse } from "next/server";
import { publicError } from "@/lib/public-data";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { getDailymotionVideoId } from "@/lib/embed-url";
import {
  extractDailymotionStream,
  isAllowedDailymotionHost,
  dmUpstreamFetch,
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

// How long the player trusts "the HD stream is down" before trying again.
// Short on purpose: a freshly fixed proxy must bring HD back quickly.
const DIRECT_DOWN_MS = 10 * 60 * 1000;
let directDownUntil = 0;

/**
 * GET /api/player/dm-stream?video=<id_or_url>&refresh=0|1
 * or GET /api/player/dm-stream?vtt=<encoded_subtitle_url>
 *
 * Extracts direct HLS `.m3u8` + subtitle tracks from Dailymotion's metadata API
 * using the saved proxy pool (`dm_proxy_pool` + direct race), completely bypassing
 * Dailymotion's iframe `"forbidden"` restrictions on already-uploaded videos!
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

    // Subtitle VTT proxy (ensures `<track>` loads cleanly without CORS errors)
    const vttUrl = (searchParams.get("vtt") || "").trim();
    if (vttUrl) {
      if (!isAllowedDailymotionHost(vttUrl)) {
        return NextResponse.json({ error: "Disallowed subtitle host" }, { status: 400 });
      }
      const requestedProxy = (searchParams.get("p") || "").trim();
      // SSRF guard: only a proxy from our own pool is accepted.
      const proxyParam = requestedProxy && (await isSavedPoolProxy(requestedProxy)) ? requestedProxy : null;
      const vttRes = await dmUpstreamFetch(vttUrl, proxyParam);
      if (!vttRes || !vttRes.ok) {
        return NextResponse.json({ error: "Subtitle fetch failed" }, { status: 502 });
      }
      const vttText = await vttRes.text();
      return new Response(vttText, {
        status: 200,
        headers: {
          "Content-Type": "text/vtt; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    const raw = (searchParams.get("video") || searchParams.get("url") || "").trim();
    const forceRefresh = searchParams.get("refresh") === "1";
    const proxySegments = searchParams.get("seg") === "1";

    if (!raw) {
      return NextResponse.json({ ok: false, error: "video parameter required" }, { status: 400 });
    }

    const videoId = /^[A-Za-z0-9]{5,}$/.test(raw) ? raw : getDailymotionVideoId(raw);
    if (!videoId) {
      return NextResponse.json({ ok: false, error: "Invalid Dailymotion video ID" }, { status: 400 });
    }

    // `status=1` is the cheap question the player asks before it shows the
    // spinner: is our own HD route worth trying at all?
    if (searchParams.get("status")) {
      return NextResponse.json({
        ok: true,
        directDown: directDownUntil > Date.now(),
        retryInMs: Math.max(0, directDownUntil - Date.now()),
      });
    }

    const extracted = await extractDailymotionStream(videoId, { forceRefresh });
    if (!extracted || !extracted.ok) {
      // Remember that the HD stream is not obtainable from this server right now.
      // The player asks this first, so a viewer is sent straight to the Studio
      // player instead of watching a spinner until it times out — the "never
      // works, users leave" complaint. Short memory: a fixed pool retries quickly.
      directDownUntil = Date.now() + DIRECT_DOWN_MS;
      return NextResponse.json(
        {
          ok: false,
          directDown: true,
          error:
            "The HD stream is not reachable from our server right now — use the Studio player (it works without our proxy).",
        },
        { status: 502 }
      );
    }
    directDownUntil = 0;

    const subtitles = (extracted.subtitles || []).map((sub) => {
      const p = new URLSearchParams();
      p.set("vtt", sub.url);
      if (extracted.proxyUrl) p.set("p", extracted.proxyUrl);
      return {
        lang: sub.lang,
        label: sub.label,
        src: `/api/player/dm-stream?${p.toString()}`,
      };
    });

    if (extracted.streamType === "hls") {
      const hlsParams = new URLSearchParams();
      hlsParams.set("video", videoId);
      if (proxySegments) hlsParams.set("seg", "1");
      return NextResponse.json({
        ok: true,
        videoId,
        title: extracted.title,
        duration: extracted.duration,
        poster: extracted.poster,
        streamType: "hls",
        streamUrl: `/api/player/hls?${hlsParams.toString()}`,
        qualities: extracted.qualities || [],
        subtitles,
        viaProxy: Boolean(extracted.proxyUrl),
      });
    }

    return NextResponse.json({
      ok: true,
      videoId,
      title: extracted.title,
      duration: extracted.duration,
      poster: extracted.poster,
      streamType: "mp4",
      streamUrl: extracted.mp4Url,
      qualities: [],
      subtitles,
      viaProxy: Boolean(extracted.proxyUrl),
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: publicError(e, "Stream unavailable") }, { status: 500 });
  }
}
