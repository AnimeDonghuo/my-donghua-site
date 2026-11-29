import "./globals.css";
import Navbar from "@/components/Navbar";
import Link from "next/link";

export const viewport = {
  themeColor: "#ea580c",
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
};

export const metadata = {
  title: "Anime Donghuo — Premier Donghua Streaming Platform",
  description:
    "Watch and download high-quality original Chinese 3D & 2D Donghua anime series and movies in Ultra HD 4K with English and Indonesian subtitles.",
  applicationName: "Anime Donghuo",
  manifest: "/manifest.json",
  icons: {
    icon: "/icon.svg",
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    title: "Anime Donghuo — Premier Donghua Streaming",
    description: "Stream high-definition Chinese animation with multi-server playback and instant downloads.",
    siteName: "Anime Donghuo",
    type: "website",
  },
};

export default function RootLayout({ children }) {
  const currentYear = new Date().getFullYear();

  return (
    <html lang="en" className="dark">
      <head>
        <link rel="manifest" href="/manifest.json" />
        <meta name="theme-color" content="#ea580c" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <link rel="preconnect" href="https://geo.dailymotion.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://geo.dailymotion.com" />
        <link rel="dns-prefetch" href="https://api.dailymotion.com" />
      </head>
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased selection:bg-orange-600 selection:text-white flex flex-col justify-between">
        <Navbar />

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
                  <span className="text-xl font-black tracking-tight text-white">
                    ANIME <span className="text-orange-500">DONGHUO</span>
                  </span>
                </Link>
                <p className="max-w-sm text-xs leading-relaxed text-zinc-400">
                  Anime Donghuo is a specialized, mobile-first Chinese animation (Donghua) streaming platform dedicated to bringing high-definition 3D &amp; 2D releases to fans worldwide with multi-server playback, fast direct downloads, and active Telegram announcements.
                </p>
                <div className="flex items-center gap-3 pt-1">
                  <a
                    href="https://t.me/AnimeDonghuo"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg border border-blue-900/60 bg-blue-950/40 px-3 py-1.5 text-xs font-bold text-blue-400 hover:border-blue-500 transition"
                  >
                    ✈ Join Official Telegram
                  </a>
                  <Link
                    href="/download"
                    className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-bold text-orange-400 hover:bg-zinc-800 transition"
                  >
                    📱 Android APK
                  </Link>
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
                  <li><Link href="/download" className="hover:text-orange-400 transition">Android App (PWA)</Link></li>
                </ul>
              </div>

              {/* Legal & Policies (Requirement 11) */}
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
              <p>© {currentYear} Anime Donghuo. All rights reserved.</p>
              <p className="text-[11px]">
                Cinematic Donghua Streaming • Mobile First • Ultra HD Quality
              </p>
            </div>
          </div>
        </footer>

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
