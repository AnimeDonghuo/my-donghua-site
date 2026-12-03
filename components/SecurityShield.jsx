"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Anti-inspect / anti-debugger / anti-1DM shield — BLANK-SCREEN EDITION.
 *
 * Every inspect path is hard-blocked the instant it is used: F12, Ctrl+Shift+I/J/C/K,
 * Ctrl+U (view-source), Ctrl+S, Ctrl+P, right-click, browser-menu DevTools
 * (⋯ → More tools → Developer tools, docked OR undocked), the drawer device toolbar
 * and the debugger's pause button.
 *
 * On trigger the page is torn down completely (blank screen + `about:blank`)
 * so there is nothing left to inspect, screenshot or copy. This is deliberately
 * destructive — the detection rules below are tuned so that only a real
 * DevTools / view-source attempt can ever reach it:
 *
 *   1. Explicit shortcuts (F12, Ctrl+Shift+I/J/C/K, Ctrl+U) block instantly.
 *   2. Detection is tuned to never fire on normal browsing:
 *      • 1.2–1.5s grace after mount (hydration only)
 *      • a docked panel (≥300px change) blocks instantly on the `resize` event
 *      • undocked panels need 2 consecutive confirmations (~2s)
 *      • huge viewport thresholds so DPI scaling, touchscreens, Edge vertical
 *        tabs, bookmark bars and scrollbars can never trigger it
 *      • pause detector only on desktop, needs a 4s freeze
 *   3. The owner can always recover with `?shield=off` (remembered for 24h),
 *      and `/admin` is never shielded.
 *
 * Detection layers:
 *   • `resize` + viewport gap maths → docked DevTools (incl. Edge ⋯ More tools)
 *   • console getter probes → undocked DevTools window
 *   • `debugger` timing + heartbeat freeze → paused debugger
 *   • F12 / Ctrl+Shift+I-J-C-K / Ctrl+U-S-P / right-click / deep-copy blocking
 *   • 1DM / IDM / ADM / Eruda / vConsole detection
 */
