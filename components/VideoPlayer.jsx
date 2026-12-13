"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { unsealPayloadOnClient } from "@/lib/payload-unseal";
import {
  toEmbedUrl,
  unwrapIframeSrc,
  isDirectVideoFile,
  getDailymotionVideoId,
  hasDailymotionPlayerId,
  DEFAULT_DM_PLAYER_ID,
  isRumbleUrl,
  getRumbleEmbedId,
  isOkRuUrl,
  getOkRuVideoId,
  isOdyseeUrl,
  getJwMediaId,
  isMegaUrl,
  megaEmbedHasKey,
} from "@/lib/embed-url";

/**
 * Sandbox for a third-party player.
 *
 * Pop-ups, top-level redirects and modal dialogs stay forbidden — that is what
 * keeps an ad-laden embed from hijacking the tab.
 *
 * `allow-storage-access-by-user-activation` was missing, and THAT is why embeds
 * such as Abyss answered "content is blocked, contact the site": a player that
 * checks its own cookie/token in a third-party frame has its storage refused and
 * reports a block. The flag only unlocks storage after a real user gesture, so
 * it cannot be used to track a visitor who never touched the player.
 */
const IFRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-presentation allow-orientation-lock allow-downloads " +
  "allow-storage-access-by-user-activation";

/**
 * A previously served iframe address for this exact page, kept for the session.
 * A player that already worked once is not asked to clear itself again.
 */
const EMBED_MEMORY_KEY = "donghua_embed_v1";

