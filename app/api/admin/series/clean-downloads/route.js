import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { invalidateCatalogCache } from "@/data/catalog";
import { publicError } from "@/lib/public-data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Keeps only download rows that really point somewhere and removes duplicates.
 * Returns { kept, removed } for one list.
 */
function cleanList(list) {
  if (!Array.isArray(list)) return { list: [], removed: 0 };
  const seen = new Set();
  const out = [];
  let removed = 0;
  for (const raw of list) {
    const url = String(raw?.url || "").trim();
    if (!raw || typeof raw !== "object" || !url) {
      removed += 1;
      continue;
    }
    const key = `${url.toLowerCase()}::${String(raw?.quality || "").trim()}`;
    if (seen.has(key)) {
      removed += 1;
      continue;
    }
    seen.add(key);
    out.push({
      ...raw,
      name: String(raw.name || "").trim() || "Download",
      url,
      quality: String(raw.quality || "1080p").trim(),
    });
  }
  return { list: out, removed };
}

/**
 * POST /api/admin/series/clean-downloads
 * Repairs already-stored data: deletes empty placeholder download rows (the ones
 * that made the public Download panel appear with nothing inside) and collapses
 * duplicate links. Safe to run any time.
 */
export async function POST(request) {
  try {
    if (!(await isAdmin(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    await connectDB();

    const docs = await Series.find({}, { slug: 1, downloadServers: 1, episodes: 1 });
    let seriesChanged = 0;
    let removedTotal = 0;

    for (const doc of docs) {
      let touched = false;

      const seriesClean = cleanList(doc.downloadServers);
      if (seriesClean.removed > 0) {
        doc.downloadServers = seriesClean.list;
        removedTotal += seriesClean.removed;
        touched = true;
      }

      for (const ep of doc.episodes || []) {
        const epClean = cleanList(ep.downloadServers);
        if (epClean.removed > 0) {
          ep.downloadServers = epClean.list;
          removedTotal += epClean.removed;
          touched = true;
        }
      }

      if (touched) {
        doc.markModified("episodes");
        doc.markModified("downloadServers");
        await doc.save();
        seriesChanged += 1;
      }
    }

    if (seriesChanged) invalidateCatalogCache();

    return NextResponse.json({
      ok: true,
      seriesChanged,
      removed: removedTotal,
      message:
        removedTotal > 0
          ? `Removed ${removedTotal} empty/duplicate download row(s) from ${seriesChanged} series.`
          : "Everything is already clean — no empty or duplicate download rows found.",
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: publicError(e, "Could not clean the download links") },
      { status: 500 }
    );
  }
}
