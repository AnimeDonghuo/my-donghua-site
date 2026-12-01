"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import LiveReleaseBadge from "@/components/LiveReleaseBadge";

/**
 * Episode grid with 10-episode batches.
 *
 * A 500-episode series used to render 500 cards on the server, which made the
 * detail page heavy and laggy. Now only ONE window is rendered at a time:
 *
 *   • "Latest"  -> the newest 5 episodes (default)
 *   • "1-10", "11-20", … -> exactly those ten episodes
 *
 * The buttons are cheap and the DOM never holds more than 10 cards, so a
 * 500-episode show stays as fast as a 10-episode one.
 */
const LATEST_COUNT = 5;
const CHUNK_SIZE = 10;
const AUTO_BATCH_THRESHOLD = 12;

const chunkStartOf = (number) => Math.floor((Math.max(1, number) - 1) / CHUNK_SIZE) * CHUNK_SIZE + 1;

export default function EpisodeGrid({ slug, episodes = [], seriesDate = null }) {
  const desc = useMemo(
    () =>
      [...episodes]
        .filter((ep) => Number(ep?.number) > 0)
        .sort((a, b) => Number(b.number) - Number(a.number)),
    [episodes]
  );

  const batches = useMemo(() => {
    if (!desc.length) return [];
    const starts = new Set(desc.map((ep) => chunkStartOf(Number(ep.number))));
    return [...starts]
      .sort((a, b) => a - b)
      .map((start) => ({ start, end: start + CHUNK_SIZE - 1 }));
  }, [desc]);

  const useBatches = desc.length > AUTO_BATCH_THRESHOLD;
  const [selection, setSelection] = useState("latest");

  // "Latest" = what was uploaded last (newest upload first, e.g. 505 then 504).
  // The numbered batches are plain reading order: 1, 2, 3 … 10.
  const byUploadDesc = useMemo(() => {
    const timeOf = (ep) => (ep?.addedAt ? new Date(ep.addedAt).getTime() : NaN);
    return [...episodes]
      .filter((ep) => Number(ep?.number) > 0)
      .sort((a, b) => {
        const ta = timeOf(a);
        const tb = timeOf(b);
        if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
        return Number(b.number) - Number(a.number);
      });
  }, [episodes]);

  const visible = useMemo(() => {
    if (!useBatches || selection === "latest") {
      return byUploadDesc.slice(0, LATEST_COUNT);
    }
    const start = Number(selection);
    return desc
      .filter((ep) => {
        const n = Number(ep.number);
        return n >= start && n < start + CHUNK_SIZE;
      })
      .sort((a, b) => Number(a.number) - Number(b.number));
  }, [desc, byUploadDesc, selection, useBatches]);

  const maxNumber = desc.length ? Number(desc[0].number) || 0 : 0;


  if (!desc.length) {
    return (
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-8 text-center text-xs text-zinc-400">
        No episodes have been uploaded for this series yet. Check back soon or join our Telegram
        channel.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {useBatches ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelection("latest")}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
              selection === "latest"
                ? "bg-orange-600 text-white shadow"
                : "border border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-orange-500 hover:text-white"
            }`}
          >
            ⚡ Latest ({Math.min(LATEST_COUNT, desc.length)})
          </button>
          {batches.map(({ start, end }) => {
            const shownEnd = Math.min(end, maxNumber);
            return (
              <button
                key={start}
                type="button"
                onClick={() => setSelection(String(start))}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                  selection === String(start)
                    ? "bg-orange-600 text-white shadow"
                    : "border border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-orange-500 hover:text-white"
                }`}
              >
                {start}-{shownEnd}
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
        {visible.map((ep, idx) => (
          <Link
            key={`${ep.season || 1}-${ep.number}`}
            href={`/watch/${slug}/${ep.number}`}
            className="group flex flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900/90 p-3.5 transition hover:border-orange-500 hover:bg-zinc-800/80 shadow-md"
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="rounded bg-orange-600/20 px-2 py-0.5 text-xs font-black text-orange-400 group-hover:bg-orange-600 group-hover:text-white transition">
                  EP {ep.number}
                </span>
                {selection === "latest" && idx === 0 ? (
                  <span className="rounded bg-emerald-600/20 border border-emerald-500/40 px-1.5 py-0.5 text-[9px] font-black uppercase text-emerald-400">
                    NEW
                  </span>
                ) : (
                  <span className="text-[10px] text-zinc-500 font-bold">
                    {ep.quality || "1080p"}
                  </span>
                )}
              </div>
              <h3
                className="mt-2 line-clamp-1 text-xs font-bold text-white group-hover:text-orange-400 transition"
                title={ep.title}
              >
                {ep.title || `Episode ${ep.number}`}
              </h3>
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-zinc-800/80 pt-2 text-[10px] text-zinc-400">
              <LiveReleaseBadge
                ep={{ releasedAt: ep.releasedAt, addedAt: ep.addedAt }}
                seriesDate={seriesDate}
                fallback="Available"
              />
              <span className="font-bold text-orange-400">▶ Stream</span>
            </div>
          </Link>
        ))}
      </div>

      {useBatches ? (
        <p className="text-[11px] text-zinc-500">
          {selection === "latest"
            ? `Showing the ${visible.length} most recently uploaded episode(s) — newest first. Pick a batch above to browse older ones.`
            : `Showing episode(s) ${visible[0]?.number}-${visible[visible.length - 1]?.number}.`}
        </p>
      ) : null}
    </div>
  );
}
