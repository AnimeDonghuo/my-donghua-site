"use client";

import { useMemo, useState } from "react";
import Link from "next/link";

/**
 * Episode number selector with 10-episode batches.
 *
 * The watch page used to render one chip per episode — 500 chips on a long
 * running show. Now it renders the newest dozen plus 10-episode batches
 * ("1-10", "11-20", …), so only ~12 chips exist in the DOM at any time.
 */
const LATEST_COUNT = 12;
const CHUNK_SIZE = 10;
const AUTO_BATCH_THRESHOLD = 15;

/**
 * A grouped entry ("Episode 1-10") belongs to the chunk of its FIRST episode,
 * and is shown with its real range — never as one episode number.
 */
const blockStartOf = (ep) => {
  const m = String(ep?.title || "").match(/^episodes?\s+(\d{1,4})\s*[-–~]\s*(\d{1,4})$/i);
  return m ? Number(m[1]) : null;
};

const chunkKeyOf = (ep) => blockStartOf(ep) ?? Math.floor((Math.max(1, Number(ep?.number)) - 1) / CHUNK_SIZE) * CHUNK_SIZE + 1;

export default function EpisodeSelectorChips({ slug, episodes = [], current = null }) {
  const asc = useMemo(
    () =>
      [...episodes]
        .filter((ep) => Number(ep?.number) > 0)
        .sort((a, b) => Number(a.number) - Number(b.number)),
    [episodes]
  );

  const batches = useMemo(() => {
    if (!asc.length) return [];
    const starts = new Set(asc.map((ep) => chunkKeyOf(ep)));
    return [...starts].sort((a, b) => a - b);
  }, [asc]);

  const maxNumber = asc.length ? Number(asc[asc.length - 1].number) || 0 : 0;
  const useBatches = asc.length > AUTO_BATCH_THRESHOLD;
  const [selection, setSelection] = useState("latest");

  const visible = useMemo(() => {
    // Reading order: lowest episode number first.
    if (!useBatches || selection === "latest") return asc.slice(-LATEST_COUNT);
    const start = Number(selection);
    return asc.filter((ep) => chunkKeyOf(ep) === start);
  }, [asc, selection, useBatches]);

  const currentInView = visible.some((item) => Number(item.number) === Number(current));
  const currentEpisode = asc.find((item) => Number(item.number) === Number(current));

  return (
    <div className="space-y-3">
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
            ⚡ Latest ({Math.min(LATEST_COUNT, asc.length)})
          </button>
          {batches.map((start) => (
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
              {start}-{Math.min(start + CHUNK_SIZE - 1, maxNumber)}
            </button>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {currentEpisode && !currentInView ? (
          <Link
            href={`/watch/${slug}/${currentEpisode.number}`}
            className="rounded-xl bg-gradient-to-r from-orange-600 to-red-600 px-3.5 py-2 text-xs font-black text-white shadow-lg shadow-orange-600/30"
          >
            {blockStartOf(currentEpisode)
              ? String(currentEpisode.title).replace(/^episodes?\s+/i, "")
              : currentEpisode.number}
          </Link>
        ) : null}
        {visible.map((item) => {
          const isCurrent = Number(item.number) === Number(current);
          return (
            <Link
              key={`${item.season || 1}-${item.number}`}
              href={`/watch/${slug}/${item.number}`}
              className={`rounded-xl px-3.5 py-2 text-xs font-black transition ${
                isCurrent
                  ? "bg-gradient-to-r from-orange-600 to-red-600 text-white shadow-lg shadow-orange-600/30"
                  : "border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-orange-500 hover:text-white"
              }`}
            >
              {blockStartOf(item)
                ? String(item.title).replace(/^episodes?\s+/i, "")
                : item.number}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
