"use client";

import { useState, useEffect } from "react";
import { unsealPayloadOnClient } from "@/lib/payload-unseal";

/**
 * Prominent Download Section matching the reference screenshot design.
 * Only renders when real `downloadServers` exist — never invents fake 4K links!
 */
export default function DownloadPanel({
  title,
  season = 1,
  episodeNumber,
  subtitle = "English",
  downloadServers: rawDownloadProp = [],
  sealedDownloadServers = "",
  contentType = "series",
  siteName = "Anime Donghuo",
  telegramChannelUrl = "",
  apkDownloadUrl = "/download",
}) {
  const [selectedQuality, setSelectedQuality] = useState("all");

  // Decode ONLY after mount: the server-rendered HTML (what "View Page Source" and
  // 1DM read) therefore contains zero download URLs, and hydration never mismatches.
  const [downloadServers, setDownloadServers] = useState(() =>
    Array.isArray(rawDownloadProp) ? rawDownloadProp : []
  );

  useEffect(() => {
    if (!sealedDownloadServers) return;
    const decoded = unsealPayloadOnClient(sealedDownloadServers, []);
    if (Array.isArray(decoded) && decoded.length > 0) setDownloadServers(decoded);
  }, [sealedDownloadServers]);

  // Only real remote links render a button: an empty or relative URL can never turn
  // into a fake download link.
  const validServers = (Array.isArray(downloadServers) ? downloadServers : []).filter(
    (s) => s && /^https?:\/\/|^tg:\/\//i.test(String(s.url || "").trim())
  );

  // If the admin removed all download servers, do NOT render a fake download panel!
  if (validServers.length === 0) {
    return null;
  }

  const cleanSeason = season ? `Season ${season} ` : "";
  const headerTitle =
    contentType === "movie"
      ? `Download ${title} [Movie] ${subtitle} Subtitles`
      : `Download ${title} ${cleanSeason}Episode ${episodeNumber} ${subtitle} Subtitles`;

  // Only show quality filter pills for qualities that actually exist on this episode/movie
  const availableQualities = Array.from(
    new Set(validServers.map((s) => s.quality).filter(Boolean))
  );
  const filterOptions = ["all", ...availableQualities];

  const visibleServers =
    selectedQuality === "all"
      ? validServers
      : validServers.filter((s) => s.quality === selectedQuality);

  return (
    <div
      id="download"
      className="scroll-mt-24 overflow-hidden rounded-2xl border border-orange-950/70 bg-gradient-to-br from-zinc-950 via-zinc-900 to-zinc-950 p-5 shadow-2xl"
    >
      {/* Download Header Box */}
      <div className="flex flex-col gap-3 border-b border-zinc-800 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-orange-600 text-xs font-black text-white shadow">
              ⬇
            </span>
            <span className="text-xs font-black uppercase tracking-wider text-orange-400">
              High-Speed Download Center
            </span>
          </div>
          <h2 className="text-base font-extrabold text-white sm:text-lg">
            {headerTitle}
          </h2>
          <p className="text-xs text-zinc-400">
            Select your preferred server or file quality below.
          </p>
        </div>

        {/* Quality Filter Pills (only shown when multiple qualities exist) */}
        {availableQualities.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {filterOptions.map((q) => (
              <button
                key={q}
                onClick={() => setSelectedQuality(q)}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                  selectedQuality === q
                    ? "bg-orange-600 text-white shadow-sm"
                    : "bg-zinc-800/80 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                }`}
              >
                {q === "all" ? "All Qualities" : q}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Download Links / Sources List */}
      <div className="mt-5 space-y-3">
        {visibleServers.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {visibleServers.map((server, idx) => {
              const isTg = server.type === "telegram" || String(server.url || "").includes("t.me");
              const is4K = server.quality === "4K" || server.quality === "2K";
              return (
                <a
                  key={idx}
                  href={server.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`group relative flex flex-col justify-between overflow-hidden rounded-xl border p-4 transition duration-200 hover:-translate-y-0.5 shadow-lg ${
                    isTg
                      ? "border-blue-900/60 bg-gradient-to-br from-zinc-900 via-zinc-900 to-blue-950/40 hover:border-blue-500"
                      : is4K
                      ? "border-orange-900/60 bg-gradient-to-br from-zinc-900 via-zinc-900 to-orange-950/40 hover:border-orange-500"
                      : "border-zinc-800 bg-zinc-900/90 hover:border-zinc-600"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {isTg ? (
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600 font-bold text-white shadow-md shadow-blue-600/30">
                          ✈
                        </span>
                      ) : (
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-orange-600 font-bold text-white shadow-md shadow-orange-600/30">
                          ⚡
                        </span>
                      )}
                      <div>
                        <span className="font-bold text-sm text-white group-hover:text-orange-400 transition">
                          {server.name}
                        </span>
                        <p className="text-[11px] text-zinc-400">
                          {isTg ? "Telegram Bot / Channel Source" : "Direct Fast Download Server"}
                        </p>
                      </div>
                    </div>

                    {/* Quality badge */}
                    <span
                      className={`rounded-md px-2 py-0.5 text-xs font-black shadow-sm ${
                        is4K
                          ? "bg-gradient-to-r from-orange-500 to-red-600 text-white"
                          : server.quality === "1080p"
                          ? "bg-amber-500 text-zinc-950"
                          : "bg-zinc-800 text-zinc-300"
                      }`}
                    >
                      {server.quality || "HD"}
                    </span>
                  </div>

                  {/* Meta details footer */}
                  <div className="mt-4 flex items-center justify-between border-t border-zinc-800/80 pt-2.5 text-[11px]">
                    <div className="flex items-center gap-2 text-zinc-400">
                      {episodeNumber && (
                        <span className="font-semibold text-zinc-300">
                          [E{episodeNumber}]
                        </span>
                      )}
                      <span>[{server.format || "MKV"}]</span>
                      {server.size && <span>• {server.size}</span>}
                    </div>

                    <span className="flex items-center gap-1 font-bold text-orange-400 group-hover:underline">
                      Download <span>→</span>
                    </span>
                  </div>
                </a>
              );
            })}
          </div>
        ) : (
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 text-center text-sm text-zinc-400">
            No download links match the selected quality filter.
            {telegramChannelUrl && (
              <div className="mt-3">
                <a
                  href={telegramChannelUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-500"
                >
                  ✈ Open Telegram Channel
                </a>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Safety Notice */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-zinc-900/40 px-4 py-2.5 text-[11px] text-zinc-400 border border-zinc-800/50">
        <span className="flex items-center gap-1.5">
          <span className="text-emerald-400 font-bold">✓ Verified Links:</span>
          All files are scanned, virus-free, and ad-free.
        </span>
        {apkDownloadUrl && (
          <a
            href={apkDownloadUrl}
            className="font-bold text-orange-400 hover:text-orange-300 transition"
          >
            📱 Stream faster using {siteName} Android App →
          </a>
        )}
      </div>
    </div>
  );
}
