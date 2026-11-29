import { NextResponse } from "next/server";
import { isRumbleUrl } from "@/lib/embed-url";
import { extractRumbleVideo } from "@/lib/rumble-resolver";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/player/rumble?url=<rumble_watch_or_embed_url>&refresh=0|1
 *
 * Resolves ANY Rumble link (such as `https://rumble.com/v7j3378-wdqk-s7-ep-1-eng.html`)
 * into BOTH:
 *  - `embedUrl`: `https://rumble.com/embed/<real_embed_id>/` (official Rumble iframe)
 *  - `mp4Qualities` / `hlsUrl` / `subtitles`: direct high-speed native `<video>` streams!
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const rawUrl = (searchParams.get("url") || "").trim();
    const forceRefresh = searchParams.get("refresh") === "1";

    if (!rawUrl || !isRumbleUrl(rawUrl)) {
      return NextResponse.json(
        { ok: false, error: "Valid rumble.com URL required" },
        { status: 400 }
      );
    }

    const data = await extractRumbleVideo(rawUrl, { forceRefresh });
    if (!data || !data.embedId) {
      return NextResponse.json(
        { ok: false, error: "Could not resolve Rumble video embed ID" },
        { status: 502 }
      );
    }

    return NextResponse.json({
      ok: true,
      ...data,
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
  }
}
