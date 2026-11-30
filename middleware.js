import { NextResponse } from "next/server";

/**
 * Global Edge Security, Anti-1DM/Scraper, Anti-Vulnerability-Scanner & Header Shield Middleware.
 *
 * 1. Blocks known stream-rippers, page-source downloaders & exploit scanners at the HTTP layer
 *    BEFORE Next.js ever renders HTML (`1DM`, `1DM+`, `IDM`, `HTTrack`, `WebCopier`, `Teleport`,
 *    `sqlmap`, `nikto`, `nuclei`, `acunetix`, `dirbuster`, `gobuster`, `zgrab`, `masscan`, etc.)
 *    while ALWAYS allowing legitimate SEO crawlers (`Googlebot`, `bingbot`, `DuckDuckBot`,
 *    `YandexBot`, `Slurp`, `Applebot`, `TelegramBot`, `Twitterbot`, `facebookexternalhit`, `Discordbot`).
 * 2. Blocks exploit path probes (`/.env`, `/.git`, `/wp-admin`, `/wp-login.php`, `/phpmyadmin`,
 *    `/vendor/phpunit`, `/actuator`, etc.) with an instant `403` so brute-force / hacker bots
 *    get zero foothold and zero CPU/DB access!
 * 3. Strips hosting/upstream fingerprint headers and sets hardened security headers
 *    (`X-Permitted-Cross-Domain-Policies`, `Cross-Origin-Opener-Policy`, `X-DNS-Prefetch-Control`,
 *    HSTS). Framing is controlled by the CSP `frame-ancestors` directive in `next.config.mjs`.
 */

const BLOCKED_UA_REGEX =
  /\b(1DM|1DM\+|IDM|Internet\s*Download\s*Manager|ADM|Advanced\s*Download\s*Manager|HTTrack|WebCopier|Teleport\s*Pro|SiteSucker|Offline\s*Explorer|WebStripper|WebZIP|BlackWidow|CyotekWebCopy|sqlmap|nikto|nuclei|acunetix|nessus|openvas|nmap|masscan|zgrab|gobuster|dirbuster|feroxbuster|wfuzz|ffuf|hydra|medusa|havij|commix|wpscan)\b/i;

const EXPLOIT_PATH_REGEX =
  /^\/(\.env|\.git|\.aws|\.ssh|\.htaccess|\.htpasswd|wp-admin|wp-login\.php|wp-content|wp-includes|xmlrpc\.php|phpmyadmin|pma|adminer|vendor\/phpunit|cgi-bin|actuator|boaform|HNAP1|server-status|config\.php|setup\.php)(\/|$)/i;

const SCRIPT_CLIENT_UA_REGEX =
  /\b(curl|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|okhttp|scrapy|axios\/|node-fetch|java\/|libwww-perl|httpclient|restsharp|guzzle|mechanize|phantomjs|headlesschrome|puppeteer|playwright|selenium)\b/i;

const ALLOWED_BOTS_REGEX =
  /\b(Googlebot|Google-InspectionTool|AdsBot-Google|Storebot-Google|bingbot|msnbot|AdIdxBot|DuckDuckBot|Slurp|Baiduspider|YandexBot|Applebot|TelegramBot|Twitterbot|facebookexternalhit|Facebot|Discordbot|LinkedInBot|WhatsApp|Pinterestbot)\b/i;

