import { NextResponse } from "next/server";
import { publicError } from "@/lib/public-data";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { viewerKeyFromHeaders } from "@/lib/client-ip";
import View from "@/models/View";
import { applyViewIncrementToCache, getSeriesBySlug, getSeriesTotalViews } from "@/data/catalog";

export const runtime = "nodejs";

/**
 * How long one person's look at the same episode is remembered.
 *
 * Seven days, stored in the database: opening the same episode again — or the
 * same page after a reload, or after a redeploy — does NOT add another view.
 * The old in-memory 15-minute limiter was wiped by every restart, which is why
 * the count went up on every visit and gave fake numbers.
 */
const VIEW_MEMORY_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Marks this viewer as counted, atomically. Returns true only for the request
 * that actually won the insert, so two tabs cannot both add a view.
 */
async function claimView(slug, ep, viewerKey) {
  const now = Date.now();
  try {
    // Drop our own expired row first: the TTL monitor runs about once a minute,
    // so a stale row could otherwise block a legitimate new view.
    await View.collection.deleteOne({ slug, ep, key: viewerKey, expiresAt: { $lte: new Date(now) } });
    await View.collection.insertOne({
      slug,
      ep,
      key: viewerKey,
      expiresAt: new Date(now + VIEW_MEMORY_MS),
      createdAt: new Date(now),
      updatedAt: new Date(now),
    });
    return true;
  } catch (e) {
    // Duplicate key = this person was already counted -> not a new view.
    if (e && (e.code === 11000 || e.code === 11001)) return false;
    // If the bookkeeping store itself fails we prefer NOT to add a view: a
    // missing view is far better than fake ones.
    return false;
  }
}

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
    // Fast in-memory guard first (cheap, per instance), then the persistent one.
    const rate = checkRateLimit(rateKey, 1, 60 * 1000);
    const viewerKey = viewerKeyFromHeaders(request.headers);
    const alreadyCounted = rate.allowed ? !(await claimView(slug, ep, viewerKey)) : true;

    if (alreadyCounted) {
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
