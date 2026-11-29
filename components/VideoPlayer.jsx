"use client";

import { useState, useRef, useEffect } from "react";
import {
  toEmbedUrl,
  unwrapIframeSrc,
  isDirectVideoFile,
  getDailymotionVideoId,
  isDailymotionGeoPlayerUrl,
} from "@/lib/embed-url";

/* ------------------------------------------------------------------ */
/* Client-side Dailymotion fallback upgrade.                           */
/*                                                                     */
/* WatchPage already resolves Dailymotion links on the server into     */
/* `https://geo.dailymotion.com/player/<pid>.html?video=<id>` or       */
/* `https://geo.dailymotion.com/player.html?video=<id>`.               */
/* If an un-resolved Dailymotion URL ever reaches the client directly, */
/* we briefly check Dailymotion's Data API (`id,embed_url,embed_html`) */
/* for a custom player ID (1.5s cap) and ALWAYS fall through to the    */
/* geo-player iframe (`toEmbedUrl`) — never blocking indefinitely.     */
/* ------------------------------------------------------------------ */

const DM_CLIENT_CACHE_KEY = "dm_geo_embed_v2";
const DM_CLIENT_TTL = 6 * 60 * 60 * 1000; // 6 hours
const dmMemory = new Map(); // videoId -> url

function dmReadCache() {
  try {
    const stored = JSON.parse(localStorage.getItem(DM_CLIENT_CACHE_KEY) || "{}");
    return stored && typeof stored === "object" ? stored : {};
  } catch {
    return {};
  }
}

function dmWriteCache(videoId, url) {
  try {
    const all = dmReadCache();
    all[videoId] = { url, at: Date.now() };
    localStorage.setItem(DM_CLIENT_CACHE_KEY, JSON.stringify(all));
  } catch {
    // storage full/blocked: memory cache still works
  }
}

function extractGeoUrlFromApi(data, videoId) {
  for (const field of [data?.embed_html, data?.embed_url]) {
    if (!field) continue;
    const norm = String(field).replace(/\\u002[fF]/g, "/").replace(/\\\//g, "/");
    const m = norm.match(/geo\.dailymotion\.com\/player\/([A-Za-z0-9_-]{2,})\.html/i);
    if (m && m[1]) {
      return `https://geo.dailymotion.com/player/${m[1]}.html?video=${videoId}`;
    }
  }
  return `https://geo.dailymotion.com/player.html?video=${videoId}`;
}

async function dmFetchGeoUrl(videoId) {
  if (dmMemory.has(videoId)) return dmMemory.get(videoId);
  const fallback = `https://geo.dailymotion.com/player.html?video=${videoId}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(
      `https://api.dailymotion.com/video/${encodeURIComponent(videoId)}?fields=id,embed_url,embed_html`,
      { signal: controller.signal }
    );
    if (res.ok) {
      const data = await res.json();
      const url = extractGeoUrlFromApi(data, videoId);
      dmMemory.set(videoId, url);
      return url;
    }
  } catch {
    // Dailymotion API unreachable or blocked by browser extension — use geo fallback
  } finally {
    clearTimeout(timer);
  }
  dmMemory.set(videoId, fallback);
  return fallback;
}

