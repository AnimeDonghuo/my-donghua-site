import "./globals.css";
import Navbar from "@/components/Navbar";
import SecurityShield from "@/components/SecurityShield";
import Link from "next/link";
import { getPublicSiteConfig, splitBrandWords } from "@/lib/site-config";
import { buildPageMetadata, getSiteOrigin, websiteJsonLd } from "@/lib/seo";

export const dynamic = "force-dynamic";

export const viewport = {
  themeColor: "#ea580c",
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
};

export async function generateMetadata() {
  const site = await getPublicSiteConfig();
  const base = await buildPageMetadata({
    title: `${site.siteName} — Watch Chinese Donghua Online in 4K Ultra HD`,
    description:
      site.description ||
      `Watch and download Chinese 3D & 2D Donghua anime series and movies in 4K Ultra HD with English subtitles on ${site.siteName}.`,
    path: "/",
    images: ["/icon.svg"],
  });

  return {
    ...base,
    applicationName: site.siteName,
    manifest: "/manifest.webmanifest",
    icons: {
      icon: "/icon.svg",
      shortcut: "/icon.svg",
      apple: "/apple-touch-icon.png",
    },
    authors: [{ name: site.siteName, url: getSiteOrigin(site.siteUrl) }],
    creator: site.siteName,
    publisher: site.siteName,
    category: "entertainment",
    formatDetection: { telephone: false, email: false, address: false },
    appleWebApp: {
      capable: true,
      title: site.siteName,
      statusBarStyle: "black-translucent",
    },
    openGraph: {
      ...base.openGraph,
      title: `${site.siteName} — Watch Chinese Donghua Online in 4K`,
      images: [{ url: `${getSiteOrigin(site.siteUrl)}/icon.svg`, alt: site.siteName }],
    },
  };
}

