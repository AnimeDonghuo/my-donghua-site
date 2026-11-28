"use client";

import Link from "next/link";
import { useState } from "react";

export default function Navbar() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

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
              <span className="text-lg font-black tracking-tighter text-white sm:text-xl">
                ANIME <span className="bg-gradient-to-r from-orange-500 to-red-500 bg-clip-text text-transparent">DONGHUO</span>
              </span>
              <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                Original Streaming
              </span>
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
          {/* Desktop Search */}
          <form action="/" method="GET" className="hidden sm:flex items-center">
            <div className="relative">
              <input
                type="text"
                name="q"
                placeholder="Search Donghua, genres..."
                className="w-56 rounded-l-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:border-orange-500 focus:outline-none lg:w-72 transition"
              />
            </div>
            <button
              type="submit"
              className="rounded-r-xl bg-gradient-to-r from-orange-600 to-red-600 px-3.5 py-1.5 text-xs font-bold text-white hover:from-orange-500 hover:to-red-500 transition shadow-md shadow-orange-600/20"
            >
              Search
            </button>
          </form>

          {/* Mobile search toggle */}
          <button
            onClick={() => setSearchOpen(!searchOpen)}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-zinc-300 sm:hidden"
            aria-label="Toggle Search"
          >
            🔍
          </button>

          {/* Telegram Channel button */}
          <a
            href="https://t.me/AnimeDonghuo"
            target="_blank"
            rel="noopener noreferrer"
            className="hidden items-center gap-1.5 rounded-xl border border-blue-900/60 bg-blue-950/40 px-3 py-1.5 text-xs font-bold text-blue-400 hover:border-blue-500 transition md:flex"
            title="Join Anime Donghuo Telegram Channel"
          >
            <span>✈</span>
            <span>Telegram</span>
          </a>

          {/* Download APK Link */}
          <Link
            href="/download"
            className="hidden items-center gap-1.5 rounded-xl bg-zinc-800 px-3 py-1.5 text-xs font-bold text-zinc-200 hover:bg-zinc-700 transition lg:flex"
          >
            <span>📱</span>
            <span>Get APK</span>
          </Link>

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

      {/* Mobile search expanded */}
      {searchOpen && (
        <div className="border-t border-zinc-800 bg-zinc-950 p-3 sm:hidden">
          <form action="/" method="GET" className="flex items-center">
            <input
              type="text"
              name="q"
              autoFocus
              placeholder="Search Donghua..."
              className="flex-1 rounded-l-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-r-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white"
            >
              Search
            </button>
          </form>
        </div>
      )}

      {/* Mobile Slide-out Menu Drawer */}
      {mobileMenuOpen && (
        <div className="border-t border-zinc-800 bg-zinc-950 p-4 md:hidden animate-fade-in space-y-3">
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
            <Link
              href="/download"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-lg p-2 text-orange-400 hover:bg-zinc-900 transition"
            >
              📱 Download Android App / APK
            </Link>
            <a
              href="https://t.me/AnimeDonghuo"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg p-2 text-blue-400 hover:bg-zinc-900 transition"
            >
              ✈ Official Telegram Channel
            </a>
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
