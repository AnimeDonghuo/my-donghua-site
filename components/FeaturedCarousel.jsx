"use client";

import Link from "next/link";
import { useState, useEffect, useRef } from "react";

const AUTO_ADVANCE_MS = 4500;

export default function FeaturedCarousel({ items = [] }) {
  const slides = Array.isArray(items) ? items.filter(Boolean) : [];
  const count = slides.length;

  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const touchStartX = useRef(null);
  const touchDeltaX = useRef(0);

  // Keep index in bounds if slide count changes
  useEffect(() => {
    if (index >= count && count > 0) {
      setIndex(0);
    }
  }, [count, index]);

  // Auto-scroll timer
  useEffect(() => {
    if (count <= 1 || paused) return;
    const timer = setInterval(() => {
      setIndex((prev) => (prev + 1) % count);
    }, AUTO_ADVANCE_MS);
    return () => clearInterval(timer);
  }, [count, paused, index]);

  if (count === 0) return null;

  function goPrev() {
    setIndex((prev) => (prev - 1 + count) % count);
  }

  function goNext() {
    setIndex((prev) => (prev + 1) % count);
  }

  function handleTouchStart(e) {
    setPaused(true);
    touchStartX.current = e.touches?.[0]?.clientX ?? null;
    touchDeltaX.current = 0;
  }

  function handleTouchMove(e) {
    if (touchStartX.current === null) return;
    const currentX = e.touches?.[0]?.clientX ?? touchStartX.current;
    touchDeltaX.current = currentX - touchStartX.current;
  }

  function handleTouchEnd() {
    if (touchStartX.current !== null && count > 1) {
      if (touchDeltaX.current <= -45) {
        goNext();
      } else if (touchDeltaX.current >= 45) {
        goPrev();
      }
    }
    touchStartX.current = null;
    touchDeltaX.current = 0;
    setPaused(false);
  }

  // Exact percentage math guarantees every slide is strictly 1/count of the
  // track (= 100% of the viewport container), so long titles can never blow out
  // a slide or push later slides off alignment on mobile.
  const trackWidthPct = count * 100;
  const slideWidthPct = 100 / count;
  const translatePct = index * slideWidthPct;

  return (
    <section
      data-keep-dark="true"
      className="keep-dark relative w-full max-w-full overflow-hidden rounded-3xl border border-zinc-800 bg-zinc-950 shadow-2xl select-none"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Horizontal Sliding Track */}
      <div
        className="flex transition-transform duration-700 ease-out will-change-transform"
        style={{
          width: `${trackWidthPct}%`,
          transform: `translate3d(-${translatePct}%, 0, 0)`,
        }}
      >
        {slides.map((item, slideIndex) => {
          const isMovie = item.contentType === "movie" || item.type === "Movie";
          const hasLatestEpNum =
            !isMovie &&
            item.latestEpisodeNumber !== undefined &&
            item.latestEpisodeNumber !== null;
          const episodes = Array.isArray(item.episodes) ? item.episodes : [];
          const latestEpNum = hasLatestEpNum
            ? item.latestEpisodeNumber
            : !isMovie && episodes.length > 0
            ? episodes[episodes.length - 1]?.number
            : null;

          const primaryHref = isMovie
            ? `/watch/${item.slug}/1`
            : latestEpNum !== null && latestEpNum !== undefined
            ? `/watch/${item.slug}/${latestEpNum}`
            : `/series/${item.slug}`;

          const primaryLabel = isMovie
            ? "Watch Movie"
            : latestEpNum !== null && latestEpNum !== undefined
            ? `Watch Ep ${latestEpNum}`
            : "Watch Now";

          const detailsLabel = isMovie
            ? "Movie Details & Downloads"
            : "Series Details & Downloads";

          return (
            <div
              key={item.slug}
              style={{
                width: `${slideWidthPct}%`,
                minWidth: `${slideWidthPct}%`,
                maxWidth: `${slideWidthPct}%`,
                flex: `0 0 ${slideWidthPct}%`,
              }}
              className="relative min-w-0 overflow-hidden min-h-[380px] sm:min-h-[420px] md:min-h-[450px] flex flex-col justify-end"
            >
              {/* Background Poster / Banner — vivid, crisp artwork with bottom text readability */}
              <img
                src={item.banner || item.cover || "https://placehold.co/1200x600/111111/ea580c?text=Anime+Donghuo"}
                alt={item.title}
                loading={slideIndex === 0 ? "eager" : "lazy"}
                fetchPriority={slideIndex === 0 ? "high" : "auto"}
                decoding="async"
                className="absolute inset-0 h-full w-full object-cover object-center opacity-90 brightness-100 contrast-105 saturate-110 pointer-events-none"
              />

              {/* Subtle Bottom & Left Readability Vignette (keeps top/center artwork bright & vibrant!) */}
              <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/45 to-transparent pointer-events-none" />
              <div className="absolute inset-0 bg-gradient-to-r from-zinc-950/80 via-zinc-950/25 to-transparent pointer-events-none" />

              {/* Foreground Content — strict w-full min-w-0 max-w-3xl overflow-hidden */}
              <div className="relative z-10 w-full min-w-0 max-w-3xl overflow-hidden flex flex-col justify-end p-5 pb-12 sm:p-10 sm:pb-14">
                <div className="shrink-0 flex flex-wrap items-center gap-2 mb-2.5 pr-12 sm:pr-0">
                  <span className="rounded-md bg-gradient-to-r from-orange-600 to-red-600 px-2.5 py-0.5 text-[11px] font-black uppercase tracking-wider text-white shadow-md shadow-orange-600/30">
                    🔥 Featured Donghua
                  </span>
                  <span className="rounded-md bg-zinc-900/90 border border-zinc-700 px-2 py-0.5 text-xs font-bold text-amber-400">
                    ★ {item.rating || "9.5"}
                  </span>
                  <span className="rounded-md bg-zinc-900/90 border border-zinc-700 px-2 py-0.5 text-xs text-zinc-300">
                    {item.status || (isMovie ? "Completed" : "Ongoing")}
                  </span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-xs font-bold border ${
                      isMovie
                        ? "bg-red-950/90 border-red-700/70 text-red-300"
                        : "bg-zinc-900/90 border-zinc-700 text-zinc-300"
                    }`}
                  >
                    {isMovie ? "Movie" : item.type || "3D Donghua"}
                  </span>
                </div>

                <h2 className="shrink-0 w-full max-w-full break-words text-xl font-black leading-snug tracking-tight text-white sm:text-4xl md:text-5xl line-clamp-2">
                  {item.title}
                </h2>

                {item.altTitle && (
                  <p className="shrink-0 mt-1 w-full max-w-full text-xs font-semibold text-orange-400 truncate">
                    {item.altTitle}
                  </p>
                )}

                {item.synopsis && (
                  <p className="shrink-0 mt-2 w-full max-w-full break-words line-clamp-2 text-xs sm:text-sm text-zinc-300 leading-relaxed">
                    {item.synopsis}
                  </p>
                )}

                {/* Action Buttons */}
                <div className="shrink-0 mt-4 sm:mt-5 flex flex-wrap items-center gap-2.5 sm:gap-3">
                  <Link
                    href={primaryHref}
                    className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-orange-600 to-red-600 px-5 py-2.5 sm:px-6 sm:py-3 text-xs sm:text-sm font-extrabold text-white shadow-xl shadow-orange-600/30 transition hover:from-orange-500 hover:to-red-500 hover:scale-105"
                  >
                    <span>▶</span>
                    <span>{primaryLabel}</span>
                  </Link>

                  <Link
                    href={`/series/${item.slug}`}
                    className="rounded-xl border border-zinc-700 bg-zinc-900/90 backdrop-blur-sm px-4 py-2.5 sm:px-5 sm:py-3 text-xs sm:text-sm font-bold text-white transition hover:bg-zinc-800"
                  >
                    {detailsLabel}
                  </Link>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Slide Counter Pill (Top-Right) */}
      {count > 1 && (
        <div className="absolute top-4 right-4 z-20 rounded-full border border-zinc-700/80 bg-zinc-950/80 px-2.5 py-1 text-[11px] font-bold text-zinc-300 backdrop-blur-md">
          {index + 1} / {count}
        </div>
      )}

      {/* Prev / Next Controls (Desktop & Tablet) */}
      {count > 1 && (
        <>
          <button
            type="button"
            onClick={goPrev}
            aria-label="Previous featured"
            className="hidden sm:flex absolute left-3 top-1/2 -translate-y-1/2 z-20 h-10 w-10 items-center justify-center rounded-full border border-zinc-700/80 bg-zinc-950/75 text-lg font-bold text-white backdrop-blur-md transition hover:border-orange-500 hover:bg-orange-600"
          >
            ‹
          </button>
          <button
            type="button"
            onClick={goNext}
            aria-label="Next featured"
            className="hidden sm:flex absolute right-3 top-1/2 -translate-y-1/2 z-20 h-10 w-10 items-center justify-center rounded-full border border-zinc-700/80 bg-zinc-950/75 text-lg font-bold text-white backdrop-blur-md transition hover:border-orange-500 hover:bg-orange-600"
          >
            ›
          </button>
        </>
      )}

      {/* Bottom Indicator Dots */}
      {count > 1 && (
        <div className="absolute bottom-4 left-5 right-5 sm:left-10 sm:right-10 z-20 flex items-center justify-center sm:justify-start gap-2">
          {slides.map((s, idx) => {
            const active = idx === index;
            return (
              <button
                key={s.slug}
                type="button"
                onClick={() => setIndex(idx)}
                aria-label={`Show featured slide ${idx + 1}: ${s.title}`}
                className={`h-2 rounded-full transition-all duration-300 ${
                  active
                    ? "w-7 bg-gradient-to-r from-orange-500 to-red-500 shadow shadow-orange-500/50"
                    : "w-2 bg-zinc-600/80 hover:bg-zinc-400"
                }`}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}
