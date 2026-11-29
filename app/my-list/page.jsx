"use client";

import { useState, useEffect } from "react";
import Link from "next/link";

export default function MyListPage() {
  const [list, setList] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("anime_donghuo_mylist") || "[]");
      setList(stored);
    } catch {
      setList([]);
    }
    setLoaded(true);
  }, []);

  function remove(slug) {
    const updated = list.filter((i) => i.slug !== slug);
    setList(updated);
    try {
      localStorage.setItem("anime_donghuo_mylist", JSON.stringify(updated));
    } catch (e) {
      console.error(e);
    }
  }

  function clearAll() {
    setList([]);
    setConfirmClear(false);
    try {
      localStorage.removeItem("anime_donghuo_mylist");
    } catch {
      // ignore
    }
  }

  if (!loaded) return null;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
        <div>
          <h1 className="text-2xl font-black uppercase tracking-tight text-white sm:text-3xl">
            ★ My Watchlist
          </h1>
          <p className="text-xs text-zinc-400">
            Bookmarked Donghua series and movies saved to your local browser storage.
          </p>
        </div>

        {list.length > 0 && (
          confirmClear ? (
            <div className="flex items-center gap-1.5">
              <button
                onClick={clearAll}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-500 transition"
              >
                Confirm Clear
              </button>
              <button
                onClick={() => setConfirmClear(false)}
                className="rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs font-bold text-zinc-300 hover:bg-zinc-700 transition"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              onClick={() => setConfirmClear(true)}
              className="rounded-lg border border-red-900/50 bg-red-950/30 px-3 py-1.5 text-xs font-bold text-red-400 hover:bg-red-900/50 transition"
            >
              Clear All
            </button>
          )
        )}
      </div>

      {list.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((item) => (
            <div
              key={item.slug}
              className="flex items-center justify-between rounded-2xl border border-zinc-800 bg-zinc-950 p-4 shadow-lg transition hover:border-orange-500/80"
            >
              <div className="min-w-0 pr-3">
                <Link
                  href={`/series/${item.slug}`}
                  className="font-bold text-sm text-white hover:text-orange-400 transition truncate block"
                >
                  {item.title || item.slug}
                </Link>
                <p className="text-[11px] text-zinc-500 mt-0.5">
                  Saved: {new Date(item.addedAt).toLocaleDateString()}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <Link
                  href={`/series/${item.slug}`}
                  className="rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-500 transition"
                >
                  Watch
                </Link>
                <button
                  onClick={() => remove(item.slug)}
                  className="rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-red-950 hover:text-red-400 transition"
                  title="Remove from watchlist"
                >
                  ✕
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-3xl border border-zinc-800 bg-zinc-950 p-12 text-center text-zinc-400 space-y-4">
          <span className="text-4xl block">⭐</span>
          <p className="text-base font-bold text-white">Your watchlist is empty.</p>
          <p className="text-xs max-w-sm mx-auto">
            Click &quot;Add to List&quot; on any player page to bookmark your favorite Donghua series for quick access.
          </p>
          <Link
            href="/"
            className="inline-block rounded-xl bg-orange-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-orange-500 transition"
          >
            Explore Donghua
          </Link>
        </div>
      )}
    </div>
  );
}
