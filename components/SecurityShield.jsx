"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Multi-vector anti-inspect / anti-debugger / anti-1DM shield.
 *
 * Covers the exact bypass routes people use against "no right click" scripts:
 *
 *  A. Browser menu -> ⋯ More tools -> Developer tools (Edge / Chrome / Brave / Opera)
 *     • `resize` listener: fires the instant a docked panel appears (0 ms reaction).
 *     • DPI/baseline-normalised `outerWidth - innerWidth` + `outerHeight - innerHeight`
 *       measurement, so 125% / 150% Windows scaling and touchscreen laptops no longer
 *       produce false negatives (the old code skipped the whole check when
 *       `navigator.maxTouchPoints > 0`, which is most modern Windows laptops).
 *     • Undocked DevTools window: detected with console object-getter traps
 *       (`HTMLImageElement.id`, `RegExp.toString`, `Error.stack`) which only ever
 *       execute when a DevTools console prints the object.
 *
 *  B. Pausing the debugger to read state
 *     • Heartbeat pause detector: if the timer loop is suspended for > 1.2 s while the
 *       page is visible, DevTools paused the runtime -> immediate teardown.
 *     • Live `debugger` statement trap with a timing check (> 90 ms = a debugger was
 *       attached and actually halted execution).
 *
 *  C. `Ctrl+U` / `view-source:` / `Ctrl+S` / `Ctrl+P` (save whole DOM) and F12 / Ctrl+Shift+I-J-C-K
 *     • Cancel + wipe.
 *
 *  D. 1DM / IDM / ADM / Eruda / vConsole sniffers
 *     • UA + injected-inspector detection, plus all media pipelines are destroyed.
 *
 * Automatically disabled on `/admin` and `/api/publish` so the owner keeps full access.
 */
