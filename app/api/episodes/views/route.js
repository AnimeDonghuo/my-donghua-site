import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const runtime = "nodejs";

/**
 * GET /api/episodes/views?slug=<slug>&ep=<number>
 * Returns current episode views & total series views.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const slug = String(searchParams.get("slug") || "").trim().toLowerCase();
    const ep = Number(searchParams.get("ep") || 0);

    if (!slug) {
      return NextResponse.json({ error: "slug is required" }, { status: 400 });
    }

    const conn = await connectDB();
    if (!conn) {
      return NextResponse.json({ views: 0, seriesViews: 0 });
    }

    const doc = await Series.findOne(
      { slug },
      { views: 1, contentType: 1, type: 1, "episodes.number": 1, "episodes.views": 1 }
    ).lean();

    if (!doc) {
      return NextResponse.json({ views: 0, seriesViews: 0 });
    }

    const isMovie = doc.contentType === "movie" || doc.type === "Movie";
    if (isMovie || !ep) {
      return NextResponse.json({
        views: Number(doc.views || 0),
        seriesViews: Number(doc.views || 0),
      });
    }

    const epObj = (doc.episodes || []).find((e) => Number(e.number) === ep);
    return NextResponse.json({
      views: Number(epObj?.views || 0),
      seriesViews: Number(doc.views || 0),
    });
  } catch (e) {
    return NextResponse.json({ views: 0, seriesViews: 0, error: e.message }, { status: 200 });
  }
}

/**
 * POST /api/episodes/views
 * Body: { slug, episodeNumber }
 * Increments episode view count + series total views (rate-limited per IP+episode
 * so refresh spam does not artificially inflate numbers).
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const slug = String(body.slug || "").trim().toLowerCase();
    const ep = Number(body.episodeNumber || 1);

    if (!slug) {
      return NextResponse.json({ error: "slug is required" }, { status: 400 });
    }

    const conn = await connectDB();
    if (!conn) {
      return NextResponse.json({ ok: true, views: 1, seriesViews: 1 });
    }

    const ip = getClientIp(request);
    // Count at most 1 view per IP per episode every 15 minutes
    const rate = checkRateLimit(`ep_view:${ip}:${slug}:${ep}`, 1, 15 * 60 * 1000);

    const doc = await Series.findOne(
      { slug },
      { views: 1, contentType: 1, type: 1, "episodes.number": 1, "episodes.views": 1 }
    ).lean();

    if (!doc) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const isMovie = doc.contentType === "movie" || doc.type === "Movie";

    if (!rate.allowed) {
      const curEp = (doc.episodes || []).find((e) => Number(e.number) === ep);
      return NextResponse.json({
        ok: true,
        counted: false,
        views: isMovie ? Number(doc.views || 0) : Number(curEp?.views || 0),
        seriesViews: Number(doc.views || 0),
      });
    }

    // Use collection.updateOne with `timestamps: false` behavior so incrementing
    // views NEVER mutates `Series.updatedAt` (keeping Latest Releases order untouched!)
    if (isMovie) {
      await Series.collection.updateOne({ slug }, { $inc: { views: 1 } });
      const nextViews = Number(doc.views || 0) + 1;
      return NextResponse.json({
        ok: true,
        counted: true,
        views: nextViews,
        seriesViews: nextViews,
      });
    }

    const hasTargetEp = (doc.episodes || []).some((e) => Number(e.number) === ep);
    if (hasTargetEp) {
      await Series.collection.updateOne(
        { slug, "episodes.number": ep },
        { $inc: { views: 1, "episodes.$.views": 1 } }
      );
      const curEp = (doc.episodes || []).find((e) => Number(e.number) === ep);
      return NextResponse.json({
        ok: true,
        counted: true,
        views: Number(curEp?.views || 0) + 1,
        seriesViews: Number(doc.views || 0) + 1,
      });
    }

    await Series.collection.updateOne({ slug }, { $inc: { views: 1 } });
    return NextResponse.json({
      ok: true,
      counted: true,
      views: Number(doc.views || 0) + 1,
      seriesViews: Number(doc.views || 0) + 1,
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