function readEmbedMemory() {
  try {
    return JSON.parse(sessionStorage.getItem(EMBED_MEMORY_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function writeEmbedMemory(key, src) {
  try {
    const all = readEmbedMemory();
    all[key] = src;
    const keys = Object.keys(all);
    // Keep the store tiny; oldest entries fall off first.
    if (keys.length > 40) delete all[keys[0]];
    sessionStorage.setItem(EMBED_MEMORY_KEY, JSON.stringify(all));
  } catch {
    // storage can be blocked; the player still works without the hint
  }
}

/**
 * The player's own host, from its address — used to ask the server to carry the
 * page through a proxy when the visitor's network cannot reach it.
 */
function embedHostOf(rawUrl) {
  try {
    return new URL(unwrapIframeSrc(rawUrl)).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* Multi-Provider Donghua Video Player                                 */
/*                                                                     */
/* 1. RUMBLE SUPPORT (`https://rumble.com/v7j3378-...html` & embeds):  */
/*    - Watch-page links (`rumble.com/v7j3378-...html`) CANNOT be put  */
/*      directly into an iframe (Rumble sends `X-Frame-Options:        */
/*      SAMEORIGIN` -> black screen!), AND `v7j3378` is NOT the embed  */
/*      ID!                                                            */
/*    - Automatically resolves any Rumble link via `/api/player/rumble`*/
/*      to BOTH direct 1080p/720p/480p MP4/HLS streams (played cleanly */
/*      in our native player with quality selector) AND the official   */
/*      `https://rumble.com/embed/<realEmbedId>/` iframe!              */
/*                                                                     */
/* 2. DAILYMOTION (`x...` & `k...` already-uploaded & new videos):     */
/*    - Default Studio Player ID (`geo.dailymotion.com/player/x8lr5.html`) */
/*      replaces bare `player.html` (which Dailymotion's traffic       */
/*      control blocks with 403 `"forbidden"`!).                       */
/*    - Proxy Direct HLS (`/api/player/dm-stream` + `v1st` cookie)     */
/*      automatically refreshes expired `.m3u8` tokens at the exact    */
/*      timestamp (`currentTime`) instead of ever dropping to a        */
/*      `"forbidden"` iframe mid-episode!                              */
/* ------------------------------------------------------------------ */

const DM_CLIENT_CACHE_KEY = "dm_geo_embed_v4";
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

  if (clientPid && clientPid !== DEFAULT_DM_PLAYER_ID) {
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
      const sPid = extractPidFromAny(sData?.url);
      if (sData?.url && sPid && sPid !== DEFAULT_DM_PLAYER_ID) {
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
 * Native HTML5 + hls.js player for Dailymotion Direct HLS & Rumble Direct MP4/HLS streams.
 * Preserves playback timestamp (`resumeTimeRef`) across automatic proxy/token refreshes!
 */
function NativeStreamVideo({
  streamInfo,
  videoRef,
  title,
  resumeTimeRef,
  onRefreshStream,
  onFatalError,
  onRequestProxySegments,
  usingProxySegments,
  onEnded,
  qualityHost,
}) {
  const hlsRef = useRef(null);
  const qualityMenuRef = useRef(null);
  const pendingSeekRef = useRef(0);
  const lastSeekAttemptRef = useRef({ target: 0, at: 0 });
  const [levels, setLevels] = useState([]); // [{ index, height, url? }]
  const [selectedLevel, setSelectedLevel] = useState(-1); // -1 = Auto
  const [activeMp4Url, setActiveMp4Url] = useState(null);
  const [forcedHlsUrl, setForcedHlsUrl] = useState(null);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);

  const effectiveStreamType = forcedHlsUrl ? "hls" : streamInfo?.streamType;
  const mp4Qualities = Array.isArray(streamInfo?.mp4Qualities) ? streamInfo.mp4Qualities : [];
  const isMp4ListMode = mp4Qualities.length > 0 && effectiveStreamType === "mp4";

  const formatMp4Label = (q, idx) =>
    String(
      q?.quality ||
        q?.label ||
        (q?.height ? `${q.height}p` : q?.name ? String(q.name).toUpperCase() : `Quality ${idx + 1}`)
    );

  useEffect(() => {
    function handleOutsideClick(e) {
      if (qualityMenuRef.current && !qualityMenuRef.current.contains(e.target)) {
        setQualityMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("touchstart", handleOutsideClick);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("touchstart", handleOutsideClick);
    };
  }, []);

  useEffect(() => {
    setForcedHlsUrl(null);
  }, [streamInfo?.streamUrl]);

  useEffect(() => {
    setQualityMenuOpen(false);
    if (isMp4ListMode) {
      // Default to 720p/1080p instead of 4K (2160p) so Koyeb Free Tier (`512MB RAM` / `0.1 vCPU`)
      // doesn't pump 3 GB 4K streams by default unless the viewer explicitly selects 4K in the HD menu!
      const defaultIdx = (() => {
        const idx720 = mp4Qualities.findIndex((q) => Number(q?.height) === 720);
        if (idx720 >= 0) return idx720;
        const idx1080 = mp4Qualities.findIndex((q) => Number(q?.height) === 1080);
        if (idx1080 >= 0) return idx1080;
        return 0;
      })();
      setActiveMp4Url((prev) => {
        if (prev && mp4Qualities.some((q) => q.url === prev)) return prev;
        return mp4Qualities[defaultIdx]?.url || mp4Qualities[0]?.url || streamInfo.streamUrl;
      });
      setSelectedLevel((prev) => (prev >= 0 && prev < mp4Qualities.length ? prev : defaultIdx));
    } else {
      setActiveMp4Url(null);
      setSelectedLevel(-1);
    }
  }, [isMp4ListMode, streamInfo?.streamUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const targetUrl = forcedHlsUrl
      ? forcedHlsUrl
      : isMp4ListMode
      ? activeMp4Url
      : streamInfo?.streamUrl;
    if (!targetUrl) return;

    let cancelled = false;
    let hlsInstance = null;

    const savedStart = Math.max(resumeTimeRef?.current || 0, pendingSeekRef.current || 0);

    const restoreSavedTime = () => {
      const saved = Math.max(resumeTimeRef?.current || 0, pendingSeekRef.current || 0);
      if (saved > 0.5 && Number.isFinite(saved)) {
        const applySeek = () => {
          try {
            if (Math.abs((video.currentTime || 0) - saved) > 0.5) {
              video.currentTime = saved;
            }
            video.play().catch(() => {});
          } catch {
            // ignore
          }
        };

        if (video.readyState >= 1) {
          applySeek();
        } else {
          video.addEventListener("loadedmetadata", applySeek, { once: true });
        }
      }
    };

    if (effectiveStreamType === "mp4") {
      setLevels([]);
      video.preload = "metadata";
      video.src = targetUrl;
      video.load();
      video.addEventListener("loadedmetadata", restoreSavedTime, { once: true });
      return () => {
        video.removeEventListener("loadedmetadata", restoreSavedTime);
      };
    }

    setLevels([]);

    (async () => {
      try {
        const HlsMod = await import("hls.js");
        const Hls = HlsMod.default || HlsMod;
        if (cancelled) return;

        if (Hls && Hls.isSupported()) {
          hlsInstance = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            startPosition: savedStart > 0.5 ? savedStart : -1,
            capLevelToPlayerSize: true,
            maxBufferLength: 18,
            maxMaxBufferLength: 30,
            backBufferLength: 15,
            maxBufferHole: 0.5,
            nudgeMaxRetry: 5,
            manifestLoadingMaxRetry: 2,
            levelLoadingMaxRetry: 2,
            fragLoadingMaxRetry: 2,
          });
          hlsRef.current = hlsInstance;

          hlsInstance.loadSource(targetUrl);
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

            const byHeight = new Map();
            for (const l of parsedLevels) {
              const prev = byHeight.get(l.height);
              if (!prev || l.bitrate > prev.bitrate) {
                byHeight.set(l.height, l);
              }
            }
            const sorted = [...byHeight.values()].sort((a, b) => b.height - a.height);
            setLevels(sorted);
            restoreSavedTime();
          });

          let mediaRecoveries = 0;
          let networkRecoveries = 0;

          hlsInstance.on(Hls.Events.ERROR, (_, data) => {
            if (cancelled || !data?.fatal) return;

            const targetResume = Math.max(
              video.currentTime || 0,
              pendingSeekRef.current || 0,
              resumeTimeRef?.current || 0
            );
            if (resumeTimeRef && targetResume > 0.5) {
              resumeTimeRef.current = targetResume;
            }

            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 3) {
              mediaRecoveries += 1;
              hlsInstance.recoverMediaError();
              return;
            }

            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveries < 2) {
              networkRecoveries += 1;
              // Pass exact `targetResume` to `startLoad(...)` so hls.js NEVER resets seek position to 0:00!
              hlsInstance.startLoad(targetResume > 0.5 ? targetResume : -1);
              return;
            }

            // Escalate to proxy-tunneled segments (`seg=1`) if direct CDN segments failed
            if (!usingProxySegments && onRequestProxySegments) {
              onRequestProxySegments();
              return;
            }

            // If playback or seeking was active and a public proxy / signed token expired,
            // seamlessly refresh a brand-new stream at the SAME seek timestamp!
            if (targetResume > 0.5 && onRefreshStream) {
              onRefreshStream();
              return;
            }

            if (onFatalError) onFatalError();
          });
          return;
        }

        if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = targetUrl;
          video.load();
          video.addEventListener("loadedmetadata", restoreSavedTime, { once: true });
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
  }, [streamInfo?.streamUrl, effectiveStreamType, forcedHlsUrl, activeMp4Url, isMp4ListMode, usingProxySegments]);

  function handleHlsQualityChange(levelIdx) {
    setSelectedLevel(levelIdx);
    setQualityMenuOpen(false);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIdx;
    }
  }

  function handleMp4QualityChange(qIdx) {
    const chosen = mp4Qualities[qIdx];
    if (!chosen) return;
    const cur = Math.max(
      videoRef.current?.currentTime || 0,
      pendingSeekRef.current || 0,
      resumeTimeRef?.current || 0
    );
    if (cur > 0) {
      pendingSeekRef.current = cur;
      if (resumeTimeRef) resumeTimeRef.current = cur;
    }
    setSelectedLevel(qIdx);
    setActiveMp4Url(chosen.url);
    setQualityMenuOpen(false);
  }

  return (
    <div className="relative h-full w-full bg-black group">
      <video
        ref={videoRef}
        poster={streamInfo.poster || undefined}
        title={title}
        controls
        controlsList="nodownload"
        onContextMenu={(e) => e.preventDefault()}
        playsInline
        onSeeking={(e) => {
          const t = e.currentTarget.currentTime;
          if (!Number.isFinite(t)) return;
          if (t > 2) {
            lastSeekAttemptRef.current = { target: t, at: Date.now() };
            pendingSeekRef.current = t;
            if (resumeTimeRef) resumeTimeRef.current = t;
          } else if (Date.now() - lastSeekAttemptRef.current.at > 2500) {
            // Intentional rewind to the start by the user
            pendingSeekRef.current = t;
            if (resumeTimeRef) resumeTimeRef.current = t;
          }
        }}
        onSeeked={(e) => {
          const t = e.currentTarget.currentTime;
          if (!Number.isFinite(t)) return;
          const prevAttempt = lastSeekAttemptRef.current;
          // Detect involuntary MP4 byte-range reset to 0:00 (when an upstream CDN returned HTTP 200 instead of 206 Partial Content!)
          if (
            effectiveStreamType === "mp4" &&
            t < 1.5 &&
            prevAttempt.target > 8 &&
            Date.now() - prevAttempt.at < 3000
          ) {
            if (streamInfo?.proxyFallbackUrl && activeMp4Url !== streamInfo.proxyFallbackUrl) {
              if (resumeTimeRef) resumeTimeRef.current = prevAttempt.target;
              pendingSeekRef.current = prevAttempt.target;
              setActiveMp4Url(streamInfo.proxyFallbackUrl);
              return;
            }
            if (streamInfo?.hlsFallbackUrl && !forcedHlsUrl) {
              if (resumeTimeRef) resumeTimeRef.current = prevAttempt.target;
              pendingSeekRef.current = prevAttempt.target;
              setForcedHlsUrl(streamInfo.hlsFallbackUrl);
              return;
            }
          }
          pendingSeekRef.current = t;
          if (resumeTimeRef && (t > 0.5 || Date.now() - prevAttempt.at > 2500)) {
            resumeTimeRef.current = t;
          }
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (v.seeking) return;
          const t = v.currentTime;
          if (!Number.isFinite(t)) return;
          if (resumeTimeRef && t > 0.5) {
            // Do not overwrite a brand-new forward seek target with a pre-seek 0.6s tick
            if (Date.now() - lastSeekAttemptRef.current.at > 1500 || t >= lastSeekAttemptRef.current.target - 1) {
              resumeTimeRef.current = t;
              pendingSeekRef.current = t;
            }
          }
        }}
        onEnded={() => {
          pendingSeekRef.current = 0;
          lastSeekAttemptRef.current = { target: 0, at: 0 };
          if (resumeTimeRef) resumeTimeRef.current = 0;
          if (onEnded) onEnded();
        }}
        onError={() => {
          // When hls.js is attached, let `Hls.Events.ERROR` handle retry/recovery instead of double-triggering on `<video>`
          if (effectiveStreamType === "hls" && hlsRef.current) {
            return;
          }
          const targetResume = Math.max(
            pendingSeekRef.current || 0,
            resumeTimeRef?.current || 0
          );
          if (resumeTimeRef && targetResume > 0.5) {
            resumeTimeRef.current = targetResume;
          }
          if (effectiveStreamType === "mp4" && streamInfo?.proxyFallbackUrl && activeMp4Url !== streamInfo.proxyFallbackUrl) {
            setActiveMp4Url(streamInfo.proxyFallbackUrl);
          } else if (effectiveStreamType === "mp4" && streamInfo?.hlsFallbackUrl && !forcedHlsUrl) {
            setForcedHlsUrl(streamInfo.hlsFallbackUrl);
          } else if (!usingProxySegments && onRequestProxySegments) {
            onRequestProxySegments();
          } else if (targetResume > 0.5 && onRefreshStream) {
            onRefreshStream();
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

      {/* Quality selector.
          It is rendered into the action row (never on top of the video): an
          absolutely positioned chip over the player sits exactly where the
          browser's own control bar lives, and covers the volume (speaker) and
          fullscreen buttons on phones. */}
      {qualityHost && !isMp4ListMode && levels.length > 1 && createPortal(
        <div ref={qualityMenuRef} className="relative">
          <button
            type="button"
            aria-label="Select video quality"
            onClick={() => setQualityMenuOpen((v) => !v)}
            className="flex items-center gap-1.5 rounded-xl border border-zinc-700/90 bg-zinc-950/90 px-2.5 py-1.5 text-[11px] font-extrabold text-white shadow-lg backdrop-blur-md hover:border-orange-500 transition"
          >
            <span className="text-orange-400">HD</span>
            <span>
              {selectedLevel === -1
                ? "Auto"
                : `${levels.find((l) => l.index === selectedLevel)?.height || ""}p`}
            </span>
            <span className="text-[9px] text-zinc-400">{qualityMenuOpen ? "▲" : "▼"}</span>
          </button>

          {qualityMenuOpen && (
            <div className="absolute left-0 top-full z-40 mt-1.5 min-w-[130px] overflow-hidden rounded-xl border border-zinc-700 bg-zinc-950/95 p-1 shadow-2xl backdrop-blur-md">
              <button
                type="button"
                onClick={() => handleHlsQualityChange(-1)}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-bold transition ${
                  selectedLevel === -1
                    ? "bg-orange-600 text-white"
                    : "text-zinc-200 hover:bg-zinc-800 hover:text-white"
                }`}
              >
                <span>Auto</span>
                {selectedLevel === -1 && <span>✓</span>}
              </button>
              {levels.map((lvl) => (
                <button
                  key={lvl.height}
                  type="button"
                  onClick={() => handleHlsQualityChange(lvl.index)}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-bold transition ${
                    selectedLevel === lvl.index
                      ? "bg-orange-600 text-white"
                      : "text-zinc-200 hover:bg-zinc-800 hover:text-white"
                  }`}
                >
                  <span>{lvl.height}p</span>
                  {selectedLevel === lvl.index && <span>✓</span>}
                </button>
              ))}
            </div>
          )}
        </div>,
        qualityHost
      )}

      {/* Quality selector for OK.ru & Rumble multi-MP4 streams — same portal, same reason. */}
      {qualityHost && isMp4ListMode && mp4Qualities.length > 1 && createPortal(
        <div ref={qualityMenuRef} className="relative">
          <button
            type="button"
            aria-label="Select MP4 quality"
            onClick={() => setQualityMenuOpen((v) => !v)}
            className="flex items-center gap-1.5 rounded-xl border border-zinc-700/90 bg-zinc-950/90 px-2.5 py-1.5 text-[11px] font-extrabold text-white shadow-lg backdrop-blur-md hover:border-orange-500 transition"
          >
            <span className="text-orange-400">HD</span>
            <span>{formatMp4Label(mp4Qualities[selectedLevel] || mp4Qualities[0], selectedLevel)}</span>
            <span className="text-[9px] text-zinc-400">{qualityMenuOpen ? "▲" : "▼"}</span>
          </button>

          {qualityMenuOpen && (
            <div className="absolute left-0 top-full z-40 mt-1.5 min-w-[140px] overflow-hidden rounded-xl border border-zinc-700 bg-zinc-950/95 p-1 shadow-2xl backdrop-blur-md">
              {mp4Qualities.map((q, idx) => {
                const labelText = formatMp4Label(q, idx);
                const isSelected = selectedLevel === idx;
                return (
                  <button
                    key={`${labelText}-${idx}`}
                    type="button"
                    onClick={() => handleMp4QualityChange(idx)}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-bold transition ${
                      isSelected
                        ? "bg-orange-600 text-white"
                        : "text-zinc-200 hover:bg-zinc-800 hover:text-white"
                    }`}
                  >
                    <span>{labelText}</span>
                    {isSelected && <span>✓</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>,
        qualityHost
      )}
    </div>
  );
}

export default function VideoPlayer({
  servers: rawServersProp = [],
  sealedServers = "",
  title = "",
  episodeNumber,
  nextEpUrl = null,
  prevEpUrl = null,
  slug = "",
  siteName = "Anime Donghuo",
}) {
  // Sealed player payload is decrypted ONLY in the browser after mount, so the
  // server-rendered HTML / `view-source:` / 1DM page-source contains no embed URL,
  // and React never hits a hydration mismatch.
  const [servers, setServers] = useState(() =>
    Array.isArray(rawServersProp) ? rawServersProp : []
  );
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!sealedServers) return;
    const decoded = unsealPayloadOnClient(sealedServers, []);
    if (Array.isArray(decoded) && decoded.length > 0) {
      setServers(decoded);
      setActiveIndex(0);
    }
  }, [sealedServers]);
  const [autoplayNext, setAutoplayNext] = useState(true);
  const [inMyList, setInMyList] = useState(false);
  const [shareToast, setShareToast] = useState("");
  const [reportModal, setReportModal] = useState(false);
  const [reportSuccess, setReportSuccess] = useState(false);
  const [reportNote, setReportNote] = useState("");
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);

  // Playback mode for Dailymotion & Rumble:
  // - Dailymotion defaults to "embed" using Studio Player `x8lr5` (instant 0ms mount,
  //   official Dailymotion CDN stability for full-length episodes!) OR "direct" (Proxy HLS).
  //   Wait: let's check both! For Rumble, "direct" plays native MP4/HLS (zero ads!) with
  //   instant toggle to official `rumble.com/embed/<embedId>/` iframe.
  // Default to OUR player: native volume, mute and fullscreen that always work,
  // no ads. The Dailymotion Studio iframe is the fallback (and one button away).
  const [dmMode, setDmMode] = useState("direct");
  const [dmDirectState, setDmDirectState] = useState({
    loading: false,
    streamInfo: null,
    error: "",
  });
  const [useProxySegments, setUseProxySegments] = useState(false);
  const [autoRefreshCount, setAutoRefreshCount] = useState(0);

  // Rumble state
  const [rumbleMode, setRumbleMode] = useState("direct"); // "direct" (native MP4/HLS) or "embed" (official Rumble iframe)
  const [rumbleState, setRumbleState] = useState({
    loading: false,
    data: null,
    error: "",
  });

  // OK.ru state (defaults to "direct" same-origin Range/HLS proxy so ISP blocks / ERR_CONNECTION_RESET never break!)
  const [okruMode, setOkruMode] = useState("direct");
  const [okruState, setOkruState] = useState({
    loading: false,
    data: null,
    error: "",
  });

  // Odysee state (defaults to "direct" native MP4/HLS via `/api/player/odysee` so Odysee's 404 SPA screen never appears!)
  // Generic third-party embeds (any host that is not one of the known providers).
  // A host can refuse to render for a visitor (block page, geo gate, cookie
  // check) while being perfectly fine for our server — so the player can carry
  // the very same embed page through a saved proxy.
  const [embedRelay, setEmbedRelay] = useState("direct"); // direct | relayed
  const [embedProbing, setEmbedProbing] = useState(false);
  const [embedNote, setEmbedNote] = useState("");
  const [embedReloadKind, setEmbedReloadKind] = useState("");

  const [jwMode, setJwMode] = useState("direct");
  const [jwState, setJwState] = useState({ loading: false, data: null, error: "" });

  const [odyseeMode, setOdyseeMode] = useState("direct");
  const [odyseeState, setOdyseeState] = useState({
    loading: false,
    data: null,
    error: "",
  });

  const rotateBusyRef = useRef(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // Host element in the action row where the quality selector is rendered, so it
  // never floats on top of the video (and its native control bar).
  const [qualityHost, setQualityHost] = useState(null);

  const iframeRef = useRef(null);
  const nativeVideoRef = useRef(null);
  const resumeTimeRef = useRef(0);
  const playerShellRef = useRef(null);

  /**
   * Fullscreen state tracking.
   *
   * The old implementation tried a transparent "tap-to-rotate" layer over the
   * video and a CSS rotation of the shell. Both are gone for good:
   *  • a layer over the video eats the player's own control bar — the volume
   *    (speaker) and fullscreen buttons stop responding or look overlapped;
   *  • a CSS-rotated cross-origin iframe collapses its control bar.
   * The only rotate/fullscreen affordance is the plain "Fullscreen" button in the
   * action row, and it fullscreens the player shell (never the whole page).
   */
  useEffect(() => {
    if (typeof document === "undefined") return undefined;

    const handleFullscreenChange = () => {
      const el = document.fullscreenElement || document.webkitFullscreenElement || null;
      setIsFullscreen(Boolean(el));
      if (!el) {
        try {
          window.screen?.orientation?.unlock?.();
        } catch {
          // ignore — not supported / not permitted
        }
      }
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);

    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", handleFullscreenChange);
      try {
        window.screen?.orientation?.unlock?.();
      } catch {
        // ignore
      }
    };
  }, []);

  /** Puts the player shell into fullscreen and asks for landscape (best effort). */
  const enterLandscapeFullscreen = async () => {
    if (rotateBusyRef.current) return;
    rotateBusyRef.current = true;
    setTimeout(() => {
      rotateBusyRef.current = false;
    }, 1200);

    const shell = playerShellRef.current;
    if (!shell) return;

    const request = shell.requestFullscreen || shell.webkitRequestFullscreen;
    if (typeof request === "function") {
      try {
        await request.call(shell, { navigationUI: "hide" });
      } catch {
        // Fullscreen can be refused (iOS Safari on iPhone, desktop policy, iframe
        // without allow="fullscreen"). Fall through to the native-video path.
      }
    }

    // iOS Safari has no element fullscreen; the <video> element can still go
    // fullscreen through its own API, which gives the user a real landscape view.
    if (!document.fullscreenElement && !document.webkitFullscreenElement) {
      const video = nativeVideoRef.current;
      if (video && typeof video.webkitEnterFullscreen === "function") {
        try {
          video.webkitEnterFullscreen();
        } catch {
          // ignore
        }
      } else {
        setShareToast("Fullscreen is not available in this browser.");
        setTimeout(() => setShareToast(""), 3000);
        return;
      }
    }

    try {
      if (window.screen?.orientation?.lock) {
        await window.screen.orientation.lock("landscape");
      }
    } catch {
      // Not supported / not permitted (desktop, iOS) — the OS handles rotation.
    }
  };

  /** Button: fill the screen with the player (never the whole site) + landscape. */
  async function handleToggleFullscreen() {
    const shell = playerShellRef.current;
    if (!shell) return;

    const current =
      typeof document !== "undefined"
        ? document.fullscreenElement || document.webkitFullscreenElement
        : null;

    if (current) {
      try {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } catch {
        // ignore
      }
      try {
        window.screen?.orientation?.unlock?.();
      } catch {
        // ignore
      }
      return;
    }

    await enterLandscapeFullscreen();
  }

  useEffect(() => {
    if (activeIndex >= servers.length && servers.length > 0) {
      setActiveIndex(0);
    }
  }, [servers.length, activeIndex]);

  useEffect(() => {
    if (typeof window !== "undefined" && slug) {
      try {
        const stored = JSON.parse(localStorage.getItem("anime_donghuo_mylist") || "[]");
        setInMyList(stored.some((item) => item.slug === slug));
      } catch {
        // ignore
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
          text: `Watch ${title} Episode ${episodeNumber} on ${siteName}!`,
          url,
        });
        return;
      } catch {
        // fallback to clipboard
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

  /**
   * Sends the visitor's report to /api/reports, where it is stored and shown in
   * Admin -> 🚩 Reports (so it can actually be fixed, instead of a fake toast).
   */
  const submitReport = async (reason) => {
    if (reportBusy) return;
    setReportBusy(true);
    setReportError("");
    try {
      const res = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          seriesSlug: slug,
          title,
          episodeNumber: episodeNumber || null,
          reason,
          message: reportNote.trim(),
          serverName: currentServer?.name || "",
          pageUrl: typeof window !== "undefined" ? window.location.pathname : "",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setReportError(data.error || "Could not send the report. Please try again.");
        return;
      }
      setReportSuccess(true);
      setReportNote("");
      setTimeout(() => {
        setReportModal(false);
        setReportSuccess(false);
      }, 2600);
    } catch {
      setReportError("Network error — please check your connection and retry.");
    } finally {
      setReportBusy(false);
    }
  };

  const currentServer = servers?.[activeIndex];
  const currentSrc = unwrapIframeSrc(currentServer?.embedUrl || "");
  const dmId = currentSrc ? getDailymotionVideoId(currentSrc) : null;
  const isDmServer = Boolean(currentServer && dmId && !isDirectVideoFile(currentSrc));

  const isRumbleServer = Boolean(currentServer && !isDmServer && isRumbleUrl(currentSrc));
  const existingRumbleEmbedId = isRumbleServer ? getRumbleEmbedId(currentSrc) : null;

  const okruVideoId = !isDmServer && !isRumbleServer && currentSrc ? getOkRuVideoId(currentSrc) : null;
  const isOkruServer = Boolean(currentServer && okruVideoId && isOkRuUrl(currentSrc));

  const isOdyseeServer = Boolean(
    currentServer && !isDmServer && !isRumbleServer && !isOkruServer && isOdyseeUrl(currentSrc)
  );

  // JW Player mirrors (common on older episodes) show pop-up ads, redirects and
  // "verify you are human" screens. We resolve the real HLS/MP4 file instead and
  // play it natively, so the ad-laden page never loads.
  const jwMediaId =
    currentServer && !isDmServer && !isRumbleServer && !isOkruServer && !isOdyseeServer
      ? getJwMediaId(currentSrc)
      : "";
  const isJwServer = Boolean(jwMediaId);

  // Reset per-episode / per-server transient states
  useEffect(() => {
    resumeTimeRef.current = 0;
    setUseProxySegments(false);
    setAutoRefreshCount(0);
    // If our own HD stream ALREADY failed for this video in this session, the
    // viewer must land on the Studio player that works — not watch the spinner
    // and leave again. A success clears the memory, so a fixed proxy restores it.
    let directBroken = false;
    try {
      directBroken = sessionStorage.getItem(`dm_direct_failed:${dmId || currentSrc}`) === "1";
    } catch {}
    setDmMode(directBroken ? "embed" : "direct");
    setRumbleMode("direct");
    setOkruMode("direct");
    setJwMode("direct");
    setOdyseeMode("direct");
    setEmbedRelay("direct");
    setEmbedNote("");
  }, [currentSrc, activeIndex, dmId]);

  // ---------------- ODYSEE RESOLUTION (`odysee.com/...` -> Direct MP4/HLS + Canonical Claim ID Embed) ----------------
  useEffect(() => {
    let cancelled = false;
    if (!isOdyseeServer || !currentSrc) {
      setOdyseeState({ loading: false, data: null, error: "" });
      return;
    }

    setOdyseeState({ loading: true, data: null, error: "" });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);

    (async () => {
      try {
        const qs = new URLSearchParams({ url: currentSrc });
        if (reloadNonce > 0) qs.set("refresh", "1");
        const res = await fetch(`/api/player/odysee?${qs.toString()}`, {
          signal: controller.signal,
        });
        const json = await res.json();
        if (cancelled) return;

        if (res.ok && json?.ok) {
          setOdyseeState({ loading: false, data: json, error: "" });
          if (!json.streamUrl && json.found !== false) {
            setOdyseeMode("embed");
          }
        } else {
          setOdyseeState({
            loading: false,
            data: null,
            error: json?.error || "Could not resolve Odysee video",
          });
          setOdyseeMode("embed");
        }
      } catch {
        if (cancelled) return;
        setOdyseeState({
          loading: false,
          data: null,
          error: "Odysee resolution timed out",
        });
        setOdyseeMode("embed");
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [isOdyseeServer, currentSrc, reloadNonce]);

  // ---------------- JW PLAYER -> DIRECT STREAM (kills ads / redirects / captcha gate) ----------------
  useEffect(() => {
    let cancelled = false;
    if (!isJwServer || !jwMediaId) {
      setJwState({ loading: false, data: null, error: "" });
      return;
    }

    setJwState((prev) => ({
      loading: true,
      data: prev.data?.mediaId === jwMediaId ? prev.data : null,
      error: "",
    }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);

    (async () => {
      try {
        const res = await fetch(`/api/player/jw?media=${encodeURIComponent(jwMediaId)}`, {
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.ok && data?.ok && data?.streamUrl) {
          setJwState({ loading: false, data: { ...data, mediaId: jwMediaId }, error: "" });
        } else {
          setJwState({ loading: false, data: null, error: data?.error || "Stream unavailable" });
          setJwMode("embed");
        }
      } catch {
        if (cancelled) return;
        setJwState({ loading: false, data: null, error: "Stream timed out" });
        setJwMode("embed");
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [isJwServer, jwMediaId, reloadNonce]);

  // ---------------- OK.RU RESOLUTION (`ok.ru/video/<id>` -> Same-Origin Direct HD MP4/HLS + Embed) ----------------
  useEffect(() => {
    let cancelled = false;
    if (!isOkruServer || !currentSrc) {
      setOkruState({ loading: false, data: null, error: "" });
      return;
    }

    setOkruState((prev) => ({
      loading: true,
      data: prev.data?.videoId === okruVideoId ? prev.data : null,
      error: "",
    }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8500);

    (async () => {
      try {
        const qs = new URLSearchParams();
        qs.set("url", currentSrc);
        if (reloadNonce > 0) qs.set("refresh", "1");
        const res = await fetch(`/api/player/okru?${qs.toString()}`, {
          signal: controller.signal,
        });
        const json = await res.json();
        if (cancelled) return;

        if (res.ok && json?.ok) {
          const hasDirect =
            (Array.isArray(json.mp4Qualities) && json.mp4Qualities.length > 0) ||
            Boolean(json.hlsUrl);
          setOkruState({
            loading: false,
            data: json,
            error: "",
          });
          if (!hasDirect) setOkruMode("embed");
        } else {
          setOkruState({
            loading: false,
            data: {
              videoId: okruVideoId,
              embedUrl: `https://ok.ru/videoembed/${okruVideoId}`,
              mp4Qualities: [],
              hlsUrl: "",
            },
            error: json?.error || "Could not extract OK.ru direct stream",
          });
          setOkruMode("embed");
        }
      } catch {
        if (cancelled) return;
        setOkruState({
          loading: false,
          data: {
            videoId: okruVideoId,
            embedUrl: `https://ok.ru/videoembed/${okruVideoId}`,
            mp4Qualities: [],
            hlsUrl: "",
          },
          error: "OK.ru resolution timed out",
        });
        setOkruMode("embed");
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [isOkruServer, okruVideoId, currentSrc, reloadNonce]);

  // ---------------- RUMBLE RESOLUTION (`rumble.com/v7j3378-...html` -> Direct MP4/HLS + Official Embed) ----------------
  useEffect(() => {
    let cancelled = false;
    if (!isRumbleServer || !currentSrc) {
      setRumbleState({ loading: false, data: null, error: "" });
      return;
    }

    setRumbleState((prev) => ({
      loading: true,
      data: prev.data?.sourceUrl === currentSrc ? prev.data : null,
      error: "",
    }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    (async () => {
      try {
        const qs = new URLSearchParams();
        qs.set("url", currentSrc);
        if (reloadNonce > 0) qs.set("refresh", "1");
        const res = await fetch(`/api/player/rumble?${qs.toString()}`, {
          signal: controller.signal,
        });
        const json = await res.json();
        if (cancelled) return;

        if (res.ok && json?.ok && json?.embedId) {
          const hasDirect =
            (Array.isArray(json.mp4Qualities) && json.mp4Qualities.length > 0) ||
            Boolean(json.hlsUrl);
          setRumbleState({
            loading: false,
            data: { ...json, sourceUrl: currentSrc },
            error: "",
          });
          if (!hasDirect) {
            setRumbleMode("embed");
          }
        } else {
          setRumbleState({
            loading: false,
            data: existingRumbleEmbedId
              ? { embedId: existingRumbleEmbedId, embedUrl: `https://rumble.com/embed/${existingRumbleEmbedId}/` }
              : null,
            error: json?.error || "Could not resolve Rumble video",
          });
          if (existingRumbleEmbedId) setRumbleMode("embed");
        }
      } catch {
        if (cancelled) return;
        setRumbleState({
          loading: false,
          data: existingRumbleEmbedId
            ? { embedId: existingRumbleEmbedId, embedUrl: `https://rumble.com/embed/${existingRumbleEmbedId}/` }
            : null,
          error: "Rumble resolution timed out",
        });
        if (existingRumbleEmbedId) setRumbleMode("embed");
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [isRumbleServer, currentSrc, existingRumbleEmbedId, reloadNonce]);

  // ---------------- DAILYMOTION PROXY DIRECT HLS (with seamless mid-episode token refresh!) ----------------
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
        if (reloadNonce > 0 || autoRefreshCount > 0) qs.set("refresh", "1");
        if (useProxySegments) qs.set("seg", "1");

        const res = await fetch(`/api/player/dm-stream?${qs.toString()}`, {
          signal: controller.signal,
        });
        const data = await res.json();
        if (cancelled) return;

        if (res.ok && data?.ok && data?.streamUrl) {
          // Append refresh counter so hls.js reloads the fresh manifest cleanly
          const bustUrl =
            autoRefreshCount > 0
              ? `${data.streamUrl}${data.streamUrl.includes("?") ? "&" : "?"}_r=${autoRefreshCount}`
              : data.streamUrl;
          setDmDirectState({
            loading: false,
            streamInfo: { ...data, streamUrl: bustUrl },
            error: "",
          });
          try {
            sessionStorage.removeItem(`dm_direct_failed:${dmId}`);
          } catch {}
        } else {
          setDmDirectState({
            loading: false,
            streamInfo: null,
            error: data?.error || "Direct stream unavailable",
          });
          try {
            sessionStorage.setItem(`dm_direct_failed:${dmId}`, "1");
          } catch {}
          setDmMode("embed");
        }
      } catch {
        if (cancelled) return;
        setDmDirectState({ loading: false, streamInfo: null, error: "Direct stream timed out" });
        try {
          sessionStorage.setItem(`dm_direct_failed:${dmId}`, "1");
        } catch {}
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
  }, [isDmServer, dmId, dmMode, reloadNonce, useProxySegments, autoRefreshCount]);

  // ---------------- DAILYMOTION STUDIO `<pid>` DISCOVERY ----------------
  // `toEmbedUrl(currentSrc)` ALREADY uses Studio Player `x8lr5` (`geo.dailymotion.com/player/x8lr5.html?video=<id>`)
  // instead of the broken bare `player.html`! If the video's own channel also exposes
  // a custom Studio `<pid>`, upgrade to it seamlessly.
  const [upgradedDmUrl, setUpgradedDmUrl] = useState(null);
  const currentPidMatch = currentSrc.match(/geo\.dailymotion\.com\/player\/([A-Za-z0-9_-]{2,})\.html/i);
  const hasCustomChannelPid = Boolean(
    currentPidMatch && currentPidMatch[1] && currentPidMatch[1] !== DEFAULT_DM_PLAYER_ID
  );
  const needsPidUpgrade = Boolean(isDmServer && !hasCustomChannelPid);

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

  // ---------------- GENERIC EMBED RELAY (`any host` -> through a saved proxy) ----------------
  // Which hosts have their own dedicated player above; everything else is a
  // generic iframe, and that is where "content is blocked" comes from.
  const isGenericEmbed = Boolean(
    currentServer && currentSrc && !isDmServer && !isRumbleServer && !isOkruServer && !isOdyseeServer && !isJwServer
  );
  const embedHost = isGenericEmbed ? embedHostOf(currentSrc) : "";

  // Per page+episode+host: what we learned about this embed a moment ago.
  const embedMemKey = `${slug || ""}:${episodeNumber || 1}:${embedHost}`;

  // Ask the server to fetch the embed page directly first. If OUR server can read
  // it, the address is fine and the visitor's problem is local — which is exactly
  // when relaying it through a proxy fixes playback.
  useEffect(() => {
    let cancelled = false;
    if (!isGenericEmbed || !currentSrc) {
      setEmbedRelay("direct");
      setEmbedNote("");
      return undefined;
    }

    const remembered = readEmbedMemory()[embedMemKey];
    if (remembered) {
      setEmbedRelay("relayed");
      setEmbedNote("Opened through our proxy — this player was blocked on the direct address.");
      return undefined;
    }

    setEmbedProbing(true);
    // A tiny probe through our own server: if the embed answers OUR request, the
    // address is healthy and any block the visitor sees is local to them — which
    // is exactly the case a proxy relay fixes.
    (async () => {
      try {
        const res = await fetch(`/api/player/embed?probe=1&u=${encodeURIComponent(currentSrc)}`, {
          cache: "no-store",
        });
        if (cancelled) return;
        const data = await res.json().catch(() => ({}));
        if (data?.reachable === false) {
          setEmbedNote("This player's server is not answering right now.");
        }
      } catch {
        // no note: the direct attempt still gets its chance
      } finally {
        if (!cancelled) setEmbedProbing(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isGenericEmbed, currentSrc, embedMemKey]);

  // Build final embed URL for iframe mode
  let embedSrc = currentServer ? toEmbedUrl(currentSrc) : "";
  if (isDmServer && needsPidUpgrade && upgradedDmUrl) {
    embedSrc = upgradedDmUrl;
  } else if (isRumbleServer) {
    if (rumbleState.data?.embedUrl) {
      embedSrc = rumbleState.data.embedUrl;
    } else if (existingRumbleEmbedId) {
      embedSrc = `https://rumble.com/embed/${existingRumbleEmbedId}/`;
    } else {
      embedSrc = ""; // Never put a bare Rumble watch page into an iframe (X-Frame-Options black screen!)
    }
  } else if (isOdyseeServer && odyseeState.data?.embedUrl) {
    embedSrc = odyseeState.data.embedUrl;
  }

  // The generic embed, optionally carried by our own server through a saved proxy.
  const relaySrc = isGenericEmbed ? `/api/player/embed?u=${encodeURIComponent(embedSrc || currentSrc)}` : "";
  if (isGenericEmbed && embedRelay === "relayed" && relaySrc) {
    embedSrc = relaySrc;
  }

  // MEGA: a share link without its decryption key renders MEGA's own
  // "Content not found" page, which looks like a broken player. Say so clearly.
  const isMegaServer = isMegaUrl(currentSrc);
  const megaMissingKey = isMegaServer && !megaEmbedHasKey(embedSrc);

  // Build native stream payload for Rumble when in "direct" mode
  let rumbleStreamInfo = null;
  if (isRumbleServer && rumbleState.data) {
    const rd = rumbleState.data;
    const subs = (rd.subtitles || []).map((s) => ({
      lang: s.lang,
      label: s.label,
      src: s.url,
    }));
    if (Array.isArray(rd.mp4Qualities) && rd.mp4Qualities.length > 0) {
      rumbleStreamInfo = {
        streamType: "mp4",
        streamUrl: rd.mp4Qualities[0].url,
        mp4Qualities: rd.mp4Qualities,
        hlsFallbackUrl: rd.hlsUrl || "",
        poster: rd.poster || "",
        subtitles: subs,
      };
    } else if (rd.hlsUrl) {
      rumbleStreamInfo = {
        streamType: "hls",
        streamUrl: rd.hlsUrl,
        mp4Qualities: [],
        poster: rd.poster || "",
        subtitles: subs,
      };
    }
  }

  // Build native stream payload for JW Player (direct HLS/MP4 — no ad page at all!)
  let jwStreamInfo = null;
  if (isJwServer && jwState.data?.streamUrl) {
    const jw = jwState.data;
    jwStreamInfo = {
      streamType: jw.streamType === "hls" ? "hls" : "mp4",
      streamUrl: jw.streamUrl,
      mp4Qualities: jw.streamType === "hls" ? [] : [{ quality: "HD", label: "HD", url: jw.streamUrl }],
      hlsFallbackUrl: jw.hlsUrl || "",
      poster: jw.poster || "",
      subtitles: [],
    };
  }

  // Build native stream payload for OK.ru (same-origin Range MP4 / HLS — immune to ISP `ok.ru` blocks!)
  let okruStreamInfo = null;
  if (isOkruServer && okruState.data) {
    const od = okruState.data;
    if (Array.isArray(od.mp4Qualities) && od.mp4Qualities.length > 0) {
      okruStreamInfo = {
        streamType: "mp4",
        streamUrl: od.mp4Qualities[0].url,
        mp4Qualities: od.mp4Qualities,
        hlsFallbackUrl: od.hlsUrl || "",
        poster: od.poster || "",
        subtitles: [],
      };
    } else if (od.hlsUrl) {
      okruStreamInfo = {
        streamType: "hls",
        streamUrl: od.hlsUrl,
        mp4Qualities: [],
        poster: od.poster || "",
        subtitles: [],
      };
    }
  }

  // Build native stream payload for Odysee (streams directly from `odycdn.com` for zero Koyeb load, with automatic `/api/player/odysee` fallback!)
  let odyseeStreamInfo = null;
  if (isOdyseeServer && odyseeState.data?.streamUrl) {
    const ody = odyseeState.data;
    odyseeStreamInfo = {
      streamType: ody.streamType === "hls" ? "hls" : "mp4",
      streamUrl: ody.streamUrl,
      proxyFallbackUrl:
        ody.proxiedStreamUrl && ody.proxiedStreamUrl !== ody.streamUrl
          ? ody.proxiedStreamUrl
          : "",
      mp4Qualities:
        ody.streamType === "hls"
          ? []
          : [{ quality: "HD", label: "HD", url: ody.streamUrl }],
      poster: ody.poster || "",
      subtitles: [],
    };
  }

  function handleMidStreamRefresh() {
    if (autoRefreshCount < 4) {
      setAutoRefreshCount((c) => c + 1);
    } else {
      setDmMode("embed");
    }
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
    setAutoRefreshCount(0);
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
      <div
        ref={playerShellRef}
        data-keep-dark="true"
        className="player-shell keep-dark relative aspect-video w-full overflow-hidden rounded-2xl border border-zinc-800 bg-black shadow-2xl"
      >

        {currentServer ? (
          isDirectVideoFile(currentSrc) ? (
            <video
              ref={nativeVideoRef}
              key={`${currentSrc}-${reloadNonce}`}
              src={currentSrc}
              title={currentServer.name || `${siteName} Video Player`}
              controls
              controlsList="nodownload"
              onContextMenu={(e) => e.preventDefault()}
              playsInline
              onEnded={() => {
                if (autoplayNext && nextEpUrl) window.location.href = nextEpUrl;
              }}
              className="h-full w-full bg-black"
            />
          ) : isOkruServer ? (
            okruMode === "direct" && okruStreamInfo ? (
              <NativeStreamVideo
                qualityHost={qualityHost}
                key={`okru-direct-${okruVideoId}-${reloadNonce}`}
                streamInfo={okruStreamInfo}
                videoRef={nativeVideoRef}
                resumeTimeRef={resumeTimeRef}
                title={currentServer.name || `${title} Episode ${episodeNumber || ""}`}
                usingProxySegments={true}
                onFatalError={() => setOkruMode("embed")}
                onEnded={() => {
                  if (autoplayNext && nextEpUrl) window.location.href = nextEpUrl;
                }}
              />
            ) : okruMode === "embed" && embedSrc ? (
              <iframe
                ref={iframeRef}
                key={`okru-embed-${embedSrc}-${reloadNonce}`}
                src={embedSrc}
                title={currentServer.name || `${siteName} Video Player`}
                className="h-full w-full border-0"
                referrerPolicy="origin"
                sandbox={IFRAME_SANDBOX}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                allowFullScreen
              />
            ) : okruState.loading ? (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-4 text-center">
                <div className="h-9 w-9 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
                <p className="text-xs font-bold text-zinc-200">
                  Connecting OK.ru Direct HD stream (ISP Bypass)…
                </p>
                <button
                  type="button"
                  onClick={() => setOkruMode("embed")}
                  className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1 text-[11px] font-semibold text-zinc-300 hover:border-orange-500 hover:text-white transition"
                >
                  Switch to OK.ru Embed
                </button>
              </div>
            ) : embedSrc ? (
              <iframe
                ref={iframeRef}
                key={`okru-fallback-${embedSrc}-${reloadNonce}`}
                src={embedSrc}
                title={currentServer.name || `${siteName} Video Player`}
                className="h-full w-full border-0"
                referrerPolicy="origin"
                sandbox={IFRAME_SANDBOX}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                allowFullScreen
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-6 text-center">
                <p className="text-sm font-bold text-white">Could not load OK.ru video automatically.</p>
                <a
                  href={currentSrc}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white hover:bg-orange-500 transition"
                >
                  ▶ Open Video on OK.ru
                </a>
              </div>
            )
          ) : isRumbleServer ? (
            rumbleMode === "direct" && rumbleStreamInfo ? (
              <NativeStreamVideo
                qualityHost={qualityHost}
                key={`rumble-direct-${rumbleState.data?.embedId}-${reloadNonce}`}
                streamInfo={rumbleStreamInfo}
                videoRef={nativeVideoRef}
                resumeTimeRef={resumeTimeRef}
                title={currentServer.name || `${title} Episode ${episodeNumber || ""}`}
                usingProxySegments={true}
                onFatalError={() => setRumbleMode("embed")}
                onEnded={() => {
                  if (autoplayNext && nextEpUrl) window.location.href = nextEpUrl;
                }}
              />
            ) : rumbleMode === "embed" && embedSrc ? (
              <iframe
                ref={iframeRef}
                key={`rumble-embed-${embedSrc}-${reloadNonce}`}
                src={embedSrc}
                title={currentServer.name || `${siteName} Video Player`}
                className="h-full w-full border-0"
                sandbox={IFRAME_SANDBOX}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                allowFullScreen
              />
            ) : rumbleState.loading ? (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-4 text-center">
                <div className="h-9 w-9 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
                <p className="text-xs font-bold text-zinc-200">Loading Rumble HD stream…</p>
              </div>
            ) : embedSrc ? (
              <iframe
                ref={iframeRef}
                key={`rumble-fallback-${embedSrc}-${reloadNonce}`}
                src={embedSrc}
                title={currentServer.name || `${siteName} Video Player`}
                className="h-full w-full border-0"
                sandbox={IFRAME_SANDBOX}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                allowFullScreen
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-6 text-center">
                <p className="text-sm font-bold text-white">Could not load Rumble embed automatically.</p>
                <a
                  href={currentSrc}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white hover:bg-orange-500 transition"
                >
                  ▶ Open Video on Rumble
                </a>
              </div>
            )
          ) : isOdyseeServer ? (
            odyseeMode === "direct" && odyseeStreamInfo ? (
              <NativeStreamVideo
                qualityHost={qualityHost}
                key={`odysee-direct-${odyseeState.data?.claimId || currentSrc}-${reloadNonce}`}
                streamInfo={odyseeStreamInfo}
                videoRef={nativeVideoRef}
                resumeTimeRef={resumeTimeRef}
                title={currentServer.name || `${title} Episode ${episodeNumber || ""}`}
                usingProxySegments={true}
                onFatalError={() => setOdyseeMode("embed")}
                onEnded={() => {
                  if (autoplayNext && nextEpUrl) window.location.href = nextEpUrl;
                }}
              />
            ) : odyseeState.loading ? (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-4 text-center">
                <div className="h-9 w-9 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
                <p className="text-xs font-bold text-zinc-200">
                  Connecting Odysee Direct HD stream…
                </p>
                <button
                  type="button"
                  onClick={() => setOdyseeMode("embed")}
                  className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1 text-[11px] font-semibold text-zinc-300 hover:border-orange-500 hover:text-white transition"
                >
                  Switch to Odysee Embed
                </button>
              </div>
            ) : odyseeState.data?.found === false ? (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-6 text-center">
                <span className="text-3xl">⚠️</span>
                <p className="text-sm font-bold text-white">
                  This Odysee mirror was removed or unpublished by the uploader.
                </p>
                <p className="text-xs text-zinc-400 max-w-md">
                  Select another server in the <strong className="text-orange-400">Server</strong> dropdown below (e.g. Dailymotion, Rumble, or Ok.ru) for instant playback!
                </p>
                {servers.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setActiveIndex((prev) => (prev + 1) % servers.length)}
                    className="rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white hover:bg-orange-500 transition shadow"
                  >
                    ▶ Switch to Next Working Server
                  </button>
                )}
              </div>
            ) : embedSrc ? (
              <iframe
                ref={iframeRef}
                key={`odysee-embed-${embedSrc}-${reloadNonce}`}
                src={embedSrc}
                title={currentServer.name || `${siteName} Video Player`}
                className="h-full w-full border-0"
                sandbox={IFRAME_SANDBOX}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                allowFullScreen
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-6 text-center">
                <p className="text-sm font-bold text-white">Could not load Odysee video automatically.</p>
                <a
                  href={currentSrc}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white hover:bg-orange-500 transition"
                >
                  ▶ Open Video on Odysee
                </a>
              </div>
            )
          ) : isJwServer ? (
            jwMode === "direct" && jwStreamInfo ? (
              <NativeStreamVideo
                qualityHost={qualityHost}
                key={`jw-direct-${jwMediaId}-${reloadNonce}`}
                streamInfo={jwStreamInfo}
                videoRef={nativeVideoRef}
                resumeTimeRef={resumeTimeRef}
                title={currentServer.name || `${title} Episode ${episodeNumber || ""}`}
                usingProxySegments={false}
                onFatalError={() => setJwMode("embed")}
                onEnded={() => {
                  if (autoplayNext && nextEpUrl) window.location.href = nextEpUrl;
                }}
              />
            ) : jwMode === "embed" && embedSrc ? (
              <iframe
                ref={iframeRef}
                key={`jw-embed-${embedSrc}-${reloadNonce}`}
                src={embedSrc}
                title={currentServer.name || `${siteName} Video Player`}
                className="h-full w-full border-0"
                referrerPolicy="origin"
                sandbox={IFRAME_SANDBOX}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                allowFullScreen
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-4 text-center">
                <div className="h-9 w-9 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
                <p className="text-xs font-bold text-zinc-200">Connecting clean HD stream…</p>
              </div>
            )
          ) : isDmServer && dmMode === "direct" ? (
            dmDirectState.streamInfo ? (
              <NativeStreamVideo
                qualityHost={qualityHost}
                key={`${dmId}-${reloadNonce}`}
                streamInfo={dmDirectState.streamInfo}
                videoRef={nativeVideoRef}
                resumeTimeRef={resumeTimeRef}
                title={currentServer.name || `${title} Episode ${episodeNumber || ""}`}
                usingProxySegments={useProxySegments}
                onRequestProxySegments={() => setUseProxySegments(true)}
                onRefreshStream={handleMidStreamRefresh}
                onFatalError={() => setDmMode("embed")}
                onEnded={() => {
                  if (autoplayNext && nextEpUrl) window.location.href = nextEpUrl;
                }}
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-4 text-center">
                <div className="h-9 w-9 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
                <p className="text-xs font-bold text-zinc-200">
                  {dmDirectState.error
                    ? "Retrying through our own proxy…"
                    : "Connecting direct HD stream via proxy…"}
                </p>
                {dmDirectState.error && (
                  <p className="max-w-[85%] text-[11px] leading-relaxed text-zinc-400">
                    {dmDirectState.error}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => setDmMode("embed")}
                  className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1 text-[11px] font-semibold text-zinc-300 hover:border-orange-500 hover:text-white transition"
                >
                  Switch to Studio Player
                </button>
              </div>
            )
          ) : (
            <div className="relative h-full w-full bg-black">
              <iframe
                ref={iframeRef}
                key={`${embedSrc}-${reloadNonce}`}
                src={embedSrc}
                title={currentServer.name || `${siteName} Video Player`}
                className="h-full w-full border-0"
                referrerPolicy="origin"
                sandbox={IFRAME_SANDBOX}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen; storage-access"
                allowFullScreen
                onLoad={() => {
                  // A relayed page that loaded proves the proxy route works.
                  if (isGenericEmbed && embedRelay === "relayed" && embedSrc.startsWith("/api/player/embed")) {
                    setEmbedNote("Playing through our proxy.");
                    writeEmbedMemory(embedMemKey, embedSrc);
                  }
                  setEmbedReloadKind("");
                }}
              />
              {/* A player that answers "content is blocked" gives the iframe no
                  error we can read, so the fix is offered instead of guessed. */}
              {isGenericEmbed && embedRelay === "direct" && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center pb-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEmbedRelay("relayed");
                      setEmbedNote("Opening this player through our proxy…");
                    }}
                    className="pointer-events-auto rounded-full border border-zinc-700 bg-zinc-900/95 px-3 py-1 text-[10px] font-semibold text-zinc-300 opacity-70 shadow transition hover:border-orange-500 hover:text-white hover:opacity-100"
                    title="If this player says the content is blocked, carry it through our proxy"
                  >
                    {embedProbing ? "Checking this player…" : "Player says blocked? Play it through our proxy"}
                  </button>
                </div>
              )}
            </div>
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

      {/* MEGA needs its key + an embed URL: explain a failure instead of a black box */}
      {isMegaServer && megaMissingKey && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-amber-700/60 bg-amber-950/40 px-4 py-3 text-[12px] text-amber-200">
          <span className="font-bold">MEGA link is incomplete.</span>
          <span className="text-amber-300/90">
            This link has no decryption key, so MEGA answers “Content not found”. Use the full share
            link (<code className="text-amber-100">mega.nz/file/…#KEY</code>) — it is converted to an
            embed link automatically.
          </span>
          {embedSrc && (
            <a
              href={embedSrc}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto rounded-lg border border-amber-600/60 px-3 py-1 font-bold text-amber-100 hover:bg-amber-900/40"
            >
              Open on MEGA ↗
            </a>
          )}
        </div>
      )}

      {/* What the relay is doing, in plain words (no silent failures) */}
      {isGenericEmbed && (embedNote || embedRelay === "relayed") && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-sky-800/60 bg-sky-950/30 px-4 py-2.5 text-[12px] text-sky-200">
          <span className="font-bold">{embedRelay === "relayed" ? "🛰️ Proxy relay" : "ℹ️ Player"}</span>
          <span className="text-sky-300/90">
            {embedNote ||
              "This player is carried through our own server, so a block on your network cannot stop it."}
          </span>
          <button
            type="button"
            onClick={() => {
              if (embedRelay === "relayed") {
                setEmbedRelay("direct");
                setEmbedNote("");
                try {
                  const all = readEmbedMemory();
                  delete all[embedMemKey];
                  sessionStorage.setItem("donghua_embed_v1", JSON.stringify(all));
                } catch {}
              } else {
                setEmbedRelay("relayed");
              }
            }}
            className="ml-auto rounded-lg border border-sky-700/60 px-3 py-1 font-bold text-sky-100 hover:bg-sky-900/50"
          >
            {embedRelay === "relayed" ? "Try the direct player" : "Relay again"}
          </button>
        </div>
      )}

      {/* Player Toolbar: Server Select Dropdown & Interactive Controls */}
      <div className="flex flex-col gap-3 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 lg:flex-row lg:items-center lg:justify-between shadow-lg">
        {/* Clean single Server Select Dropdown (no duplicate outer server buttons) */}
        <div className="flex flex-wrap items-center gap-2">
          {servers.length > 0 && (
            <div className="relative flex items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                Server:
              </span>
              <select
                aria-label="Select Video Server"
                value={activeIndex}
                onChange={(e) => setActiveIndex(Number(e.target.value))}
                className="rounded-xl border border-orange-500/40 bg-zinc-900 px-3.5 py-2 pr-8 text-xs font-bold text-white shadow focus:border-orange-500 focus:outline-none cursor-pointer"
              >
                {servers.map((server, idx) => (
                  <option key={idx} value={idx} className="bg-zinc-900 text-white">
                    {server.name || `Server ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Dailymotion Studio Player <-> Proxy HLS Toggle */}
          {isDmServer && (
            <button
              type="button"
              onClick={() => setDmMode((m) => (m === "embed" ? "direct" : "embed"))}
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition ${
                dmMode === "direct"
                  ? "border-orange-500/60 bg-orange-950/50 text-orange-300 hover:bg-orange-900/50"
                  : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-orange-500 hover:text-white"
              }`}
              title="Switch between Official Studio Player and Proxy Direct HLS"
            >
              {dmMode === "direct" ? "🎬 Studio Player" : "⚡ Own Player (Volume + Fullscreen)"}
            </button>
          )}

          {/* Rumble Direct HD <-> Official Rumble Embed Toggle */}
          {isRumbleServer && rumbleState.data?.embedUrl && rumbleStreamInfo && (
            <button
              type="button"
              onClick={() => setRumbleMode((m) => (m === "direct" ? "embed" : "direct"))}
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition ${
                rumbleMode === "direct"
                  ? "border-emerald-600/60 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/50"
                  : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-orange-500 hover:text-white"
              }`}
              title="Switch between Direct Ad-Free MP4/HLS Player and Official Rumble Embed"
            >
              {rumbleMode === "direct" ? "⚡ Direct HD" : "🌐 Rumble Embed"}
            </button>
          )}

          {/* OK.ru Direct HD (ISP Bypass) <-> OK.ru Embed Toggle */}
          {isOkruServer && okruStreamInfo && (
            <button
              type="button"
              onClick={() => setOkruMode((m) => (m === "direct" ? "embed" : "direct"))}
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition ${
                okruMode === "direct"
                  ? "border-emerald-600/60 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/50"
                  : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-orange-500 hover:text-white"
              }`}
              title="Switch between Same-Origin Direct HD Stream (bypasses ISP connection resets) and OK.ru Embed"
            >
              {okruMode === "direct" ? "⚡ Direct HD (ISP Bypass)" : "🌐 OK.ru Embed"}
            </button>
          )}

          {/* Odysee Direct HD <-> Odysee Embed Toggle */}
          {isOdyseeServer && odyseeStreamInfo && (
            <button
              type="button"
              onClick={() => setOdyseeMode((m) => (m === "direct" ? "embed" : "direct"))}
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition ${
                odyseeMode === "direct"
                  ? "border-emerald-600/60 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/50"
                  : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-orange-500 hover:text-white"
              }`}
              title="Switch between Direct Ad-Free Odysee CDN Stream and Odysee Embed"
            >
              {odyseeMode === "direct" ? "⚡ Direct HD" : "🌐 Odysee Embed"}
            </button>
          )}
        </div>

        {/* Action Controls: Quality, Reload, Fullscreen, Autoplay, MiniPlayer, Share, MyList, Report */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Quality selector target (filled by NativeStreamVideo via portal). The
              player itself stays overlay-free so the native speaker/fullscreen
              controls are never covered. */}
          <div ref={setQualityHost} className="contents" />

          {/* Reload Stream */}
          <button
            onClick={handleRefreshPlayer}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 hover:text-white transition"
            title="Reload video stream"
          >
            <span>↻</span>
            <span>Reload</span>
          </button>

          {/* Fullscreen / Landscape */}
          <button
            onClick={handleToggleFullscreen}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 hover:text-white transition"
            title={isFullscreen ? "Exit fullscreen" : "Fill the screen with the player (landscape)"}
          >
            <span>{isFullscreen ? "⤡" : "⛶"}</span>
            <span>{isFullscreen ? "Exit" : "Fullscreen"}</span>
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
              Thank you for helping us maintain high streaming quality for {siteName}.
            </p>

            {reportSuccess ? (
              <div className="rounded-lg bg-emerald-950/80 border border-emerald-800 p-4 text-center text-xs text-emerald-300 font-semibold">
                ✓ Report sent to the team! It will be checked and the stream replaced.
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-zinc-300">
                  Target: <strong>{title}</strong> {episodeNumber ? `(Ep ${episodeNumber})` : ""}
                  {currentServer?.name ? <span className="text-zinc-500"> · {currentServer.name}</span> : null}
                </p>
                <div className="space-y-1.5">
                  {["Video not loading / Black screen", "Wrong episode or audio out of sync", "Low quality or stuttering", "Subtitles missing or wrong"].map((reason) => (
                    <button
                      key={reason}
                      type="button"
                      disabled={reportBusy}
                      onClick={() => submitReport(reason)}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 text-left text-xs font-semibold text-zinc-200 hover:border-orange-500 hover:bg-zinc-800 transition disabled:opacity-50"
                    >
                      {reason}
                    </button>
                  ))}
                </div>

                <div className="space-y-1.5">
                  <textarea
                    value={reportNote}
                    onChange={(e) => setReportNote(e.target.value)}
                    maxLength={600}
                    rows={2}
                    placeholder={`Something else? Describe it here (optional) — this goes straight to the admin.`}
                    className="w-full resize-none rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 text-xs text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-orange-500"
                  />
                  <button
                    type="button"
                    disabled={reportBusy || !reportNote.trim()}
                    onClick={() => submitReport("Other issue")}
                    className="w-full rounded-lg bg-orange-600 p-2.5 text-xs font-bold text-white transition hover:bg-orange-500 disabled:opacity-40"
                  >
                    {reportBusy ? "Sending…" : "Send description"}
                  </button>
                </div>

                {reportError ? (
                  <p className="rounded-lg border border-red-900/60 bg-red-950/40 p-2 text-[11px] font-semibold text-red-300">
                    {reportError}
                  </p>
                ) : null}
              </div>
            )}

            <div className="mt-5 flex justify-end">
              <button
                onClick={() => {
                  setReportModal(false);
                  setReportNote("");
                  setReportError("");
                  setReportSuccess(false);
                }}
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
