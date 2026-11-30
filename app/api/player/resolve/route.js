import { NextResponse } from "next/server";
import {
  getDailymotionVideoId,
  hasDailymotionPlayerId,
} from "@/lib/embed-url";
import {
  resolvePlayerUrl,
  extractPlayerIdFromText,
  recordResolvedPlayerId,
} from "@/lib/player-resolver";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { invalidateCatalogCache } from "@/data/catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Track already-written `slug:videoId -> resolvedUrl` pairs in memory so viewer hits
// NEVER repeatedly pull full Series documents or wipe `invalidateCatalogCache()`!
const writtenPidMemo = new Set();

async function writeBackPlayerIdToSeries(slug, videoId, resolvedUrl) {
  if (!slug || !videoId || !hasDailymotionPlayerId(resolvedUrl)) return;
  const memoKey = `${slug}:${videoId}:${resolvedUrl}`;
  if (writtenPidMemo.has(memoKey)) return;
  if (writtenPidMemo.size >= 500) writtenPidMemo.clear();
  writtenPidMemo.add(memoKey);

  try {
    const conn = await connectDB();
    if (!conn) return;
    const doc = await Series.findOne({ slug });
    if (!doc) return;

    let changed = false;

    for (const s of doc.streamingServers || []) {
      if (getDailymotionVideoId(s.embedUrl) === videoId && s.embedUrl !== resolvedUrl) {
        s.embedUrl = resolvedUrl;
        changed = true;
      }
    }

    for (const ep of doc.episodes || []) {
      for (const s of ep.servers || []) {
        if (getDailymotionVideoId(s.embedUrl) === videoId && s.embedUrl !== resolvedUrl) {
          s.embedUrl = resolvedUrl;
          changed = true;
        }
      }
    }

    if (changed) {
      await doc.save();
    }
  } catch {
    // best-effort write-back
  }
}

/**
 * GET /api/player/resolve?url=<dailymotion_url_or_id>&slug=<optional_series_slug>
 * Resolves a Dailymotion video to its Studio `/player/<pid>.html?video=<id>` URL
 * (using the persistent DB cache + proxy pool) and writes any newly discovered
 * `<pid>` back to the Series document so future loads are 0ms.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const raw = (searchParams.get("url") || searchParams.get("video") || "").trim();
    const slug = (searchParams.get("slug") || "").trim();

    if (!raw) {
      return NextResponse.json({ error: "url or video parameter required" }, { status: 400 });
    }

    const inputUrl = /^[A-Za-z0-9]{5,}$/.test(raw)
      ? `https://www.dailymotion.com/video/${raw}`
      : raw;
    const videoId = getDailymotionVideoId(inputUrl);
    if (!videoId) {
      return NextResponse.json({ url: raw, hasPlayerId: false });
    }

    const resolvedUrl = await resolvePlayerUrl(inputUrl, { deadlineMs: 2200 });
    const hasPid = hasDailymotionPlayerId(resolvedUrl);

    if (hasPid && slug) {
      writeBackPlayerIdToSeries(slug, videoId, resolvedUrl);
    }

    return NextResponse.json({
      url: resolvedUrl,
      videoId,
      hasPlayerId: hasPid,
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

/**
 * POST /api/player/resolve
 * Body: { videoId, playerId, url, slug }
 * Allows the browser client to persist a Studio `playerId` discovered directly
 * from `api.dailymotion.com` or `dailymotion.com/services/oembed` so that every
 * future page load for every user gets the exact Studio player immediately.
 */
export async function POST(request) {
  try {
    const body = await request.json();
    const rawUrl = String(body?.url || "").trim();
    const videoId =
      (body?.videoId && /^[A-Za-z0-9]{5,}$/.test(String(body.videoId).trim())
        ? String(body.videoId).trim()
        : null) || getDailymotionVideoId(rawUrl);

    const playerId =
      (body?.playerId && /^[A-Za-z0-9_-]{2,}$/.test(String(body.playerId).trim())
        ? String(body.playerId).trim()
        : null) || extractPlayerIdFromText(rawUrl);

    if (!videoId || !playerId) {
      return NextResponse.json({ ok: false, error: "Valid videoId and playerId required" }, { status: 400 });
    }

    const savedUrl = recordResolvedPlayerId(videoId, playerId);
    const slug = String(body?.slug || "").trim();
    if (savedUrl && slug) {
      await writeBackPlayerIdToSeries(slug, videoId, savedUrl);
    }

    return NextResponse.json({ ok: true, url: savedUrl, videoId, playerId });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
  }
}
