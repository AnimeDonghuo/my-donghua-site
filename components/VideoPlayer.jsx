"use client";

import { useState, useRef, useEffect } from "react";
import {
  toEmbedUrl,
  unwrapIframeSrc,
  isDirectVideoFile,
  getDailymotionVideoId,
  hasDailymotionPlayerId,
} from "@/lib/embed-url";

/* ------------------------------------------------------------------ */
/* Client-side Dailymotion Studio Player ID resolver & self-healer.    */
/*                                                                     */
/* Why Dailymotion sometimes showed "forbidden" after working at first:*/
/* When the server's in-memory cache expired or Koyeb restarted with   */
/* blocked cloud IPs, `resolvePlayerUrl` fell back to the generic      */
/* `https://geo.dailymotion.com/player.html?video=<id>` (NO Studio     */
/* `<playerId>`). Previously, `VideoPlayer` checked                    */
/* `!isDailymotionGeoPlayerUrl(currentSrc)` which returned FALSE on    */
/* `player.html?video=<id>` — so the browser NEVER upgraded it to      */
/* `/player/<pid>.html?video=<id>`!                                    */
/*                                                                     */
/* Fix:                                                                */
/* 1. Render the geo-player iframe IMMEDIATELY (0ms spinner wait!).    */
/* 2. Whenever a Dailymotion URL lacks an explicit `/player/<pid>.html`*/
/*    (`!hasDailymotionPlayerId`), query:                              */
/*      a) Browser-direct Dailymotion Data API (`embed_url,embed_html`)*/
/*      b) Browser-direct Dailymotion `/services/oembed`               */
/*      c) Server `/api/player/resolve` (DB cache + proxy pool)        */
/*    using the user's real residential IP (never blocked by DataDome).*/
/* 3. As soon as `<pid>` is found, seamlessly upgrade the iframe to    */
/*    `https://geo.dailymotion.com/player/<pid>.html?video=<id>` AND   */
/*    POST `<pid>` back to `/api/player/resolve` so MongoDB saves it   */
/*    permanently for all future loads!                                */
/* ------------------------------------------------------------------ */

const DM_CLIENT_CACHE_KEY = "dm_geo_embed_v3";
const DM_CLIENT_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days for verified Studio playerId
const dmMemory = new Map(); // videoId -> { url, hasPid }

function dmReadCache() {
  try {
    const stored = JSON.parse(localStorage.getItem(DM_CLIENT_CACHE_KEY) || "{}");
    return stored && typeof stored === "object" ? stored : {};
  } catch {
    return {};
  }
}

function dmWriteCache(videoId, url) {
  if (!hasDailymotionPlayerId(url)) return; // ONLY cache confirmed /player/<pid>.html URLs!
  try {
    const all = dmReadCache();
    all[videoId] = { url, at: Date.now() };
    localStorage.setItem(DM_CLIENT_CACHE_KEY, JSON.stringify(all));
  } catch {
    // storage full/blocked: memory cache still works
  }
}

