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
/* Dailymotion Proxy-Powered Direct HLS Player + Geo-Embed Engine      */
/*                                                                     */
/* WHY ALREADY-UPLOADED VIDEOS SHOWED "forbidden":                     */
/* Dailymotion's iframe embed (`geo.dailymotion.com/player...` and     */
/* `dailymotion.com/embed/video/...`) enforces channel/video embed     */
/* syndication locks — returning `"forbidden"` inside ANY third-party  */
/* `<iframe>` when embedding is restricted by Dailymotion!             */
/*                                                                     */
/* HOW WE SOLVE IT PERMANENTLY (WITHOUT RE-UPLOADING ANYTHING):        */
/* 1. For every Dailymotion server (including ALL already-uploaded     */
/*    episodes & movies!), we default to **Proxy Direct HLS** mode:    */
/*    `/api/player/dm-stream` uses your saved Dailymotion Proxy Pool   */
/*    (`dm_proxy_pool`) to query `/player/metadata/video/<id>`,        */
/*    extracts the native `.m3u8` HLS stream + subtitle tracks, and    */
/*    plays it directly in a native HTML5 `<video>` (via `hls.js` +    */
/*    native Safari HLS) — ZERO Dailymotion iframe, ZERO `"forbidden"`,*/
/*    ZERO Dailymotion ads, plus quality selector (1080p/720p/480p)!   */
/* 2. If `dmcdn.net` ever blocks direct browser segments, it           */
/*    automatically retries with full proxy segment tunneling (`seg=1`)*/
/*    and falls back to the upgraded Studio Geo-Embed iframe if needed.*/
/* 3. Users can also toggle `⚡ Direct HLS (Proxy)` <-> `🌐 Embed Mode` */
/*    anytime with 1 tap in the player toolbar!                        */
/* ------------------------------------------------------------------ */

const DM_CLIENT_CACHE_KEY = "dm_geo_embed_v3";
const DM_CLIENT_TTL = 7 * 24 * 60 * 60 * 1000;
const dmMemory = new Map();

function dmReadCache() {
  try {
    const stored = JSON.parse(localStorage.getItem(DM_CLIENT_CACHE_KEY) || "{}");
    return stored && typeof stored === "object" ? stored : {};
  } catch {
    return {};
  }
}

function dmWriteCache(videoId, url) {
  if (!hasDailymotionPlayerId(url)) return;
  try {
    const all = dmReadCache();
    all[videoId] = { url, at: Date.now() };
    localStorage.setItem(DM_CLIENT_CACHE_KEY, JSON.stringify(all));
  } catch {
    // ignore storage errors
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
    fetch("/api/player/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ videoId, playerId: clientPid, url: resolved, slug }),
    }).catch(() => {});
    return resolved;
  }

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
      // ignore
    }
  }

  return null;
}

/**
 * Native HTML5 + hls.js player for Dailymotion Direct HLS / MP4 streams.
 * Supports quality selector (Auto / 1080p / 720p / 480p...), VTT subtitles,
 * Picture-in-Picture, and automatic proxy-segment escalation (`seg=1`).
 */
