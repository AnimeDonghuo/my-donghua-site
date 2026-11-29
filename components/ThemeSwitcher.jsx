"use client";

import { useState, useEffect, useRef } from "react";

const STORAGE_KEY = "site-theme-mode"; // "dark" | "light" | "system"

function getSystemIsLight() {
  if (typeof window === "undefined") return false;
  return Boolean(window.matchMedia?.("(prefers-color-scheme: light)")?.matches);
}

export function applyThemeMode(mode = "dark") {
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  const effectiveLight = mode === "light" || (mode === "system" && getSystemIsLight());

  html.setAttribute("data-theme-mode", mode);
  if (effectiveLight) {
    html.classList.add("light-theme");
    html.classList.remove("dark");
    html.style.colorScheme = "light";
  } else {
    html.classList.remove("light-theme");
    html.classList.add("dark");
    html.style.colorScheme = "dark";
  }
}

const OPTIONS = [
  { id: "dark", label: "Black (Default)", short: "Black", icon: "🌙" },
  { id: "light", label: "White (Light)", short: "White", icon: "☀️" },
  { id: "system", label: "System Auto", short: "System", icon: "💻" },
];

export default function ThemeSwitcher({ mobileFullWidth = false }) {
  const [mode, setMode] = useState("dark");
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    let saved = "dark";
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored === "dark" || stored === "light" || stored === "system") {
        saved = stored;
      }
    } catch {}
    setMode(saved);
    applyThemeMode(saved);

    const mql = window.matchMedia?.("(prefers-color-scheme: light)");
    const handleSystemChange = () => {
      try {
        const current = localStorage.getItem(STORAGE_KEY) || "dark";
        if (current === "system") applyThemeMode("system");
      } catch {}
    };
    mql?.addEventListener?.("change", handleSystemChange);
    return () => mql?.removeEventListener?.("change", handleSystemChange);
  }, []);

  useEffect(() => {
    if (!open) return;
    function onOutside(e) {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("touchstart", onOutside);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("touchstart", onOutside);
    };
  }, [open]);

  function selectMode(nextMode) {
    setMode(nextMode);
    try {
      localStorage.setItem(STORAGE_KEY, nextMode);
    } catch {}
    applyThemeMode(nextMode);
    setOpen(false);
  }

  const activeOpt = OPTIONS.find((o) => o.id === mode) || OPTIONS[0];

  if (mobileFullWidth) {
    return (
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-2.5">
        <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
          🎨 Site Theme (Default: Black)
        </p>
        <div className="grid grid-cols-3 gap-1.5">
          {OPTIONS.map((opt) => {
            const active = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => selectMode(opt.id)}
                className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-bold transition ${
                  active
                    ? "bg-orange-600 !text-white shadow"
                    : "bg-zinc-950 text-zinc-300 hover:bg-zinc-800 border border-zinc-800"
                }`}
              >
                <span>{opt.icon}</span>
                <span>{opt.short}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={`Theme: ${activeOpt.label} (Click to switch Black / White / System)`}
        aria-label="Change site color theme"
        className="flex h-9 items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 text-xs font-bold text-zinc-200 hover:border-orange-500/60 hover:bg-zinc-800 transition cursor-pointer"
      >
        <span className="text-sm leading-none">{activeOpt.icon}</span>
        <span className="hidden xl:inline text-[11px]">{activeOpt.short}</span>
        <span className="text-[9px] opacity-70">▾</span>
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 z-50 w-44 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 p-1 shadow-2xl">
          <div className="px-2.5 py-1.5 text-[10px] font-extrabold uppercase tracking-wider text-zinc-500 border-b border-zinc-800/80">
            Appearance
          </div>
          {OPTIONS.map((opt) => {
            const isSelected = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => selectMode(opt.id)}
                className={`mt-0.5 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-bold transition cursor-pointer ${
                  isSelected
                    ? "bg-orange-600 !text-white"
                    : "text-zinc-300 hover:bg-zinc-900"
                }`}
              >
                <span className="flex items-center gap-2">
                  <span>{opt.icon}</span>
                  <span>{opt.label}</span>
                </span>
                {isSelected && <span className="text-[11px]">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