export default async function RootLayout({ children }) {
  const site = await getPublicSiteConfig();
  const brand = splitBrandWords(site.siteName);

  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <link rel="manifest" href="/manifest.webmanifest" />
        {/* Schema.org structured data: WebSite + SearchAction (Google sitelinks searchbox) + Organization */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(websiteJsonLd(site)).replace(/</g, "\\u003c"),
          }}
        />
        <meta name="googlebot" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />
        <meta name="bingbot" content="index, follow" />
        <meta name="rating" content="general" />
        <meta name="language" content="English" />
        <meta name="revisit-after" content="1 days" />
        <meta name="distribution" content="global" />
        <meta name="theme-color" content="#ea580c" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        {/* Homepage LCP art comes from the catalogue image CDNs; the Dailymotion
            hosts are only needed on watch pages, so do not spend an early
            connection on them on every route. */}
        <link rel="preconnect" href="https://i.ibb.co" crossOrigin="anonymous" />
        <link rel="preconnect" href="https://s4.anilist.co" crossOrigin="anonymous" />
        {/* Instant pre-paint theme boot: defaults strictly to Black ('dark') unless user chose White or System */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var m=localStorage.getItem("site-theme-mode")||"dark";var d=document.documentElement;var isLight=m==="light"||(m==="system"&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: light)").matches);d.setAttribute("data-theme-mode",m);if(isLight){d.classList.add("light-theme");d.classList.remove("dark");d.style.colorScheme="light";}else{d.classList.remove("light-theme");d.classList.add("dark");d.style.colorScheme="dark";}}catch(e){}})();`,
          }}
        />
      </head>
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased selection:bg-orange-600 selection:text-white flex flex-col justify-between">
        {/* Strict No-JavaScript Hard Gate: if a visitor disables JavaScript (in browser settings or DevTools)
            to bypass protection or scrape links, hide the entire app & show a full-screen lock wall! */}
        {site.antiInspectEnabled !== false && (
          <noscript>
            <style
              dangerouslySetInnerHTML={{
                __html: `#app-protected-shell { display: none !important; visibility: hidden !important; height: 0 !important; overflow: hidden !important; } html, body { overflow: hidden !important; background: #09090b !important; }`,
              }}
            />
            <div
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 2147483647,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: "#09090b",
                color: "#f4f4f5",
                padding: "24px",
                textAlign: "center",
                fontFamily: "system-ui, -apple-system, sans-serif",
              }}
            >
              <div style={{ maxWidth: "420px" }}>
                <div style={{ fontSize: "44px", marginBottom: "12px" }}>🔒</div>
                <h1
                  style={{
                    fontSize: "20px",
                    fontWeight: 900,
                    color: "#fb923c",
                    margin: "0 0 10px",
                  }}
                >
                  JavaScript Required
                </h1>
                <p
                  style={{
                    fontSize: "13px",
                    color: "#a1a1aa",
                    lineHeight: 1.6,
                    margin: "0 0 18px",
                  }}
                >
                  <strong>{site.siteName}</strong> requires JavaScript to stay enabled for secure video playback and stream protection. Disabling JavaScript automatically locks site access.
                </p>
                <a
                  href="/"
                  style={{
                    display: "inline-block",
                    backgroundColor: "#ea580c",
                    color: "#ffffff",
                    fontWeight: 800,
                    fontSize: "12px",
                    padding: "10px 20px",
                    borderRadius: "10px",
                    textDecoration: "none",
                  }}
                >
                  Re-enable JavaScript &amp; Reload
                </a>
              </div>
            </div>
          </noscript>
        )}

        <SecurityShield
          enabled={site.antiInspectEnabled !== false}
          siteName={site.siteName}
        />

        {/*
          HONEYPOT LINKS — invisible to humans, irresistible to scrapers.
          Any crawler that follows these hits /trap/* and gets silently banned
          (see lib/honeypot.js). They are `nofollow`, `aria-hidden` and hidden,
          and /trap/ is disallowed in robots.txt, so Google never indexes them.
        */}
        <div style={{ display: "none" }} aria-hidden="true">
          <a href="/trap/sitemap-private.xml" rel="nofollow noopener" tabIndex={-1}>Private sitemap</a>
          <a href="/trap/stream-keys.json" rel="nofollow noopener" tabIndex={-1}>Stream keys</a>
          <a href="/trap/mirror-list" rel="nofollow noopener" tabIndex={-1}>Mirror list</a>
        </div>

        <div id="app-protected-shell" className="min-h-screen flex flex-col justify-between">
          <Navbar
            siteName={site.siteName}
            siteTagline={site.siteTagline}
            telegramChannelUrl={site.telegramChannelUrl}
            telegramBotUrl={site.telegramBotUrl}
            apkDownloadUrl={site.apkDownloadUrl}
          />

          <main className="mx-auto w-full max-w-7xl px-4 py-6 flex-1">
            {children}
          </main>

          {/* Global Footer */}
          <footer className="mt-16 border-t border-zinc-800/80 bg-zinc-950/90 pt-12 pb-8">
          <div className="mx-auto max-w-7xl px-4">
            <div className="grid gap-8 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-5">
              {/* Brand Column */}
              <div className="sm:col-span-2 space-y-4">
                <Link href="/" className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-tr from-orange-600 to-red-600 font-bold text-white shadow">
                    🔥
                  </div>
                  <span className="text-xl font-black tracking-tight text-white uppercase">
                    {brand.primary}{" "}
                    {brand.accent && (
                      <span className="text-orange-500">{brand.accent}</span>
                    )}
                  </span>
                </Link>
                {site.footerDescription && (
                  <p className="max-w-sm text-xs leading-relaxed text-zinc-400">
                    {site.footerDescription}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  {site.telegramChannelUrl && (
                    <a
                      href={site.telegramChannelUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-lg border border-blue-900/60 bg-blue-950/40 px-3 py-1.5 text-xs font-bold text-blue-400 hover:border-blue-500 transition"
                    >
                      ✈ {site.telegramButtonLabel || "Join Official Telegram"}
                    </a>
                  )}
                  {site.telegramBotUrl && (
                    <a
                      href={site.telegramBotUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-lg border border-sky-900/60 bg-sky-950/40 px-3 py-1.5 text-xs font-bold text-sky-400 hover:border-sky-500 transition"
                    >
                      🤖 Telegram Bot
                    </a>
                  )}
                  {site.apkDownloadUrl && (
                    <Link
                      href={site.apkDownloadUrl}
                      className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-bold text-orange-400 hover:bg-zinc-800 transition"
                    >
                      📱 Android APK
                    </Link>
                  )}
                </div>
              </div>

              {/* Navigation Links */}
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-white mb-3">
                  Browse Donghua
                </h4>
                <ul className="space-y-2 text-xs text-zinc-400">
                  <li><Link href="/" className="hover:text-orange-400 transition">Latest Releases</Link></li>
                  <li><Link href="/?status=Ongoing" className="hover:text-orange-400 transition">Ongoing Series</Link></li>
                  <li><Link href="/?status=Completed" className="hover:text-orange-400 transition">Completed Donghua</Link></li>
                  <li><Link href="/movies" className="hover:text-orange-400 transition">Donghua Movies</Link></li>
                  <li><Link href="/my-list" className="hover:text-orange-400 transition">My Watchlist</Link></li>
                  {site.apkDownloadUrl && (
                    <li><Link href={site.apkDownloadUrl} className="hover:text-orange-400 transition">Android App (PWA)</Link></li>
                  )}
                </ul>
              </div>

              {/* Legal & Policies */}
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-white mb-3">
                  Legal &amp; Policies
                </h4>
                <ul className="space-y-2 text-xs text-zinc-400">
                  <li><Link href="/privacy" className="hover:text-orange-400 transition">Privacy Policy</Link></li>
                  <li><Link href="/terms" className="hover:text-orange-400 transition">Terms &amp; Conditions</Link></li>
                  <li><Link href="/dmca" className="hover:text-orange-400 transition">DMCA &amp; Copyright</Link></li>
                  <li><Link href="/disclaimer" className="hover:text-orange-400 transition">Disclaimer</Link></li>
                  <li><Link href="/cookies" className="hover:text-orange-400 transition">Cookie Policy</Link></li>
                  <li><Link href="/guidelines" className="hover:text-orange-400 transition">Community Guidelines</Link></li>
                </ul>
              </div>

              {/* Information & Admin */}
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-white mb-3">
                  About &amp; Support
                </h4>
                <ul className="space-y-2 text-xs text-zinc-400">
                  <li><Link href="/about" className="hover:text-orange-400 transition">About Us</Link></li>
                  <li><Link href="/contact" className="hover:text-orange-400 transition">Contact Us</Link></li>
                  <li><Link href="/admin" className="hover:text-orange-400 transition text-zinc-500">Admin Dashboard</Link></li>
                </ul>
              </div>
            </div>

            <div className="mt-12 flex flex-col items-center justify-between gap-4 border-t border-zinc-900 pt-6 text-center sm:flex-row text-xs text-zinc-500">
              <p>{site.resolvedCopyrightText}</p>
              {site.footerSubtext && (
                <p className="text-[11px]">{site.footerSubtext}</p>
              )}
            </div>
          </div>
          </footer>
        </div>

        {/* PWA Service Worker Registration Script */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if ('serviceWorker' in navigator) {
                window.addEventListener('load', function() {
                  navigator.serviceWorker.register('/sw.js').then(
                    function(registration) { console.log('PWA ServiceWorker registered'); },
                    function(err) { console.log('PWA ServiceWorker registration failed: ', err); }
                  );
                });
              }
            `,
          }}
        />
      </body>
    </html>
  );
}
