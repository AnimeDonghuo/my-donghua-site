import { NextResponse } from "next/server";
import { getDailymotionVideoId } from "@/lib/embed-url";
import {
  extractDailymotionStream,
  isAllowedDailymotionHost,
  dmUpstreamFetch,
} from "@/lib/dm-hls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/player/dm-stream?video=<id_or_url>&refresh=0|1
 * or GET /api/player/dm-stream?vtt=<encoded_subtitle_url>
 *
 * Extracts direct HLS `.m3u8` + subtitle tracks from Dailymotion's metadata API
 * using the saved proxy pool (`dm_proxy_pool` + direct race), completely bypassing
 * Dailymotion's iframe `"forbidden"` restrictions on already-uploaded videos!
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);

    // Subtitle VTT proxy (ensures `<track>` loads cleanly without CORS errors)
    const vttUrl = (searchParams.get("vtt") || "").trim();
    if (vttUrl) {
      if (!isAllowedDailymotionHost(vttUrl)) {
        return NextResponse.json({ error: "Disallowed subtitle host" }, { status: 400 });
      }
      const proxyParam = (searchParams.get("p") || "").trim() || null;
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

    const extracted = await extractDailymotionStream(videoId, { forceRefresh });
    if (!extracted || !extracted.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: "Could not extract Dailymotion stream (check Admin -> Telegram proxy pool if server IP is blocked).",
        },
        { status: 502 }
      );
    }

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
    return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
  }
}