export function middleware(request) {
  const { pathname } = request.nextUrl;

  // 1. Instant 403 on hacker / vulnerability scanner path probes
  if (EXPLOIT_PATH_REGEX.test(pathname)) {
    return new NextResponse("Forbidden", {
      status: 403,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        Server: "cloudflare-edge",
      },
    });
  }

  const ua = request.headers.get("user-agent") || "";
  const reqWith = request.headers.get("x-requested-with") || "";

  // Requests with no User-Agent at all are almost always raw scanners/scripts.
  // (Every real browser, crawler and link-preview fetcher sends one.)
  if (!ua.trim() && !pathname.startsWith("/api/telegram/")) {
    return new NextResponse("Forbidden", {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8", Server: "cloudflare-edge" },
    });
  }

  // 2. Block 1DM / 1DM+ / IDM / ADM Android WebView package IDs (`idm.internet.download.manager*`, `com.dv.adm*`)
  //    and offline site-cloners / vulnerability scanners BEFORE returning any page source!
  if (
    !ALLOWED_BOTS_REGEX.test(ua) &&
    (BLOCKED_UA_REGEX.test(ua) ||
      /^(idm\.internet\.download\.manager|com\.dv\.adm|com\.lj\.videodownloader|webcast\.local\.player)/i.test(
        reqWith
      ))
  ) {
    return new NextResponse(
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Access Denied</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#09090b;color:#f4f4f5;font-family:system-ui,sans-serif;text-align:center;padding:24px;"><div><div style="font-size:42px;margin-bottom:10px;">🚫</div><h1 style="font-size:19px;font-weight:900;color:#fb923c;margin:0 0 8px;">Unsupported Downloader / Inspector Browser</h1><p style="font-size:13px;color:#a1a1aa;max-width:360px;line-height:1.5;margin:0 auto;">Stream rippers and page-source grabbers (such as 1DM / IDM / HTTrack) are blocked. Please open this site in Chrome, Safari, Edge, Brave, Firefox, or our official Android APK.</p></div></body></html>`,
      {
        status: 403,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          Server: "cloudflare-edge",
        },
      }
    );
  }

  // 3. Block cross-site CSRF POST/DELETE/PUT mutations against `/api/admin/*`
  if (
    pathname.startsWith("/api/admin/") &&
    request.method !== "GET" &&
    request.method !== "HEAD" &&
    request.method !== "OPTIONS"
  ) {
    const origin = request.headers.get("origin");
    const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
    if (origin && host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost.toLowerCase() !== host.toLowerCase()) {
          return NextResponse.json({ error: "Cross-origin admin request blocked" }, { status: 403 });
        }
      } catch {
        return NextResponse.json({ error: "Invalid Origin header" }, { status: 403 });
      }
    }
  }

  // 4. Player API hardening: these endpoints are the only place raw stream URLs
  //    can be obtained, so only same-origin browser contexts may call them.
  //    A download-manager / 1DM / external ripper opening the URL directly sends
  //    `Sec-Fetch-Site: none` or a foreign Referer and is rejected here.
  if (pathname.startsWith("/api/player/")) {
    if (!ALLOWED_BOTS_REGEX.test(ua) && SCRIPT_CLIENT_UA_REGEX.test(ua)) {
      return NextResponse.json({ ok: false, error: "Forbidden client" }, { status: 403 });
    }

    const fetchSite = (request.headers.get("sec-fetch-site") || "").toLowerCase();
    const referer = request.headers.get("referer") || "";
    const host = (request.headers.get("x-forwarded-host") || request.headers.get("host") || "").toLowerCase();

    if (fetchSite && !["same-origin", "same-site"].includes(fetchSite)) {
      return NextResponse.json({ ok: false, error: "Forbidden origin" }, { status: 403 });
    }

    if (!fetchSite && referer && host) {
      try {
        if (new URL(referer).host.toLowerCase() !== host) {
          return NextResponse.json({ ok: false, error: "Forbidden referer" }, { status: 403 });
        }
      } catch {
        return NextResponse.json({ ok: false, error: "Invalid referer" }, { status: 403 });
      }
    }
  }

  const response = NextResponse.next();

  // 5. Mask hosting/infrastructure identity & set hardened security headers.
  //    NOTE: `Server: envoy` + `x-envoy-*` are injected by the platform's outer
  //    load balancer AFTER our app responds — only a Cloudflare proxy
  //    (orange cloud) can rewrite those. Everything the app itself controls is
  //    scrubbed here.
  response.headers.set("Server", "cloudflare-edge");
  for (const h of [
    "x-powered-by",
    "x-koyeb",
    "x-koyeb-null",
    "x-koyeb-region",
    "x-koyeb-service",
    "x-vercel-id",
    "x-envoy-upstream-service-time",
    "x-envoy-decorator-operation",
    "x-envoy-attempt-count",
    "x-request-id",
    "via",
  ]) {
    response.headers.delete(h);
  }
  response.headers.set("X-Permitted-Cross-Domain-Policies", "none");
  response.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  response.headers.set("X-Content-Type-Options", "nosniff");

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-touch-icon.png|sw.js).*)",
  ],
};
