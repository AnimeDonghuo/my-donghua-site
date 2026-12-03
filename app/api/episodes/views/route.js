import { NextResponse } from "next/server";
import { publicError } from "@/lib/public-data";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { applyViewIncrementToCache, getSeriesBySlug, getSeriesTotalViews } from "@/data/catalog";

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
    return NextResponse.json({ views: 0, seriesViews: 0 }, { status: 200 });
  }
}

/**
 * POST /api/episodes/views
 * Body: { slug, episodeNumber, seriesOnly }
 * Increments episode view count + series total views (or series-only views when
 * `seriesOnly: true` on `/series/[slug]`), rate-limited per IP so refresh spam
 * does not artificially inflate numbers, and updates in-memory caches immediately!
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const slug = String(body.slug || "").trim().toLowerCase();
    const seriesOnly = Boolean(body.seriesOnly);
    const ep = seriesOnly ? 0 : Number(body.episodeNumber || 1);

    if (!slug) {
      return NextResponse.json({ error: "slug is required" }, { status: 400 });
    }

    const conn = await connectDB();
    if (!conn) {
      return NextResponse.json({ ok: true, views: 1, seriesViews: 1 });
    }

    const ip = getClientIp(request);
    const rateKey = seriesOnly ? `series_view:${ip}:${slug}` : `ep_view:${ip}:${slug}:${ep}`;
    // Count at most 1 view per IP per episode/post every 15 minutes
    const rate = checkRateLimit(rateKey, 1, 15 * 60 * 1000);

    if (!rate.allowed) {
      // Serve directly from in-memory `getSeriesBySlug` cache (0 MongoDB load on repeat refreshes!)
      const cachedDoc = await getSeriesBySlug(slug);
      if (!cachedDoc) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      const isMov = cachedDoc.contentType === "movie" || cachedDoc.type === "Movie";
      const totalViews = getSeriesTotalViews(cachedDoc);
      const curEp = (cachedDoc.episodes || []).find((e) => Number(e.number) === ep);
      return NextResponse.json({
        ok: true,
        counted: false,
        views: isMov || seriesOnly ? totalViews : Number(curEp?.views || 0),
        seriesViews: totalViews,
      });
    }

    const doc = await Series.findOne(
      { slug },
      { views: 1, contentType: 1, type: 1, "episodes.number": 1, "episodes.views": 1 }
    ).lean();

    if (!doc) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const isMovie = doc.contentType === "movie" || doc.type === "Movie";
    const baseSeriesViews = Math.max(
      Number(doc.views || 0),
      (doc.episodes || []).reduce((acc, e) => acc + Number(e?.views || 0), 0)
    );

    // Use collection.updateOne so incrementing views NEVER mutates `Series.updatedAt`
    // (keeping Latest Releases order untouched!), and sync in-memory catalog cache immediately!
    if (isMovie || seriesOnly) {
      await Series.collection.updateOne({ slug }, { $inc: { views: 1 } });
      const nextSeriesViews = baseSeriesViews + 1;
      applyViewIncrementToCache(slug, 0, nextSeriesViews, null);
      return NextResponse.json({
        ok: true,
        counted: true,
        views: nextSeriesViews,
        seriesViews: nextSeriesViews,
      });
    }

    const hasTargetEp = (doc.episodes || []).some((e) => Number(e.number) === ep);
    if (hasTargetEp) {
      await Series.collection.updateOne(
        { slug, "episodes.number": ep },
        { $inc: { views: 1, "episodes.$.views": 1 } }
      );
      const curEp = (doc.episodes || []).find((e) => Number(e.number) === ep);
      const nextEpViews = Number(curEp?.views || 0) + 1;
      const nextSeriesViews = baseSeriesViews + 1;
      applyViewIncrementToCache(slug, ep, nextSeriesViews, nextEpViews);
      return NextResponse.json({
        ok: true,
        counted: true,
        views: nextEpViews,
        seriesViews: nextSeriesViews,
      });
    }

    await Series.collection.updateOne({ slug }, { $inc: { views: 1 } });
    const nextSeriesViews = baseSeriesViews + 1;
    applyViewIncrementToCache(slug, 0, nextSeriesViews, null);
    return NextResponse.json({
      ok: true,
      counted: true,
      views: nextSeriesViews,
      seriesViews: nextSeriesViews,
    });
  } catch (e) {
    return NextResponse.json({ error: publicError(e, "Could not update views") }, { status: 500 });
  }
}