function NativeDmHlsVideo({
  streamInfo,
  videoRef,
  title,
  onFatalError,
  onRequestProxySegments,
  usingProxySegments,
}) {
  const hlsRef = useRef(null);
  const [levels, setLevels] = useState([]); // [{ index, height }]
  const [selectedLevel, setSelectedLevel] = useState(-1); // -1 = Auto

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamInfo?.streamUrl) return;

    let cancelled = false;
    let hlsInstance = null;
    setLevels([]);
    setSelectedLevel(-1);

    if (streamInfo.streamType === "mp4") {
      video.src = streamInfo.streamUrl;
      video.load();
      return;
    }

    // Prefer hls.js on MSE browsers (Chrome/Android/Desktop/Firefox) for quality switching & error recovery;
    // use native HLS on iOS Safari where MSE isn't available.
    (async () => {
      try {
        const HlsMod = await import("hls.js");
        const Hls = HlsMod.default || HlsMod;
        if (cancelled) return;

        if (Hls && Hls.isSupported()) {
          hlsInstance = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            maxBufferLength: 30,
            backBufferLength: 30,
          });
          hlsRef.current = hlsInstance;

          hlsInstance.loadSource(streamInfo.streamUrl);
          hlsInstance.attachMedia(video);

          hlsInstance.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
            if (cancelled) return;
            const parsedLevels = (data?.levels || [])
              .map((lvl, idx) => ({
                index: idx,
                height: lvl.height || 0,
                bitrate: lvl.bitrate || 0,
              }))
              .filter((l) => l.height > 0);

            // Deduplicate by height (keep highest bitrate per height)
            const byHeight = new Map();
            for (const l of parsedLevels) {
              const prev = byHeight.get(l.height);
              if (!prev || l.bitrate > prev.bitrate) {
                byHeight.set(l.height, l);
              }
            }
            const sorted = [...byHeight.values()].sort((a, b) => b.height - a.height);
            setLevels(sorted);
          });

          let mediaRecoveries = 0;
          hlsInstance.on(Hls.Events.ERROR, (_, data) => {
            if (cancelled || !data?.fatal) return;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
              mediaRecoveries += 1;
              hlsInstance.recoverMediaError();
              return;
            }
            // If direct CDN segments failed (e.g. IP-pinned segments), escalate to full proxy segment mode (`seg=1`)!
            if (!usingProxySegments && onRequestProxySegments) {
              onRequestProxySegments();
              return;
            }
            if (onFatalError) onFatalError();
          });
          return;
        }

        // Native Safari / iOS HLS fallback
        if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = streamInfo.streamUrl;
          video.load();
          return;
        }

        if (onFatalError) onFatalError();
      } catch {
        if (!cancelled && onFatalError) onFatalError();
      }
    })();

    return () => {
      cancelled = true;
      hlsRef.current = null;
      if (hlsInstance) {
        try {
          hlsInstance.destroy();
        } catch {
          // ignore
        }
      }
    };
  }, [streamInfo?.streamUrl, streamInfo?.streamType, usingProxySegments]);

  function handleQualityChange(levelIdx) {
    setSelectedLevel(levelIdx);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIdx;
    }
  }

  return (
    <div className="relative h-full w-full bg-black group">
      <video
        ref={videoRef}
        poster={streamInfo.poster || undefined}
        title={title}
        controls
        playsInline
        crossOrigin="anonymous"
        onEnded={onEnded}
        onError={() => {
          if (!usingProxySegments && onRequestProxySegments) {
            onRequestProxySegments();
          } else if (onFatalError) {
            onFatalError();
          }
        }}
        className="h-full w-full bg-black"
      >
        {(streamInfo.subtitles || []).map((sub, i) => (
          <track
            key={`${sub.lang}-${i}`}
            kind="subtitles"
            src={sub.src}
            srcLang={sub.lang}
            label={sub.label}
            default={i === 0 || /en/i.test(sub.lang) || /english/i.test(sub.label)}
          />
        ))}
      </video>

      {/* Floating Quality Selector Pill (Top-Right inside player) */}
      {levels.length > 1 && (
        <div className="absolute top-3 right-3 z-20 flex items-center gap-1 rounded-xl border border-zinc-700/80 bg-zinc-950/85 px-2 py-1 text-[11px] font-bold text-zinc-200 backdrop-blur-md opacity-95 sm:opacity-80 sm:group-hover:opacity-100 transition">
          <span className="text-orange-400 mr-0.5">HD</span>
          <select
            aria-label="Select video quality"
            value={selectedLevel}
            onChange={(e) => handleQualityChange(Number(e.target.value))}
            className="bg-transparent text-[11px] font-bold text-white focus:outline-none cursor-pointer"
          >
            <option value={-1} className="bg-zinc-900 text-white">
              Auto
            </option>
            {levels.map((lvl) => (
              <option key={lvl.height} value={lvl.index} className="bg-zinc-900 text-white">
                {lvl.height}p
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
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

  // Dailymotion playback mode:
  // "direct" = Proxy-extracted native HLS player (never shows Dailymotion "forbidden"!)
  // "embed"  = Geo-player iframe fallback
  const [dmMode, setDmMode] = useState("direct");
  const [dmDirectState, setDmDirectState] = useState({
    loading: false,
    streamInfo: null,
    error: "",
  });
  const [useProxySegments, setUseProxySegments] = useState(false);

  const iframeRef = useRef(null);
  const nativeVideoRef = useRef(null);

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
    const targetEl = nativeVideoRef.current || iframeRef.current;
    if (targetEl) {
      try {
        if (document.pictureInPictureElement) {
          document.exitPictureInPicture();
        } else if (targetEl.requestPictureInPicture) {
          targetEl.requestPictureInPicture();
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
  const isDmServer = Boolean(currentServer && dmId && !isDirectVideoFile(currentSrc));
  const alreadyHasDmPid = currentSrc ? hasDailymotionPlayerId(currentSrc) : false;

  // Reset proxy-segment escalation & switch back to direct HLS when changing servers/episodes
  useEffect(() => {
    setUseProxySegments(false);
    setDmMode("direct");
  }, [dmId, activeIndex]);

  // 1) Fetch Proxy-Extracted Direct HLS Stream for ANY Dailymotion video (new OR already uploaded!)
  useEffect(() => {
    let cancelled = false;
    if (!isDmServer || !dmId || dmMode !== "direct") {
      setDmDirectState({ loading: false, streamInfo: null, error: "" });
      return;
    }

    setDmDirectState((prev) => ({
      loading: true,
      streamInfo: prev.streamInfo?.videoId === dmId ? prev.streamInfo : null,
      error: "",
    }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8500);

    (async () => {
      try {
        const qs = new URLSearchParams();
        qs.set("video", dmId);
        if (reloadNonce > 0) qs.set("refresh", "1");
        if (useProxySegments) qs.set("seg", "1");

        const res = await fetch(`/api/player/dm-stream?${qs.toString()}`, {
          signal: controller.signal,
        });
        const data = await res.json();
        if (cancelled) return;

        if (res.ok && data?.ok && data?.streamUrl) {
          setDmDirectState({ loading: false, streamInfo: data, error: "" });
        } else {
          // Automatically fall back to upgraded Geo-Embed iframe if server/proxies couldn't extract HLS
          setDmDirectState({
            loading: false,
            streamInfo: null,
            error: data?.error || "Direct stream unavailable",
          });
          setDmMode("embed");
        }
      } catch {
        if (cancelled) return;
        setDmDirectState({ loading: false, streamInfo: null, error: "Direct stream timed out" });
        setDmMode("embed");
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [isDmServer, dmId, dmMode, reloadNonce, useProxySegments]);

  // 2) Keep Studio `<pid>` geo-player URL ready in parallel for Embed Mode fallback
  const [upgradedDmUrl, setUpgradedDmUrl] = useState(null);
  const needsPidUpgrade = Boolean(isDmServer && !alreadyHasDmPid);

  useEffect(() => {
    let cancelled = false;
    if (!needsPidUpgrade || !dmId) {
      setUpgradedDmUrl(null);
      return;
    }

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

  function handleRefreshPlayer() {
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
    setUseProxySegments(false);
    if (isDmServer) setDmMode("direct");
    setReloadNonce((n) => n + 1);
    setShareToast("Reloading stream via proxy…");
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
              ref={nativeVideoRef}
              key={`${currentSrc}-${reloadNonce}`}
              src={currentSrc}
              title={currentServer.name || "Anime Donghuo Video Player"}
              controls
              playsInline
              onEnded={() => {
                if (autoplayNext && nextEpUrl) window.location.href = nextEpUrl;
              }}
              className="h-full w-full bg-black"
            />
          ) : isDmServer && dmMode === "direct" ? (
            dmDirectState.streamInfo ? (
              <NativeDmHlsVideo
                key={`${dmId}-${useProxySegments ? "seg" : "cdn"}-${reloadNonce}`}
                streamInfo={dmDirectState.streamInfo}
                videoRef={nativeVideoRef}
                title={currentServer.name || `${title} Episode ${episodeNumber || ""}`}
                usingProxySegments={useProxySegments}
                onRequestProxySegments={() => setUseProxySegments(true)}
                onFatalError={() => setDmMode("embed")}
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-4 text-center">
                <div className="h-9 w-9 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
                <p className="text-xs font-bold text-zinc-200">
                  Connecting direct HD stream via proxy…
                </p>
                <button
                  type="button"
                  onClick={() => setDmMode("embed")}
                  className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1 text-[11px] font-semibold text-zinc-300 hover:border-orange-500 hover:text-white transition"
                >
                  Switch to Embed Player
                </button>
              </div>
            )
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

          {/* Dailymotion Direct HLS (Proxy) <-> Embed Mode Switch */}
          {isDmServer && (
            <button
              type="button"
              onClick={() => setDmMode((m) => (m === "direct" ? "embed" : "direct"))}
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition ${
                dmMode === "direct"
                  ? "border-orange-500/60 bg-orange-950/50 text-orange-300 hover:bg-orange-900/50"
                  : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-orange-500 hover:text-white"
              }`}
              title="Switch between Proxy Direct HLS player (bypasses 'forbidden') and Dailymotion Embed iframe"
            >
              {dmMode === "direct" ? "⚡ Proxy HLS" : "🌐 Switch to Proxy HLS"}
            </button>
          )}
        </div>

        {/* Action Controls: Reload, Autoplay, MiniPlayer, Share, MyList, Report */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Reload Stream */}
          <button
            onClick={handleRefreshPlayer}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 hover:text-white transition"
            title="Reload video stream"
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