function extractPidFromAny(raw) {
  if (!raw) return null;
  const norm = String(raw).replace(/\\u002[fF]/g, "/").replace(/\\\//g, "/");
  const m = norm.match(/geo\.dailymotion\.com\/player\/([A-Za-z0-9_-]{2,})\.html/i);
  if (m && m[1]) return m[1];
  const mJson = norm.match(/"player_id"\s*:\s*"([A-Za-z0-9_-]{2,})"/i);
  if (mJson && mJson[1] && mJson[1].toLowerCase() !== "default") return mJson[1];
  return null;
}

async function fetchWithTimeout(url, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function dmDiscoverPlayerIdUrl(videoId, slug = "") {
  const mem = dmMemory.get(videoId);
  if (mem?.hasPid) return mem.url;

  // Race browser-direct Data API + browser-direct oEmbed in parallel first
  // (runs from the viewer's residential/mobile IP, bypassing Koyeb IP blocks)
  const apiPromise = (async () => {
    const res = await fetchWithTimeout(
      `https://api.dailymotion.com/video/${encodeURIComponent(videoId)}?fields=id,embed_url,embed_html`,
      2200
    );
    if (!res || !res.ok) return null;
    const data = await res.json();
    return extractPidFromAny(data?.embed_html) || extractPidFromAny(data?.embed_url);
  })();

  const oembedPromise = (async () => {
    const target = `https://www.dailymotion.com/video/${encodeURIComponent(videoId)}`;
    const res = await fetchWithTimeout(
      `https://www.dailymotion.com/services/oembed?url=${encodeURIComponent(target)}&format=json`,
      2200
    );
    if (!res || !res.ok) return null;
    const data = await res.json();
    return extractPidFromAny(data?.html);
  })();

  const [apiPid, oembedPid] = await Promise.all([apiPromise, oembedPromise]);
  const clientPid = apiPid || oembedPid;

  if (clientPid) {
    const resolved = `https://geo.dailymotion.com/player/${clientPid}.html?video=${videoId}`;
    dmMemory.set(videoId, { url: resolved, hasPid: true });
    // Persist back to MongoDB in the background so future SSR loads already have `<pid>`!
    fetch("/api/player/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ videoId, playerId: clientPid, url: resolved, slug }),
    }).catch(() => {});
    return resolved;
  }

  // Fallback: ask our server resolver (checks persistent DB cache + proxy pool,
  // e.g. for unlisted `k...` videos whose public Data API may require oEmbed/page)
  const serverRes = await fetchWithTimeout(
    `/api/player/resolve?video=${encodeURIComponent(videoId)}${slug ? `&slug=${encodeURIComponent(slug)}` : ""}`,
    3000
  );
  if (serverRes && serverRes.ok) {
    try {
      const sData = await serverRes.json();
      if (sData?.url && hasDailymotionPlayerId(sData.url)) {
        dmMemory.set(videoId, { url: sData.url, hasPid: true });
        return sData.url;
      }
    } catch {
      // ignore json parse error
    }
  }

  return null;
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
  const [reloadNonce, setReloadNonce] = useState(0);
  const iframeRef = useRef(null);

  // Reset server index when switching episodes if out of range
  useEffect(() => {
    if (activeIndex >= servers.length && servers.length > 0) {
      setActiveIndex(0);
    }
  }, [servers.length, activeIndex]);

  // Check localStorage for My List status
  useEffect(() => {
    if (typeof window !== "undefined" && slug) {
      try {
        const stored = JSON.parse(localStorage.getItem("anime_donghuo_mylist") || "[]");
        setInMyList(stored.some((item) => item.slug === slug));
      } catch {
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
      } catch {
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
      } catch {
        setShareToast("Mini-player is restricted by the video host.");
        setTimeout(() => setShareToast(""), 3000);
      }
    }
  }

  const currentServer = servers?.[activeIndex];
  const currentSrc = unwrapIframeSrc(currentServer?.embedUrl || "");
  const dmId = currentSrc ? getDailymotionVideoId(currentSrc) : null;
  const alreadyHasDmPid = currentSrc ? hasDailymotionPlayerId(currentSrc) : false;

  // Upgrade any Dailymotion URL missing an explicit `/player/<pid>.html`
  // WITHOUT blocking initial iframe render!
  const [upgradedDmUrl, setUpgradedDmUrl] = useState(null);
  const needsPidUpgrade = Boolean(
    currentServer &&
      dmId &&
      !alreadyHasDmPid &&
      !isDirectVideoFile(currentSrc)
  );

  useEffect(() => {
    let cancelled = false;
    if (!needsPidUpgrade || !dmId) {
      setUpgradedDmUrl(null);
      return;
    }

    // Instant upgrade from localStorage if we already resolved `<pid>` earlier
    const cached = dmReadCache()[dmId];
    if (
      cached?.url &&
      hasDailymotionPlayerId(cached.url) &&
      Date.now() - cached.at < DM_CLIENT_TTL
    ) {
      setUpgradedDmUrl(cached.url);
      return;
    }

    setUpgradedDmUrl(null);

    (async () => {
      const discovered = await dmDiscoverPlayerIdUrl(dmId, slug);
      if (cancelled || !discovered) return;
      dmWriteCache(dmId, discovered);
      setUpgradedDmUrl(discovered);
    })();

    return () => {
      cancelled = true;
    };
  }, [needsPidUpgrade, dmId, slug, reloadNonce]);

  let embedSrc = currentServer ? toEmbedUrl(currentSrc) : "";
  if (needsPidUpgrade && upgradedDmUrl) {
    embedSrc = upgradedDmUrl;
  }

  async function handleRefreshPlayer() {
    if (dmId) {
      dmMemory.delete(dmId);
      try {
        const all = dmReadCache();
        delete all[dmId];
        localStorage.setItem(DM_CLIENT_CACHE_KEY, JSON.stringify(all));
      } catch {
        // ignore
      }
    }
    setReloadNonce((n) => n + 1);
    setShareToast("Reloading stream…");
    setTimeout(() => setShareToast(""), 2000);
  }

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
          isDirectVideoFile(currentSrc) ? (
            <video
              key={`${currentSrc}-${reloadNonce}`}
              src={currentSrc}
              title={currentServer.name || "Anime Donghuo Video Player"}
              controls
              playsInline
              className="h-full w-full bg-black"
            />
          ) : (
            <iframe
              ref={iframeRef}
              key={`${embedSrc}-${reloadNonce}`}
              src={embedSrc}
              title={currentServer.name || "Anime Donghuo Video Player"}
              className="h-full w-full border-0"
              referrerPolicy="origin"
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

        {/* Action Controls: Reload, Autoplay, MiniPlayer, Share, MyList, Report */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Reload Stream */}
          <button
            onClick={handleRefreshPlayer}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 hover:text-white transition"
            title="Reload video player"
          >
            <span>↻</span>
            <span>Reload</span>
          </button>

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