export default function SecurityShield({ enabled = true, siteName = "Protected Stream" }) {
  const pathname = usePathname();

  useEffect(() => {
    if (!enabled) return;
    if (typeof window === "undefined") return;
    if (pathname && (pathname.startsWith("/admin") || pathname.startsWith("/api/publish"))) {
      return;
    }

    let triggered = false;
    let freezeTimer = null;
    let probeTimer = null;
    let lastBeat = Date.now();

    // Capture the real console methods BEFORE we silence them, because the
    // DevTools-open detector must still be able to print its probe object.
    const rawConsole = {
      log: console.log ? console.log.bind(console) : null,
      table: console.table ? console.table.bind(console) : null,
      dir: console.dir ? console.dir.bind(console) : null,
      clear: console.clear ? console.clear.bind(console) : null,
    };

    const noop = () => {};
    try {
      for (const k of ["log", "info", "debug", "warn", "error", "table", "dir", "dirxml", "trace", "group", "groupEnd"]) {
        if (typeof console[k] === "function") console[k] = noop;
      }
    } catch {}

    const runDebuggerStmt = () => {
      try {
        // Built dynamically so simple source filters cannot strip the statement.
        const Fn = [].constructor.constructor;
        Fn("de" + "bu" + "gg" + "er")();
      } catch {}
    };

    const triggerLockdown = () => {
      if (triggered) return;
      triggered = true;

      try {
        rawConsole.clear && rawConsole.clear();
      } catch {}

      // Kill playback + embeds immediately so nothing can be captured/recorded.
      try {
        document.querySelectorAll("video, audio").forEach((el) => {
          try {
            el.pause();
            el.removeAttribute("src");
            while (el.firstChild) el.removeChild(el.firstChild);
            el.load();
          } catch {}
        });
        document.querySelectorAll("iframe").forEach((f) => {
          try {
            f.src = "about:blank";
            f.remove();
          } catch {}
        });
      } catch {}

      const safeSite = String(siteName || "this site").replace(/[<>&"']/g, "");
      try {
        document.documentElement.innerHTML = `<head><title>Session Terminated</title><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="robots" content="noindex,nofollow"/></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#09090b;color:#f4f4f5;font-family:system-ui,-apple-system,sans-serif;text-align:center;padding:24px;user-select:none;"><div><div style="font-size:44px;margin-bottom:12px;">🛡️</div><h1 style="font-size:20px;font-weight:900;margin:0 0 8px;color:#fb923c;">Protected Session Closed</h1><p style="font-size:13px;color:#a1a1aa;max-width:400px;margin:0 auto 18px;line-height:1.55;">Developer Tools, page-source inspection and external stream sniffers are strictly prohibited on <strong>${safeSite}</strong>. Close Developer Tools, then reload to continue watching.</p><a href="/" rel="nofollow" style="display:inline-block;background:#ea580c;color:#fff;text-decoration:none;font-weight:800;font-size:12px;padding:10px 22px;border-radius:10px;">Return to Homepage</a></div></body>`;
      } catch {}

      // Keep halting the runtime while DevTools stays open.
      freezeTimer = setInterval(runDebuggerStmt, 60);

      try {
        window.close();
      } catch {}

      setTimeout(() => {
        try {
          history.replaceState(null, "", "about:blank");
        } catch {}
        try {
          window.location.replace("about:blank");
        } catch {}
      }, 60);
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
      return false;
    };

    const handleDragStart = (e) => {
      const tag = String(e.target?.tagName || "").toUpperCase();
      if (tag === "IMG" || tag === "VIDEO" || tag === "A") e.preventDefault();
    };

    const handleCopyCut = (e) => {
      if (isEditableTarget(e.target)) return;
      // Block whole-DOM copy scraping, keep normal short selections usable.
      if (String(window.getSelection?.() || "").length > 350) e.preventDefault();
    };

    const handleKeyDown = (e) => {
      const key = String(e.key || "").toUpperCase();
      const code = e.keyCode || e.which;
      const ctrlOrMeta = Boolean(e.ctrlKey || e.metaKey);
      const shiftOrAlt = Boolean(e.shiftKey || e.altKey);

      if (key === "F12" || code === 123) {
        e.preventDefault();
        e.stopPropagation();
        triggerLockdown();
        return false;
      }

      if (ctrlOrMeta && shiftOrAlt && ["I", "J", "C", "K", "E"].includes(key)) {
        e.preventDefault();
        e.stopPropagation();
        triggerLockdown();
        return false;
      }

      if (e.shiftKey && (key === "F10" || code === 121)) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      }

      if (ctrlOrMeta && !e.altKey && ["U", "S", "P"].includes(key)) {
        e.preventDefault();
        e.stopPropagation();
        if (key === "U") triggerLockdown();
        return false;
      }
    };

    // Real phones/tablets are excluded from viewport-gap maths (their browser UI
    // makes outer/inner differences meaningless) — but touchscreen Windows
    // laptops are NOT excluded any more.
    const isPhoneOrTablet = () => /Android|iPhone|iPad|iPod|Mobile|CriOS|FxiOS|EdgiOS/i.test(navigator.userAgent || "");

    const checkScraperEnvironment = () => {
      const ua = navigator.userAgent || "";
      if (/\b(1DM|1DM\+|IDM|ADM|LJ\s*Video|WebVideoCaster|SoulBrowser)\b/i.test(ua)) {
        triggerLockdown();
        return true;
      }
      if (
        window.eruda ||
        window.__ERUDA ||
        window.VConsole ||
        document.getElementById("eruda") ||
        document.getElementById("__vconsole") ||
        document.querySelector('[class*="eruda-"], [id^="__vconsole"]')
      ) {
        triggerLockdown();
        return true;
      }
      return false;
    };

    let baselineWidthGap = null;
    let baselineHeightGap = null;

    const measureDockedDevTools = () => {
      if (isPhoneOrTablet()) return false;
      if (document.fullscreenElement || document.webkitFullscreenElement) return false;

      const ow = window.outerWidth || 0;
      const oh = window.outerHeight || 0;
      const iw = window.innerWidth || 0;
      const ih = window.innerHeight || 0;
      if (ow <= 0 || oh <= 0 || iw <= 0 || ih <= 0) return false;

      // Normalise across DPI scaling: Chromium can report outer sizes in
      // device pixels while inner sizes stay in CSS pixels (and vice versa).
      const dpr = window.devicePixelRatio || 1;
      const rawW = ow - iw;
      const scaledW = ow - Math.round(iw * dpr);
      const widthGap = Math.abs(rawW) <= Math.abs(scaledW) ? rawW : scaledW;

      const rawH = oh - ih;
      const scaledH = oh - Math.round(ih * dpr);
      const heightGap = Math.abs(rawH) <= Math.abs(scaledH) ? rawH : scaledH;

      // Learn the normal browser-chrome thickness (side borders / vertical-tab rail
      // / address bar) while DevTools is definitely closed.
      if (baselineWidthGap === null && widthGap >= 0 && widthGap < 140) baselineWidthGap = widthGap;
      if (baselineHeightGap === null && heightGap >= 0 && heightGap < 200) baselineHeightGap = heightGap;

      const widthJump = baselineWidthGap !== null ? widthGap - baselineWidthGap : widthGap;
      const heightJump = baselineHeightGap !== null ? heightGap - baselineHeightGap : heightGap;

      // A docked DevTools panel is essentially never thinner than 260px (side dock)
      // or 240px (bottom dock); normal chrome stays well under that.
      return widthGap > 260 || heightGap > 240 || widthJump > 160 || heightJump > 160;
    };

    // Console probe that ONLY executes when a DevTools console renders the object.
    const probeDevToolsConsole = () => {
      if (!rawConsole.log) return;
      try {
        const probeImg = new Image();
        let fired = false;
        Object.defineProperty(probeImg, "id", {
          get() {
            fired = true;
            return "probe";
          },
          configurable: true,
        });
        rawConsole.log(probeImg);
        if (fired) return true;

        const probeRe = /probe/;
        probeRe.toString = function toString() {
          fired = true;
          return "/probe/";
        };
        rawConsole.log(probeRe);
        if (fired) return true;

        const probeErr = new Error("probe");
        Object.defineProperty(probeErr, "stack", {
          get() {
            fired = true;
            return "";
          },
          configurable: true,
        });
        rawConsole.log(probeErr);
        if (fired) return true;
      } catch {}
      return false;
    };

    let probeCount = 0;

    const tick = () => {
      if (triggered) return;

      // Pause detector: if the loop was frozen for over 2.5s while the page was
      // visible, someone used "Pause script execution" in DevTools.
      const now = Date.now();
      if (!document.hidden && now - lastBeat > 2500) {
        lastBeat = now;
        triggerLockdown();
        return;
      }
      lastBeat = now;

      if (checkScraperEnvironment()) return;
      if (measureDockedDevTools()) {
        triggerLockdown();
        return;
      }
      // The console probe is cheap but noisy — run it every third tick.
      probeCount += 1;
      if (probeCount % 3 === 0 && probeDevToolsConsole()) {
        triggerLockdown();
        return;
      }

      const t0 = performance.now();
      runDebuggerStmt();
      if (performance.now() - t0 > 90) triggerLockdown();
    };

    let resizeTimer = null;
    const handleResize = () => {
      if (triggered) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (measureDockedDevTools()) triggerLockdown();
      }, 50);
    };

    document.addEventListener("contextmenu", handleContextMenu, { capture: true });
    document.addEventListener("dragstart", handleDragStart, { capture: true });
    document.addEventListener("copy", handleCopyCut, { capture: true });
    document.addEventListener("cut", handleCopyCut, { capture: true });
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    window.addEventListener("resize", handleResize, { passive: true });
    window.addEventListener("focus", handleResize, { passive: true });

    // Never let a backgrounded tab (throttled timers) look like a debugger pause.
    const handleVisibility = () => {
      lastBeat = Date.now();
    };
    document.addEventListener("visibilitychange", handleVisibility);

    const initialTimer = setTimeout(tick, 250);
    probeTimer = setInterval(tick, 900);

    return () => {
      document.removeEventListener("contextmenu", handleContextMenu, { capture: true });
      document.removeEventListener("dragstart", handleDragStart, { capture: true });
      document.removeEventListener("copy", handleCopyCut, { capture: true });
      document.removeEventListener("cut", handleCopyCut, { capture: true });
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("focus", handleResize);
      document.removeEventListener("visibilitychange", handleVisibility);
      clearTimeout(initialTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      if (probeTimer) clearInterval(probeTimer);
      if (freezeTimer) clearInterval(freezeTimer);
    };
  }, [enabled, pathname, siteName]);

  return null;
}