export default function SecurityShield({ enabled = true, siteName = "Protected Stream" }) {
  const pathname = usePathname();

  useEffect(() => {
    if (!enabled) return;
    if (typeof window === "undefined") return;
    if (pathname && (pathname.startsWith("/admin") || pathname.startsWith("/api/publish"))) return;

    // ---------- owner escape hatches ----------
    const SAFE_KEY = "shield-safe-mode-until";
    let safeUntil = 0;
    try {
      safeUntil = Number(localStorage.getItem(SAFE_KEY) || 0);
    } catch {}

    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("shield") === "off") {
        localStorage.setItem(SAFE_KEY, String(Date.now() + 24 * 60 * 60 * 1000));
        safeUntil = Date.now() + 24 * 60 * 60 * 1000;
        params.delete("shield");
        const qs = params.toString();
        history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`);
      } else if (params.get("shield") === "on") {
        localStorage.removeItem(SAFE_KEY);
        safeUntil = 0;
      }
    } catch {}

    if (safeUntil > Date.now()) return;

    // ---------- shared state ----------
    let triggered = false;
    let strikes = 0;
    let probeTimer = null;
    let wall = null; // retained for cleanup only (no overlay is rendered any more)
    let freezeTimer = null;
    let probeCount = 0;
    const mountedAt = Date.now();
    let lastBeat = Date.now();
    let pageSettledAt = 0;

    const rawConsole = {
      log: console.log ? console.log.bind(console) : null,
      clear: console.clear ? console.clear.bind(console) : null,
    };

    const noop = () => {};
    try {
      for (const k of ["log", "info", "debug", "warn", "table", "dir", "dirxml", "trace", "group", "groupEnd"]) {
        if (typeof console[k] === "function") console[k] = noop;
      }
    } catch {}

    const runDebuggerStmt = () => {
      try {
        const Fn = [].constructor.constructor;
        Fn("de" + "bu" + "gg" + "er")();
      } catch {}
    };

    const isPhoneOrTablet = () =>
      /Android|iPhone|iPad|iPod|Mobile|CriOS|FxiOS|EdgiOS|SamsungBrowser/i.test(navigator.userAgent || "");

    /**
     * Destroys the page (blank screen) — the strongest block. Only reached from
     * real DevTools / view-source signals, never from normal navigation.
     */
    const triggerLockdown = (reason = "devtools") => {
      if (triggered) return;
      triggered = true;

      try {
        rawConsole.clear && rawConsole.clear();
      } catch {}

      // Stop playback so nothing can be screen-captured or sniffed.
      try {
        document.querySelectorAll("video, audio").forEach((el) => {
          try {
            el.pause();
          } catch {}
        });
      } catch {}

      if (wall && wall.parentNode) wall.parentNode.removeChild(wall);

      try {
        sessionStorage.setItem("shield_reason", String(reason));
      } catch {}

      // HARD TEARDOWN (the "blank screen" behaviour):
      //   1. destroy every node in the document so there is nothing left to inspect
      //   2. replace the tab with `about:blank` so Back/DevTools show an empty page
      //   3. keep firing `debugger` so an attached debugger stays frozen
      // This is irreversible without reloading — exactly the intent.
      if (freezeTimer) clearInterval(freezeTimer);
      freezeTimer = setInterval(runDebuggerStmt, 120);

      try {
        document.documentElement.innerHTML =
          '<head><title>Blocked</title><meta name="robots" content="noindex,nofollow"/><style>html,body{margin:0;padding:0;background:#000;overflow:hidden;height:100%}</style></head><body></body>';
      } catch {}

      try {
        while (document.body && document.body.firstChild) {
          document.body.removeChild(document.body.firstChild);
        }
      } catch {}

      // "Close the site for that person":
      //   1. try to really close the tab/window (works for script-opened tabs, PWA
      //      standalone windows and TWA/WebView hosts)
      //   2. otherwise blank the tab so the site is gone and there is nothing to inspect
      try {
        window.open("", "_self");
        window.close();
      } catch {}

      setTimeout(() => {
        try {
          history.replaceState(null, "", "about:blank");
        } catch {}
        try {
          window.location.replace("about:blank");
        } catch {}
      }, 40);

    };

    const isEditableTarget = (el) => {
      if (!el || typeof el !== "object") return false;
      const tag = String(el.tagName || "").toUpperCase();
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
    };

    const handleContextMenu = (e) => {
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
    };

    const handleDragStart = (e) => {
      const tag = String(e.target?.tagName || "").toUpperCase();
      if (tag === "IMG" || tag === "VIDEO" || tag === "A") e.preventDefault();
    };

    const handleCopyCut = (e) => {
      if (isEditableTarget(e.target)) return;
      if (String(window.getSelection?.() || "").length > 350) e.preventDefault();
    };

    // Explicit user shortcuts: instant block (no false-positive risk).
    const handleKeyDown = (e) => {
      if (triggered) return;
      const key = String(e.key || "").toUpperCase();
      const code = e.keyCode || e.which;
      const ctrlOrMeta = Boolean(e.ctrlKey || e.metaKey);
      const shiftOrAlt = Boolean(e.shiftKey || e.altKey);

      if (key === "F12" || code === 123) {
        e.preventDefault();
        e.stopPropagation();
        triggerLockdown("F12");
        return;
      }
      if (ctrlOrMeta && shiftOrAlt && ["I", "J", "C", "K", "E"].includes(key)) {
        e.preventDefault();
        e.stopPropagation();
        triggerLockdown("shortcut");
        return;
      }
      if (ctrlOrMeta && !e.altKey && ["U", "S", "P"].includes(key)) {
        e.preventDefault();
        e.stopPropagation();
        if (key === "U") triggerLockdown("view-source");
        return;
      }
      if (e.shiftKey && (key === "F10" || code === 121)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const checkScraperEnvironment = () => {
      const ua = navigator.userAgent || "";
      if (/\b(1DM|1DM\+|IDM|ADM|LJ\s*Video|WebVideoCaster|SoulBrowser)\b/i.test(ua)) {
        triggerLockdown("downloader-browser");
        return true;
      }
      if (
        window.eruda ||
        window.__ERUDA ||
        window.VConsole ||
        document.getElementById("eruda") ||
        document.getElementById("__vconsole")
      ) {
        triggerLockdown("injected-inspector");
        return true;
      }
      return false;
    };

    let baselineWidthGap = null;
    let baselineHeightGap = null;

    /**
     * Docked DevTools detection.
     * Thresholds are intentionally huge (≥300px), because a real docked panel is
     * 400px+ on desktop. Anything smaller is browser chrome (sidebars, bookmark
     * bars, scrollbars, DPI rounding) and must NOT be treated as DevTools.
     */
    const measureDockedDevTools = () => {
      if (isPhoneOrTablet()) return false;
      if (document.fullscreenElement || document.webkitFullscreenElement) return false;

      const ow = window.outerWidth || 0;
      const oh = window.outerHeight || 0;
      const iw = window.innerWidth || 0;
      const ih = window.innerHeight || 0;
      if (ow <= 0 || oh <= 0 || iw <= 0 || ih <= 0) return false;

      const dpr = window.devicePixelRatio || 1;
      const rawW = ow - iw;
      const scaledW = ow - Math.round(iw * dpr);
      const widthGap = Math.abs(rawW) <= Math.abs(scaledW) ? rawW : scaledW;

      const rawH = oh - ih;
      const scaledH = oh - Math.round(ih * dpr);
      const heightGap = Math.abs(rawH) <= Math.abs(scaledH) ? rawH : scaledH;

      // Learn "normal browser chrome" once, only from clearly-sane values.
      if (baselineWidthGap === null && widthGap >= 0 && widthGap < 180) baselineWidthGap = widthGap;
      if (baselineHeightGap === null && heightGap >= 0 && heightGap < 260) baselineHeightGap = heightGap;

      const widthJump = baselineWidthGap !== null ? widthGap - baselineWidthGap : 0;
      const heightJump = baselineHeightGap !== null ? heightGap - baselineHeightGap : 0;

      return widthGap > 340 || heightGap > 320 || widthJump > 260 || heightJump > 260;
    };

    /** Console-only object getters: execute only when a DevTools console prints them. */
    const probeDevToolsConsole = () => {
      if (!rawConsole.log) return false;
      try {
        let fired = false;
        const img = document.createElement("img");
        Object.defineProperty(img, "id", {
          get() {
            fired = true;
            return "p";
          },
          configurable: true,
        });
        rawConsole.log(img);
        if (fired) return true;

        const re = /p/;
        re.toString = function toString() {
          fired = true;
          return "/p/";
        };
        rawConsole.log(re);
        return fired;
      } catch {
        return false;
      }
    };

    const tick = () => {
      if (triggered) return;

      const now = Date.now();
      const visible = !document.hidden && document.visibilityState !== "hidden";

      // Heartbeat / pause detector (desktop only, 6s freeze, after the page settled).
      if (visible && !isPhoneOrTablet() && pageSettledAt && now - pageSettledAt > 3000 && now - lastBeat > 6000) {
        lastBeat = now;
        triggerLockdown("debugger-paused");
        return;
      }
      if (visible) lastBeat = now;

      // Short grace period: only long enough to let hydration finish, so a normal
      // visitor is never hit by a first-paint false positive.
      if (now - mountedAt < 1500) return;

      if (checkScraperEnvironment()) return;

      const docked = measureDockedDevTools();

      probeCount += 1;
      const consoleOpen = probeCount % 2 === 0 ? probeDevToolsConsole() : false;

      let t0 = 0;
      let dt = 0;
      if (!isPhoneOrTablet()) {
        t0 = performance.now();
        runDebuggerStmt();
        dt = performance.now() - t0;
      }

      const debuggerHalted = dt > 200;

      if (docked || consoleOpen || debuggerHalted) {
        strikes += 1;
        // Two consecutive confirmations (~1s) is enough: DevTools never "blinks".
        if (strikes >= 2) {
          triggerLockdown(consoleOpen ? "console-open" : debuggerHalted ? "debugger-halt" : "docked-devtools");
        }
      } else {
        strikes = 0;
      }
    };

    let resizeTimer = null;
    const handleResize = () => {
      if (triggered || Date.now() - mountedAt < 1200) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        // A docked panel always fires this instantly (≥300px change), so block
        // immediately — this is the same "hard block" as the old behaviour, but
        // without wiping the DOM or navigating to about:blank.
        if (measureDockedDevTools()) triggerLockdown("docked-devtools");
      }, 60);
    };

    document.addEventListener("contextmenu", handleContextMenu, { capture: true });
    document.addEventListener("dragstart", handleDragStart, { capture: true });
    document.addEventListener("copy", handleCopyCut, { capture: true });
    document.addEventListener("cut", handleCopyCut, { capture: true });
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    window.addEventListener("resize", handleResize, { passive: true });
    window.addEventListener("focus", handleResize, { passive: true });

    const handleVisibility = () => {
      lastBeat = Date.now();
    };
    document.addEventListener("visibilitychange", handleVisibility);

    const markSettled = () => {
      pageSettledAt = Date.now();
      lastBeat = Date.now();
    };
    if (document.readyState === "complete") markSettled();
    else window.addEventListener("load", markSettled, { once: true });

    const initialTimer = setTimeout(tick, 1200);
    probeTimer = setInterval(tick, 1000);

    return () => {
      document.removeEventListener("contextmenu", handleContextMenu, { capture: true });
      document.removeEventListener("dragstart", handleDragStart, { capture: true });
      document.removeEventListener("copy", handleCopyCut, { capture: true });
      document.removeEventListener("cut", handleCopyCut, { capture: true });
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("focus", handleResize);
      window.removeEventListener("load", markSettled);
      document.removeEventListener("visibilitychange", handleVisibility);
      clearTimeout(initialTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      if (probeTimer) clearInterval(probeTimer);
      if (freezeTimer) clearInterval(freezeTimer);
      if (wall && wall.parentNode) wall.parentNode.removeChild(wall);
    };
  }, [enabled, pathname, siteName]);

  return null;
}
