import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { invalidateCatalogCache } from "@/data/catalog";
import { canonicalServerName } from "@/lib/server-names";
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
/** Renames legacy player labels ("Hardsub English Ok.ru") to the short name. */
function normalizeServers(list) {
  if (!Array.isArray(list)) return { list: [], renamed: 0 };
  let renamed = 0;
  const out = list.map((s, idx) => {
    if (!s || typeof s !== "object") return s;
    const clean = canonicalServerName(String(s.name || "").trim() || `Server ${idx + 1}`, s.embedUrl);
    if (clean !== s.name) renamed += 1;
    return { ...s, name: clean };
  });
  return { list: out, renamed };
}

export async function POST(request) {
  try {
    if (!(await isAdmin(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    await connectDB();

    const docs = await Series.find(
      {},
      { slug: 1, downloadServers: 1, streamingServers: 1, episodes: 1 }
    );
    let seriesChanged = 0;
    let removedTotal = 0;
    let renamedTotal = 0;

    for (const doc of docs) {
      let touched = false;

      const seriesClean = cleanList(doc.downloadServers);
      if (seriesClean.removed > 0) {
        doc.downloadServers = seriesClean.list;
        removedTotal += seriesClean.removed;
        touched = true;
      }

      const seriesServers = normalizeServers(doc.streamingServers);
      if (seriesServers.renamed > 0) {
        doc.streamingServers = seriesServers.list;
        renamedTotal += seriesServers.renamed;
        touched = true;
      }

      for (const ep of doc.episodes || []) {
        const epClean = cleanList(ep.downloadServers);
        if (epClean.removed > 0) {
          ep.downloadServers = epClean.list;
          removedTotal += epClean.removed;
          touched = true;
        }

        const epServers = normalizeServers(ep.servers);
        if (epServers.renamed > 0) {
          ep.servers = epServers.list;
          renamedTotal += epServers.renamed;
          touched = true;
        }
      }

      if (touched) {
        doc.markModified("episodes");
        doc.markModified("downloadServers");
        doc.markModified("streamingServers");
        await doc.save();
        seriesChanged += 1;
      }
    }

    if (seriesChanged) invalidateCatalogCache();

    const parts = [];
    if (removedTotal > 0) parts.push(`removed ${removedTotal} empty/duplicate download row(s)`);
    if (renamedTotal > 0) parts.push(`shortened ${renamedTotal} player name(s) (e.g. "Ok.ru")`);

    return NextResponse.json({
      ok: true,
      seriesChanged,
      removed: removedTotal,
      renamed: renamedTotal,
      message:
        parts.length > 0
          ? `Cleaned ${seriesChanged} series: ${parts.join(", ")}.`
          : "Everything is already clean — no empty downloads, duplicates or long player names found.",
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: publicError(e, "Could not clean the download links") },
      { status: 500 }
    );
  }
}