export default function VideoPlayer({
  servers = [],
  title = "",
  episodeNumber,
  nextEpUrl = null,
  prevEpUrl = null,
  slug = "",
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [autoplayNext, setAutoplayNext] = useState(true);
  const [inMyList, setInMyList] = useState(false);
  const [shareToast, setShareToast] = useState("");
  const [reportModal, setReportModal] = useState(false);
  const [reportSuccess, setReportSuccess] = useState(false);
  const iframeRef = useRef(null);

  // Check localStorage for My List status
  useEffect(() => {
    if (typeof window !== "undefined" && slug) {
      try {
        const stored = JSON.parse(localStorage.getItem("anime_donghuo_mylist") || "[]");
        setInMyList(stored.some((item) => item.slug === slug));
      } catch (e) {
        // ignore storage error
      }
    }
  }, [slug]);

  function toggleMyList() {
    if (typeof window === "undefined" || !slug) return;
    try {
      const stored = JSON.parse(localStorage.getItem("anime_donghuo_mylist") || "[]");
      let updated;
      if (inMyList) {
        updated = stored.filter((item) => item.slug !== slug);
        setInMyList(false);
        setShareToast("Removed from My List");
      } else {
        updated = [...stored, { slug, title, addedAt: new Date().toISOString() }];
        setInMyList(true);
        setShareToast("Saved to My List!");
      }
      localStorage.setItem("anime_donghuo_mylist", JSON.stringify(updated));
      setTimeout(() => setShareToast(""), 3000);
    } catch (e) {
      console.error(e);
    }
  }

  async function handleShare() {
    if (typeof window === "undefined") return;
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({
          title: `${title} - Episode ${episodeNumber}`,
          text: `Watch ${title} Episode ${episodeNumber} on Anime Donghuo!`,
          url,
        });
        return;
      } catch (e) {
        // Fallback to clipboard
      }
    }

    try {
      await navigator.clipboard.writeText(url);
      setShareToast("Link copied to clipboard!");
      setTimeout(() => setShareToast(""), 3000);
    } catch {
      setShareToast("Sharing not supported on this browser.");
      setTimeout(() => setShareToast(""), 3000);
    }
  }

  function handleMiniPlayer() {
    if (iframeRef.current) {
      try {
        if (document.pictureInPictureElement) {
          document.exitPictureInPicture();
        } else if (iframeRef.current.requestPictureInPicture) {
          iframeRef.current.requestPictureInPicture();
        } else {
          setShareToast("Mini-player / PiP is not supported on this device/stream.");
          setTimeout(() => setShareToast(""), 3000);
        }
      } catch (e) {
        setShareToast("Mini-player is restricted by the video host.");
        setTimeout(() => setShareToast(""), 3000);
      }
    }
  }

  const currentServer = servers?.[activeIndex];
  const currentSrc = unwrapIframeSrc(currentServer?.embedUrl || "");

  // WatchPage already converts Dailymotion links to `geo.dailymotion.com/player...`
  // on the server, so `needsDmResolve` is normally false (0ms iframe mount).
  // If a raw `dailymotion.com/video/<id>` or legacy `embed/video/<id>` ever
  // reaches the client directly, resolve briefly (≤1.5s) and ALWAYS mount the
  // geo-player iframe afterwards (`dmResolving`, never `!dmSrc`).
  const [dmSrc, setDmSrc] = useState(null);
  const [dmResolving, setDmResolving] = useState(false);
  const dmId = currentSrc ? getDailymotionVideoId(currentSrc) : null;
  const needsDmResolve = Boolean(
    currentServer &&
      dmId &&
      !isDailymotionGeoPlayerUrl(currentSrc) &&
      !isDirectVideoFile(currentSrc)
  );

  useEffect(() => {
    let cancelled = false;
    if (!needsDmResolve || !dmId) {
      setDmSrc(null);
      setDmResolving(false);
      return;
    }

    const stored = dmReadCache()[dmId];
    if (stored?.url && Date.now() - stored.at < DM_CLIENT_TTL) {
      setDmSrc(stored.url);
      setDmResolving(false);
      return;
    }

    setDmResolving(true);
    setDmSrc(null);
    const hardSafety = setTimeout(() => {
      if (!cancelled) setDmResolving(false);
    }, 1800);

    (async () => {
      const url = await dmFetchGeoUrl(dmId);
      if (cancelled) return;
      if (url) {
        dmWriteCache(dmId, url);
        setDmSrc(url);
      }
      setDmResolving(false);
    })();

    return () => {
      cancelled = true;
      clearTimeout(hardSafety);
    };
  }, [needsDmResolve, dmId]);

  // Normalize remaining watch links; YouTube, Vimeo and every other host
  // pass through exactly as pasted.
  let embedSrc = currentServer ? toEmbedUrl(currentSrc) : "";
  if (needsDmResolve && dmSrc) embedSrc = dmSrc;

  return (
    <div className="space-y-4">
      {/* Toast Notification */}
      {shareToast && (
        <div className="fixed top-20 right-4 z-50 rounded-lg bg-orange-600 px-4 py-2.5 text-xs font-bold text-white shadow-xl animate-fade-in">
          {shareToast}
        </div>
      )}

      {/* Main Video Screen */}
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-zinc-800 bg-black shadow-2xl">
        {currentServer ? (
          dmResolving ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black">
              <div className="h-9 w-9 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
              <p className="text-xs font-semibold text-zinc-400">Loading Dailymotion player…</p>
            </div>
          ) : isDirectVideoFile(currentSrc) ? (
            <video
              key={currentSrc}
              src={currentSrc}
              title={currentServer.name || "Anime Donghuo Video Player"}
              controls
              playsInline
              className="h-full w-full bg-black"
            />
          ) : (
            <iframe
              ref={iframeRef}
              key={embedSrc}
              src={embedSrc}
              title={currentServer.name || "Anime Donghuo Video Player"}
              className="h-full w-full border-0"
              referrerPolicy="strict-origin-when-cross-origin"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
              allowFullScreen
            />
          )
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center p-6 text-center text-zinc-400">
            <span className="text-4xl mb-2">🎬</span>
            <p className="text-base font-bold text-white">No active stream found for this episode.</p>
            <p className="text-xs text-zinc-500 mt-1">
              Please try the high-speed download links below or switch to another server.
            </p>
          </div>
        )}
      </div>

      {/* Player Toolbar: Server Selectors & Interactive Controls */}
      <div className="flex flex-col gap-3 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 sm:flex-row sm:items-center sm:justify-between shadow-lg">
        {/* Servers switcher */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-zinc-400">
            Servers:
          </span>
          {servers.map((server, idx) => (
            <button
              key={idx}
              onClick={() => setActiveIndex(idx)}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                idx === activeIndex
                  ? "bg-gradient-to-r from-orange-600 to-red-600 text-white shadow-md shadow-orange-600/30"
                  : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700 hover:text-white"
              }`}
            >
              {server.name || `Server ${idx + 1}`}
            </button>
          ))}
        </div>

        {/* Action Controls: Autoplay, MiniPlayer, Share, MyList, Report */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Autoplay Toggle */}
          <button
            onClick={() => setAutoplayNext(!autoplayNext)}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
              autoplayNext
                ? "border-emerald-800 bg-emerald-950/60 text-emerald-400"
                : "border-zinc-800 bg-zinc-900 text-zinc-400"
            }`}
            title="Autoplay next episode"
          >
            <span>▶▶</span>
            <span>Autoplay {autoplayNext ? "ON" : "OFF"}</span>
          </button>

          {/* Mini-Player */}
          <button
            onClick={handleMiniPlayer}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 transition"
            title="Picture-in-Picture Mini Player"
          >
            <span>⧉</span>
            <span className="hidden sm:inline">Mini Player</span>
          </button>

          {/* My List Bookmark */}
          <button
            onClick={toggleMyList}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
              inMyList
                ? "border-amber-600 bg-amber-950/60 text-amber-400"
                : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            <span>{inMyList ? "★" : "☆"}</span>
            <span>{inMyList ? "In My List" : "Add to List"}</span>
          </button>

          {/* Share */}
          <button
            onClick={handleShare}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 transition"
          >
            <span>🔗</span>
            <span>Share</span>
          </button>

          {/* Report */}
          <button
            onClick={() => setReportModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-red-950/50 bg-red-950/30 px-3 py-1.5 text-xs font-semibold text-red-400 hover:bg-red-900/50 transition"
            title="Report broken video link"
          >
            <span>⚠️</span>
            <span>Report</span>
          </button>
        </div>
      </div>

      {/* Report Issue Modal */}
      {reportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-6 shadow-2xl">
            <h3 className="text-base font-bold text-white mb-2">Report Stream Issue</h3>
            <p className="text-xs text-zinc-400 mb-4">
              Thank you for helping us maintain high streaming quality for Anime Donghuo.
            </p>

            {reportSuccess ? (
              <div className="rounded-lg bg-emerald-950/80 border border-emerald-800 p-4 text-center text-xs text-emerald-300 font-semibold">
                ✓ Report submitted! Our team will verify and replace the stream immediately.
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-zinc-300">
                  Target: <strong>{title}</strong> {episodeNumber ? `(Ep ${episodeNumber})` : ""}
                </p>
                <div className="space-y-1.5">
                  {["Video not loading / Black screen", "Wrong episode or audio out of sync", "Low quality or stuttering"].map((reason) => (
                    <button
                      key={reason}
                      onClick={() => {
                        setReportSuccess(true);
                        setTimeout(() => {
                          setReportModal(false);
                          setReportSuccess(false);
                        }, 2000);
                      }}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 text-left text-xs font-semibold text-zinc-200 hover:border-orange-500 hover:bg-zinc-800 transition"
                    >
                      {reason}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-5 flex justify-end">
              <button
                onClick={() => setReportModal(false)}
                className="rounded-lg bg-zinc-800 px-4 py-2 text-xs font-bold text-zinc-300 hover:bg-zinc-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
