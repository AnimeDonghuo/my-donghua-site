import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { invalidateCatalogCache } from "@/data/catalog";
import { publicError } from "@/lib/public-data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const keyOf = (server) => String(server?.embedUrl || "").trim().toLowerCase();
const dlKey = (server) => String(server?.url || "").trim().toLowerCase();

function mergeList(baseList = [], incoming = [], keyFn) {
  const out = Array.isArray(baseList) ? baseList.map((x) => ({ ...x })) : [];
  const seen = new Set(out.map(keyFn).filter(Boolean));
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const key = keyFn(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ ...item });
  }
  return out;
}

/**
 * POST /api/admin/series/merge
 * Body: { sourceSlug, targetSlug, mode?: "merge-episodes" | "move-episodes", deleteSource?: boolean }
 *
 * Fixes the classic batch problem: the same donghua created twice under two
 * spellings. Episodes move into the target, players/downloads are de-duplicated,
 * nothing is lost, and the empty duplicate is removed afterwards.
 */
export async function POST(request) {
  try {
    if (!(await isAdmin(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    await connectDB();

    const body = await request.json().catch(() => ({}));
    const sourceSlug = String(body.sourceSlug || "").trim().toLowerCase();
    const targetSlug = String(body.targetSlug || "").trim().toLowerCase();
    const deleteSource = body.deleteSource !== false;

    if (!sourceSlug || !targetSlug) {
      return NextResponse.json({ error: "Both source and target are required." }, { status: 400 });
    }
    if (sourceSlug === targetSlug) {
      return NextResponse.json({ error: "Pick two different series." }, { status: 400 });
    }

    const [source, target] = await Promise.all([
      Series.findOne({ slug: sourceSlug }),
      Series.findOne({ slug: targetSlug }),
    ]);
    if (!source) return NextResponse.json({ error: "Source series not found" }, { status: 404 });
    if (!target) return NextResponse.json({ error: "Target series not found" }, { status: 404 });

    let moved = 0;
    let merged = 0;

    const targetEpisodes = Array.isArray(target.episodes) ? target.episodes : [];
    const byNumber = new Map(targetEpisodes.map((e) => [Number(e.number), e]));

    for (const srcEp of Array.isArray(source.episodes) ? source.episodes : []) {
      const num = Number(srcEp.number);
      const existing = byNumber.get(num);
      if (existing) {
        existing.servers = mergeList(existing.servers, srcEp.servers, keyOf);
        existing.downloadServers = mergeList(
          existing.downloadServers,
          srcEp.downloadServers,
          dlKey
        );
        if (!String(existing.title || "").trim() && String(srcEp.title || "").trim()) {
          existing.title = srcEp.title;
        }
        if (!existing.telegramMessageId && srcEp.telegramMessageId) {
          existing.telegramMessageId = srcEp.telegramMessageId;
          existing.telegramAnnounced = true;
        }
        existing.views = Math.max(Number(existing.views || 0), Number(srcEp.views || 0));
        merged += 1;
      } else {
        targetEpisodes.push(srcEp);
        byNumber.set(num, srcEp);
        moved += 1;
      }
    }

    target.episodes = targetEpisodes.sort((a, b) => Number(a.number) - Number(b.number));
    target.markModified("episodes");

    // Keep series-level data when the target is missing it.
    if (!String(target.cover || "").trim() && source.cover) target.cover = source.cover;
    if (!String(target.banner || "").trim() && source.banner) target.banner = source.banner;
    if (!String(target.synopsis || "").trim() && source.synopsis) target.synopsis = source.synopsis;
    if (!String(target.altTitle || "").trim() && source.altTitle) target.altTitle = source.altTitle;
    if (!(target.genres || []).length && (source.genres || []).length) {
      target.genres = source.genres;
    }
    if (!String(target.studio || "").trim() && source.studio) target.studio = source.studio;
    if (Array.isArray(target.streamingServers) || Array.isArray(source.streamingServers)) {
      target.streamingServers = mergeList(
        target.streamingServers,
        source.streamingServers,
        keyOf
      );
    }
    if (Array.isArray(target.downloadServers) || Array.isArray(source.downloadServers)) {
      target.downloadServers = mergeList(
        target.downloadServers,
        source.downloadServers,
        dlKey
      );
    }
    target.totalSeasons = Math.max(Number(target.totalSeasons || 1), Number(source.totalSeasons || 1));

    await target.save();

    if (deleteSource) {
      await Series.deleteOne({ slug: source.slug });
    } else {
      source.episodes = [];
      source.markModified("episodes");
      await source.save();
    }

    invalidateCatalogCache();

    return NextResponse.json({
      ok: true,
      targetSlug: target.slug,
      targetTitle: target.title,
      totalEpisodes: target.episodes.length,
      moved,
      merged,
      sourceDeleted: deleteSource,
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: publicError(e, "Could not merge those two series") },
      { status: 500 }
    );
  }
}
