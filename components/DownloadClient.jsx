"use client";

import { useState, useEffect } from "react";

export default function DownloadClient({
  siteName = "Anime Donghua",
  apkFileUrl = "",
  apkButtonLabel = "⬇ Download Android APK",
  telegramChannelUrl = "",
  telegramBotUrl = "",
}) {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const handler = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    window.addEventListener("beforeinstallprompt", handler);

    if (window.matchMedia("(display-mode: standalone)").matches) {
      setInstalled(true);
    }

    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  async function handleInstallPwa() {
    if (!deferredPrompt) {
      alert("To install: Open your browser menu (⋮) and tap 'Add to Home Screen' or 'Install App'.");
      return;
    }
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") {
      setInstalled(true);
      setDeferredPrompt(null);
    }
  }

  const trimmedApkFile = String(apkFileUrl || "").trim();
  const trimmedTgChannel = String(telegramChannelUrl || "").trim();
  const trimmedTgBot = String(telegramBotUrl || "").trim();
  const isDirectFile = Boolean(trimmedApkFile);

  return (
    <div className="mx-auto max-w-4xl space-y-10 rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-10 shadow-2xl text-zinc-100">
      {/* Header Banner */}
      <div className="text-center space-y-3 border-b border-zinc-800 pb-8">
        <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-tr from-orange-600 via-red-600 to-amber-500 font-black text-3xl text-white shadow-xl shadow-orange-600/30">
          🔥
        </div>
        <h1 className="text-3xl font-black uppercase tracking-tight text-white sm:text-4xl">
          Get <span className="text-orange-500">{siteName}</span> Mobile App
        </h1>
        <p className="max-w-xl mx-auto text-xs sm:text-sm text-zinc-400">
          Install {siteName} on your Android device for native app performance, picture-in-picture mode, and high-speed streaming.
        </p>
      </div>

      {/* Installation Cards Grid */}
      <div className="grid gap-6 md:grid-cols-2">
        {/* Option 1: Instant PWA Install */}
        <div className="rounded-2xl border border-orange-950/80 bg-gradient-to-br from-zinc-900 via-zinc-900 to-orange-950/30 p-6 space-y-4 shadow-xl flex flex-col justify-between">
          <div className="space-y-3">
            <span className="rounded-md bg-orange-600 px-2.5 py-0.5 text-xs font-black uppercase tracking-wider text-white">
              Recommended • Instant
            </span>
            <h2 className="text-xl font-black text-white">1-Click Progressive Web App</h2>
            <p className="text-xs text-zinc-300 leading-relaxed">
              Installs directly onto your Android home screen in 2 seconds without requiring large APK downloads. Uses the exact same bookmark system with automatic updates.
            </p>
            <ul className="text-xs space-y-1.5 text-zinc-400">
              <li>✓ Instant zero-megabyte setup</li>
              <li>✓ Standalone fullscreen player</li>
              <li>✓ Offline caching &amp; bookmarks</li>
            </ul>
          </div>

          <button
            onClick={handleInstallPwa}
            className="w-full rounded-xl bg-gradient-to-r from-orange-600 to-red-600 py-3 text-sm font-extrabold text-white shadow-lg shadow-orange-600/30 hover:from-orange-500 hover:to-red-500 transition"
          >
            {installed ? "✓ App Installed on Device" : "📲 Install App to Home Screen"}
          </button>
        </div>

        {/* Option 2: Direct Android APK Download + Optional Telegram */}
        <div className="rounded-2xl border border-emerald-900/60 bg-gradient-to-br from-zinc-900 via-zinc-900 to-emerald-950/30 p-6 space-y-4 shadow-xl flex flex-col justify-between">
          <div className="space-y-3">
            <span className="rounded-md bg-emerald-600 px-2.5 py-0.5 text-xs font-black uppercase tracking-wider text-white">
              {isDirectFile ? "Official APK Package" : "Android Package"}
            </span>
            <h2 className="text-xl font-black text-white">Download {siteName} APK</h2>
            <p className="text-xs text-zinc-300 leading-relaxed">
              {isDirectFile
                ? `Download and install the signed ${siteName} Android APK package directly onto your phone or tablet.`
                : trimmedTgChannel
                ? `Signed ${siteName} Android APK builds and updates are available directly on our official channel.`
                : `Install ${siteName} using the 1-Click Web App installer on the left, or configure your direct APK file URL in Admin Settings.`}
            </p>
            <ul className="text-xs space-y-1.5 text-zinc-400">
              <li>✓ Signed Android package (.apk)</li>
              <li>✓ Ad-free 4K / 1080p native streaming</li>
              <li>✓ Fast server switching &amp; PiP support</li>
            </ul>
          </div>

          <div className="space-y-2">
            {isDirectFile ? (
              <a
                href={trimmedApkFile}
                target="_blank"
                rel="noopener noreferrer"
                download
                className="block w-full text-center rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 py-3 text-sm font-extrabold text-white shadow-lg shadow-emerald-600/30 hover:from-emerald-500 hover:to-teal-500 transition"
              >
                {apkButtonLabel || "⬇ Download Android APK"}
              </a>
            ) : trimmedTgChannel ? (
              <a
                href={trimmedTgChannel}
                target="_blank"
                rel="noopener noreferrer"
                className="block w-full text-center rounded-xl bg-blue-600 py-3 text-sm font-extrabold text-white shadow-lg shadow-blue-600/30 hover:bg-blue-500 transition"
              >
                {apkButtonLabel && apkButtonLabel !== "⬇ Download Android APK"
                  ? apkButtonLabel
                  : "✈ Get APK via Telegram Channel"}
              </a>
            ) : (
              <span className="block w-full text-center rounded-xl bg-zinc-800 py-3 text-xs font-bold text-zinc-400">
                Direct APK Coming Soon — Use 1-Click Install
              </span>
            )}

            {/* If both Direct APK AND Telegram Channel exist, show subtle secondary Telegram link */}
            {isDirectFile && trimmedTgChannel && (
              <a
                href={trimmedTgChannel}
                target="_blank"
                rel="noopener noreferrer"
                className="block w-full text-center rounded-xl border border-blue-800/60 bg-blue-950/30 py-2 text-xs font-bold text-blue-300 hover:bg-blue-900/40 transition"
              >
                ✈ Also Available on Telegram Channel
              </a>
            )}

            {trimmedTgBot && (
              <a
                href={trimmedTgBot}
                target="_blank"
                rel="noopener noreferrer"
                className="block w-full text-center rounded-xl border border-sky-800/60 bg-sky-950/30 py-2 text-xs font-bold text-sky-300 hover:bg-sky-900/40 transition"
              >
                🤖 Open Official Telegram Bot
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Step by Step Manual Guide */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-6 space-y-4">
        <h3 className="text-sm font-bold uppercase tracking-wider text-orange-400">
          How to Install Manually on Chrome / Android
        </h3>
        <ol className="list-decimal pl-5 space-y-2 text-xs sm:text-sm text-zinc-300">
          <li>Open <strong>{siteName}</strong> in Google Chrome on your phone.</li>
          <li>Tap the three vertical dots (<strong>⋮</strong>) in the top-right corner.</li>
          <li>Tap <strong>&quot;Install app&quot;</strong> or <strong>&quot;Add to Home Screen&quot;</strong>.</li>
          <li>Confirm the prompt. The {siteName} icon will appear in your app drawer!</li>
        </ol>
      </section>

      {/* Safety Notice */}
      <div className="rounded-xl border border-emerald-900/60 bg-emerald-950/20 p-4 text-xs text-emerald-300 flex items-center gap-3">
        <span className="text-xl">🛡️</span>
        <div>
          <p className="font-bold text-white">Security &amp; Privacy Verified</p>
          <p className="text-zinc-400 text-[11px] mt-0.5">
            The {siteName} application does not request invasive permissions (such as contacts, camera, or SMS). All streaming connections use secure TLS encryption.
          </p>
        </div>
      </div>
    </div>
  );
}
