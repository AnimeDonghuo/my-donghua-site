"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useEffect, useRef } from "react";
import ThemeSwitcher from "@/components/ThemeSwitcher";

const queryCache = new Map();

export default function Navbar({
  siteName = "Anime Donghuo",
  siteTagline = "Original Streaming",
  telegramChannelUrl = "",
  telegramBotUrl = "",
  apkDownloadUrl = "/download",
}) {
  const router = useRouter();
  const brandParts = String(siteName || "Anime Donghuo").trim().split(/\s+/);
  const brandPrimary = brandParts[0] || "Anime";
  const brandAccent = brandParts.slice(1).join(" ");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  // Live search state
  const [searchText, setSearchText] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const desktopSearchRef = useRef(null);
  const mobileSearchRef = useRef(null);

  // Close dropdown on outside click
  useEffect(() => {
    function handleOutside(e) {
      const inDesktop = desktopSearchRef.current?.contains(e.target);
      const inMobile = mobileSearchRef.current?.contains(e.target);
      if (!inDesktop && !inMobile) {
        setDropdownOpen(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("touchstart", handleOutside);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("touchstart", handleOutside);
    };
  }, []);

  // Fetch live suggestions as user types
  useEffect(() => {
    const q = searchText.trim();
    if (!q) {
      setSuggestions([]);
      setLoadingSuggestions(false);
      setActiveIndex(-1);
      return;
    }

    const cacheKey = q.toLowerCase();
    if (queryCache.has(cacheKey)) {
      const cached = queryCache.get(cacheKey);
      if (Date.now() - cached.at < 15000) {
        setSuggestions(cached.results);
        setLoadingSuggestions(false);
        setActiveIndex(-1);
        return;
      }
    }

    let cancelled = false;
    setLoadingSuggestions(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error("search failed");
        const data = await res.json();
        if (cancelled) return;
        const list = Array.isArray(data.results) ? data.results : [];
        queryCache.set(cacheKey, { results: list, at: Date.now() });
        setSuggestions(list);
        setActiveIndex(-1);
      } catch {
        if (!cancelled) setSuggestions([]);
      } finally {
        if (!cancelled) setLoadingSuggestions(false);
      }
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [searchText]);

  function submitFullSearch(e) {
    if (e) e.preventDefault();
    const q = searchText.trim();
    setDropdownOpen(false);
    setSearchOpen(false);
    setActiveIndex(-1);
    if (q) {
      router.push(`/?q=${encodeURIComponent(q)}`);
    } else {
      router.push("/");
    }
  }

  function selectSuggestion(slug) {
    setDropdownOpen(false);
    setSearchOpen(false);
    setActiveIndex(-1);
    router.push(`/series/${slug}`);
  }

  function handleSearchKeyDown(e) {
    if (!dropdownOpen || suggestions.length === 0) {
      if (e.key === "Escape") setDropdownOpen(false);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev < suggestions.length - 1 ? prev + 1 : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev > 0 ? prev - 1 : suggestions.length - 1));
    } else if (e.key === "Enter" && activeIndex >= 0 && suggestions[activeIndex]) {
      e.preventDefault();
      selectSuggestion(suggestions[activeIndex].slug);
    } else if (e.key === "Escape") {
      setDropdownOpen(false);
      setActiveIndex(-1);
    }
  }

  const trimmedQuery = searchText.trim();
  const showDropdown = dropdownOpen && trimmedQuery.length > 0;

  function renderSuggestionsDropdown() {
    if (!showDropdown) return null;

    return (
      <div className="absolute left-0 right-0 top-full mt-2 z-50 overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950/98 shadow-2xl backdrop-blur-xl">
        {loadingSuggestions && suggestions.length === 0 ? (
          <div className="flex items-center gap-2 px-4 py-3.5 text-xs text-zinc-400">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" />
            <span>Searching &ldquo;{trimmedQuery}&rdquo;…</span>
          </div>
        ) : suggestions.length > 0 ? (
          <>
            <div className="max-h-80 overflow-y-auto divide-y divide-zinc-800/70">
              {suggestions.map((item, idx) => {
                const isMovie = item.contentType === "movie";
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={item.slug}
                    type="button"
                    onClick={() => selectSuggestion(item.slug)}
                    onMouseEnter={() => setActiveIndex(idx)}
                    className={`flex w-full items-center gap-3 p-2.5 text-left transition ${
                      isActive ? "bg-zinc-900" : "hover:bg-zinc-900/80"
                    }`}
                  >
                    <img
                      src={item.cover || "https://placehold.co/80x110/1a1a1a/orange?text=Poster"}
                      alt={item.title}
                      className="h-14 w-10 shrink-0 rounded-lg object-cover bg-zinc-900 border border-zinc-800"
                      loading="lazy"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-black uppercase ${
                            isMovie
                              ? "bg-red-600 text-white"
                              : "bg-orange-600/20 text-orange-400 border border-orange-500/30"
                          }`}
                        >
                          {isMovie ? "Movie" : `${item.episodesCount || 0} Eps`}
                        </span>
                        <p className="truncate text-xs font-bold text-white">
                          {item.title}
                        </p>
                      </div>
                      {item.altTitle && (
                        <p className="truncate text-[10px] text-zinc-500 mt-0.5">
                          {item.altTitle}
                        </p>
                      )}
                      <p className="mt-0.5 text-[10px] text-zinc-400">
                        ★ {item.rating || "9.0"}
                        {item.releaseYear ? ` · ${item.releaseYear}` : ""}
                        {item.status ? ` · ${item.status}` : ""}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-bold text-orange-400">→</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={submitFullSearch}
              className="flex w-full items-center justify-between border-t border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5 text-[11px] font-bold text-orange-400 hover:bg-zinc-800 transition"
            >
              <span className="truncate">🔍 Search all results for &ldquo;{trimmedQuery}&rdquo;</span>
              <span className="shrink-0 ml-2">Enter ↵</span>
            </button>
          </>
        ) : (
          <div className="px-4 py-3.5 text-xs text-zinc-400">
            No matching series or movie found for <strong className="text-white">&ldquo;{trimmedQuery}&rdquo;</strong>.
          </div>
        )}
      </div>
    );
  }

  return (
    <header className="sticky top-0 z-50 border-b border-zinc-800/80 bg-zinc-950/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3">
        {/* Brand Logo & Main Nav */}
        <div className="flex items-center gap-6">
          <Link href="/" className="group flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-tr from-orange-600 via-red-600 to-amber-500 font-black text-white shadow-lg shadow-orange-600/30 transition group-hover:scale-105">
              🔥
            </div>
            <div className="flex flex-col">
              <span className="text-lg font-black tracking-tighter text-white uppercase sm:text-xl">
                {brandPrimary}{" "}
                {brandAccent && (
                  <span className="bg-gradient-to-r from-orange-500 to-red-500 bg-clip-text text-transparent">
                    {brandAccent}
                  </span>
                )}
              </span>
              {siteTagline && (
                <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                  {siteTagline}
                </span>
              )}
            </div>
          </Link>

          {/* Desktop Nav */}
          <nav className="hidden items-center gap-5 text-xs font-bold uppercase tracking-wider text-zinc-300 md:flex">
            <Link href="/" className="hover:text-orange-400 transition">
              Home
            </Link>
            <Link href="/?status=Ongoing" className="hover:text-orange-400 transition">
              Ongoing
            </Link>
            <Link href="/?status=Completed" className="hover:text-orange-400 transition">
              Completed
            </Link>
            <Link href="/movies" className="hover:text-orange-400 transition">
              Movies
            </Link>
            <Link href="/my-list" className="hover:text-orange-400 transition">
              ★ My List
            </Link>
          </nav>
        </div>

        {/* Right Section: Search & Actions */}
        <div className="flex items-center gap-2.5">
          {/* Desktop Search with Live Autocomplete */}
          <div ref={desktopSearchRef} className="relative hidden sm:block">
            <form onSubmit={submitFullSearch} className="flex items-center">
              <div className="relative">
                <input
                  type="text"
                  name="q"
                  autoComplete="off"
                  value={searchText}
                  onFocus={() => setDropdownOpen(true)}
                  onChange={(e) => {
                    setSearchText(e.target.value);
                    setDropdownOpen(true);
                  }}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="Search Donghua, movies..."
                  className="w-56 rounded-l-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:border-orange-500 focus:outline-none lg:w-72 transition"
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchText("");
                      setSuggestions([]);
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-zinc-500 hover:text-zinc-300"
                    aria-label="Clear search"
                  >
                    ✕
                  </button>
                )}
              </div>
              <button
                type="submit"
                className="rounded-r-xl bg-gradient-to-r from-orange-600 to-red-600 px-3.5 py-1.5 text-xs font-bold text-white hover:from-orange-500 hover:to-red-500 transition shadow-md shadow-orange-600/20"
              >
                Search
              </button>
            </form>
            {renderSuggestionsDropdown()}
          </div>

          {/* Mobile search toggle */}
          <button
            onClick={() => {
              const next = !searchOpen;
              setSearchOpen(next);
              if (next && searchText.trim()) setDropdownOpen(true);
            }}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-zinc-300 sm:hidden"
            aria-label="Toggle Search"
          >
            🔍
          </button>

          {/* Theme Switcher: Black (Default) / White / System */}
          <ThemeSwitcher />

          {/* Telegram Channel button */}
          {telegramChannelUrl && (
            <a
              href={telegramChannelUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden items-center gap-1.5 rounded-xl border border-blue-900/60 bg-blue-950/40 px-3 py-1.5 text-xs font-bold text-blue-400 hover:border-blue-500 transition md:flex"
              title={`Join ${siteName} Telegram Channel`}
            >
              <span>✈</span>
              <span>Telegram</span>
            </a>
          )}

          {/* Download APK Link */}
          {apkDownloadUrl && (
            <Link
              href={apkDownloadUrl}
              className="hidden items-center gap-1.5 rounded-xl bg-zinc-800 px-3 py-1.5 text-xs font-bold text-zinc-200 hover:bg-zinc-700 transition lg:flex"
            >
              <span>📱</span>
              <span>Get APK</span>
            </Link>
          )}

          {/* Mobile Menu Hamburger */}
          <button
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-zinc-300 md:hidden"
            aria-label="Toggle Menu"
          >
            {mobileMenuOpen ? "✕" : "☰"}
          </button>
        </div>
      </div>

      {/* Mobile search expanded with Live Autocomplete */}
      {searchOpen && (
        <div ref={mobileSearchRef} className="relative border-t border-zinc-800 bg-zinc-950 p-3 sm:hidden">
          <form onSubmit={submitFullSearch} className="flex items-center">
            <div className="relative flex-1">
              <input
                type="text"
                name="q"
                autoFocus
                autoComplete="off"
                value={searchText}
                onFocus={() => setDropdownOpen(true)}
                onChange={(e) => {
                  setSearchText(e.target.value);
                  setDropdownOpen(true);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder="Search Donghua, movies..."
                className="w-full rounded-l-xl border border-zinc-800 bg-zinc-900 px-3 py-2 pr-7 text-xs text-white placeholder-zinc-500 focus:border-orange-500 focus:outline-none"
              />
              {searchText && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchText("");
                    setSuggestions([]);
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-zinc-500 hover:text-zinc-300"
                  aria-label="Clear search"
                >
                  ✕
                </button>
              )}
            </div>
            <button
              type="submit"
              className="rounded-r-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white"
            >
              Search
            </button>
          </form>
          <div className="relative">{renderSuggestionsDropdown()}</div>
        </div>
      )}

      {/* Mobile Slide-out Menu Drawer */}
      {mobileMenuOpen && (
        <div className="border-t border-zinc-800 bg-zinc-950 p-4 md:hidden animate-fade-in space-y-3">
          <ThemeSwitcher mobileFullWidth />
          <nav className="flex flex-col gap-2 text-sm font-bold text-zinc-300">
            <Link
              href="/"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-lg p-2 hover:bg-zinc-900 hover:text-orange-400 transition"
            >
              🏠 Home
            </Link>
            <Link
              href="/?status=Ongoing"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-lg p-2 hover:bg-zinc-900 hover:text-orange-400 transition"
            >
              🔥 Ongoing Donghua
            </Link>
            <Link
              href="/?status=Completed"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-lg p-2 hover:bg-zinc-900 hover:text-orange-400 transition"
            >
              ✅ Completed Donghua
            </Link>
            <Link
              href="/movies"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-lg p-2 hover:bg-zinc-900 hover:text-orange-400 transition"
            >
              🎬 Donghua Movies
            </Link>
            <Link
              href="/my-list"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-lg p-2 hover:bg-zinc-900 hover:text-orange-400 transition"
            >
              ★ My Watchlist
            </Link>
            {apkDownloadUrl && (
              <Link
                href={apkDownloadUrl}
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg p-2 text-orange-400 hover:bg-zinc-900 transition"
              >
                📱 Download Android App / APK
              </Link>
            )}
            {telegramChannelUrl && (
              <a
                href={telegramChannelUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg p-2 text-blue-400 hover:bg-zinc-900 transition"
              >
                ✈ Official Telegram Channel
              </a>
            )}
            {telegramBotUrl && (
              <a
                href={telegramBotUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg p-2 text-sky-400 hover:bg-zinc-900 transition"
              >
                🤖 Official Telegram Bot
              </a>
            )}
            <Link
              href="/admin"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-lg p-2 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-300 transition text-xs"
            >
              🔒 Admin Login
            </Link>
          </nav>
        </div>
      )}
    </header>
  );
}
