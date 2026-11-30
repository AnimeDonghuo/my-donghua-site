"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Client-side Anti-Inspect, Anti-Source-Theft & Runtime Security Shield.
 *
 * Protections enforced on public pages (automatically bypassed on `/admin` & `/api/publish`
 * so the site owner can always manage/test freely):
 *  1. Blocks Right-Click Context Menu (`contextmenu`) & image/video dragging (`dragstart`).
 *  2. Blocks ALL DevTools / View-Source / Save-Page keyboard shortcuts on Windows, Linux & Mac:
 *     - `F12`
 *     - `Ctrl+Shift+I` / `Cmd+Option+I` (Inspect)
 *     - `Ctrl+Shift+J` / `Cmd+Option+J` (Console)
 *     - `Ctrl+Shift+C` / `Cmd+Option+C` (Element Picker)
 *     - `Ctrl+Shift+K` / `Cmd+Option+K` (Firefox Console)
 *     - `Ctrl+U` / `Cmd+Option+U` (View Page Source)
 *     - `Ctrl+S` / `Cmd+S` (Save Webpage Complete)
 *  3. Detects docked OR undocked DevTools / Inspect Mode (`outerWidth - innerWidth` /
 *     `outerHeight - innerHeight` on desktop + debugger timing trap) and immediately
 *     shuts down active streams, wipes the DOM, and closes/redirects the page to `about:blank`!
 */
export default function SecurityShield({ enabled = true, siteName = "Protected Stream" }) {
  const pathname = usePathname();

  useEffect(() => {
    if (!enabled) return;
    if (typeof window === "undefined") return;

    // Never lock out the Admin Panel or Interactive Publishing Docs
    if (pathname && (pathname.startsWith("/admin") || pathname.startsWith("/api/publish"))) {
      return;
    }

    let triggered = false;

    const triggerLockdown = () => {
      if (triggered) return;
      triggered = true;

      try {
        // Immediately stop any active <video> / <iframe> streams so nothing can be captured
        document.querySelectorAll("video").forEach((v) => {
          try {
            v.pause();
            v.removeAttribute("src");
            v.load();
          } catch {}
        });
        document.querySelectorAll("iframe").forEach((f) => {
          try {
            f.src = "about:blank";
          } catch {}
        });
      } catch {}

      try {
        document.documentElement.innerHTML = `<head><title>Access Terminated</title><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#09090b;color:#f4f4f5;font-family:system-ui,-apple-system,sans-serif;text-align:center;padding:24px;"><div><div style="font-size:42px;margin-bottom:12px;">🛡️</div><h1 style="font-size:20px;font-weight:900;margin:0 0 8px;color:#fb923c;">Security Protection Triggered</h1><p style="font-size:13px;color:#a1a1aa;max-width:380px;margin:0 auto 18px;line-height:1.5;">Developer Tools / Inspect Mode is disabled on <strong>${String(
          siteName || "this site"
        ).replace(/[<>&"]/g, "")}</strong> to protect streaming servers. Close Developer Tools and reload to continue watching.</p><a href="/" style="display:inline-block;background:#ea580c;color:#fff;text-decoration:none;font-weight:800;font-size:12px;padding:10px 20px;border-radius:10px;">Reload Homepage</a></div></body>`;
      } catch {}

      try {
        window.close();
      } catch {}

      setTimeout(() => {
        try {
          window.location.replace("about:blank");
        } catch {}
      }, 150);
    };

    const isEditableTarget = (el) => {
      if (!el || typeof el !== "object") return false;
      const tag = String(el.tagName || "").toUpperCase();
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
    };

    const handleContextMenu = (e) => {
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      return false;
    };

    const handleDragStart = (e) => {
      const tag = String(e.target?.tagName || "").toUpperCase();
      if (tag === "IMG" || tag === "VIDEO" || tag === "A") {
        e.preventDefault();
      }
    };

    const handleKeyDown = (e) => {
      const key = String(e.key || "").toUpperCase();
      const code = e.keyCode || e.which;
      const ctrlOrMeta = Boolean(e.ctrlKey || e.metaKey);
      const shiftOrAlt = Boolean(e.shiftKey || e.altKey);

      // F12
      if (key === "F12" || code === 123) {
        e.preventDefault();
        e.stopPropagation();
        triggerLockdown();
        return false;
      }

      // Ctrl/Cmd + Shift/Option + I / J / C / K (Inspect, Console, Element Picker)
      if (ctrlOrMeta && shiftOrAlt && ["I", "J", "C", "K"].includes(key)) {
        e.preventDefault();
        e.stopPropagation();
        triggerLockdown();
        return false;
      }

      // Ctrl/Cmd + U (View Page Source) or Ctrl/Cmd + S (Save Page)
      if (ctrlOrMeta && !e.altKey && (key === "U" || key === "S")) {
        e.preventDefault();
        e.stopPropagation();
        if (key === "U") triggerLockdown();
        return false;
      }
    };

    // Detect Mobile / Touch / WebView / Fullscreen so Android APK & browser zoom NEVER false-positive!
    const isMobileOrTouch = () => {
      return (
        "ontouchstart" in window ||
        navigator.maxTouchPoints > 0 ||
        /Android|iPhone|iPad|iPod|Mobile|wv/i.test(navigator.userAgent || "")
      );
    };

    let consecutiveDockHits = 0;

    const checkDevToolsOpen = () => {
      if (triggered || document.hidden) return;
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        consecutiveDockHits = 0;
        return;
      }

      // 1. Desktop Docked DevTools size delta check (requires 2 consecutive hits to ignore window-snap animation)
      if (!isMobileOrTouch() && window.outerWidth > 0 && window.outerHeight > 0) {
        const zoom = window.devicePixelRatio || 1;
        // Only check outer/inner delta at standard desktop zoom levels (0.85x - 1.35x) to avoid browser zoom false-positives
        if (zoom >= 0.85 && zoom <= 1.35) {
          const widthGap = window.outerWidth - window.innerWidth;
          const heightGap = window.outerHeight - window.innerHeight;
          if (widthGap > 220 || heightGap > 240) {
            consecutiveDockHits += 1;
            if (consecutiveDockHits >= 2) {
              triggerLockdown();
              return;
            }
          } else {
            consecutiveDockHits = 0;
          }
        }
      }

      // 2. Undocked DevTools / Active Debugger pause check
      const t0 = performance.now();
      // eslint-disable-next-line no-debugger
      Function("debugger")();
      const elapsed = performance.now() - t0;
      if (elapsed > 140) {
        triggerLockdown();
      }
    };

    document.addEventListener("contextmenu", handleContextMenu, { capture: true });
    document.addEventListener("dragstart", handleDragStart, { capture: true });
    window.addEventListener("keydown", handleKeyDown, { capture: true });

    const intervalId = setInterval(checkDevToolsOpen, 1500);

    return () => {
      document.removeEventListener("contextmenu", handleContextMenu, { capture: true });
      document.removeEventListener("dragstart", handleDragStart, { capture: true });
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
      clearInterval(intervalId);
    };
  }, [enabled, pathname, siteName]);

  return null;
}
