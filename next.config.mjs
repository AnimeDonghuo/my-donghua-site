/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  reactStrictMode: true,
  images: {
    // Disable on-the-fly sharp/squoosh CPU image resizing on Koyeb Free Tier (`0.1 vCPU` / `512MB RAM`)
    // since covers/banners are already optimized external CDN URLs (`unsplash`, `anilist`, `myanimelist`, `tmdb`, etc.)
    unoptimized: true,
    remotePatterns: [
      { protocol: "https", hostname: "**" },
      { protocol: "http", hostname: "**" },
    ],
  },
  async redirects() {
    return [
      {
        source: "/app",
        destination: "/download",
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "X-XSS-Protection",
            value: "1; mode=block",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value:
              "camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), fullscreen=(self)",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "X-DNS-Prefetch-Control",
            value: "off",
          },
          {
            key: "X-Download-Options",
            value: "noopen",
          },
          {
            key: "Cross-Origin-Opener-Policy",
            value: "same-origin-allow-popups",
          },
          {
            key: "Cross-Origin-Resource-Policy",
            value: "cross-origin",
          },
          {
            key: "X-Permitted-Cross-Domain-Policies",
            value: "none",
          },
          {
            // Content Security Policy: blocks most XSS / data-exfiltration vectors while still
            // allowing external HTTPS embed hosts (Dailymotion, OK.ru, Rumble, Odysee, YouTube,
            // Vimeo) and inline JSON-LD structured data used for Google rich results.
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval' https: blob:",
              "style-src 'self' 'unsafe-inline' https:",
              "img-src 'self' data: blob: https:",
              "media-src 'self' blob: data: https:",
              "font-src 'self' data: https:",
              "connect-src 'self' https: wss: blob:",
              "frame-src 'self' https: blob:",
              "worker-src 'self' blob:",
              "child-src 'self' blob: https:",
              "object-src 'none'",
              "base-uri 'self'",
              "form-action 'self'",
              // Allows the Arena preview sandbox to frame the site while still
              // blocking third-party clickjacking (CSP frame-ancestors supersedes
              // the legacy X-Frame-Options header).
              "frame-ancestors 'self' https://*.e2b.app",
              "upgrade-insecure-requests",
            ].join("; "),
          },
        ],
      },
      {
        // Koyeb free-tier relief: let an edge CDN (Cloudflare) hold public HTML so
        // most visits never touch the 0.1 vCPU container. Applied last, so it wins
        // over the route's default `no-store` for dynamic pages.
        source: "/((?!api|admin|_next|.*\\..*).*)",
        headers: [
          {
            key: "Cache-Control",
            // `max-age=0` => the visitor's browser always revalidates (fresh after a save),
            // while the shared CDN still caches and absorbs the traffic.
            value:
              "public, max-age=0, s-maxage=90, stale-while-revalidate=600, stale-if-error=86400",
          },
        ],
      },
      {
        // Never let crawlers or caches store the private admin panel
        source: "/admin/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default nextConfig;
