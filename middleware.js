import { NextResponse } from "next/server";
import {
  banIp,
  clearBan,
  decoyResponse,
  getClientIpFromHeaders,
  isBanned,
  TRAP_PATH_REGEX,
} from "@/lib/honeypot";

/**
 * Global Edge security + honeypot + caching middleware.
 *
 * 1. HONEYPOT: stream rippers, site cloners, exploit scanners and banned IPs are
 *    never told "403". They receive a convincing *fake* catalogue / player API
 *    (`.invalid` URLs that can never resolve) and are silently banned for 6h.
 *    Legitimate crawlers (`Googlebot`, `bingbot`, `DuckDuckBot`, `YandexBot`,
 *    `Applebot`, `TelegramBot`, `Twitterbot`, `facebookexternalhit`,
 *    `Discordbot`) are always let through untouched.
 * 2. Player APIs (`/api/player/*`) accept only same-origin browser contexts and
 *    serve decoys to script clients, direct URL opens and foreign referers.
 * 3. `/api/admin/*` mutations reject cross-origin Origins (CSRF).
 * 4. Hosting fingerprints are scrubbed and hardened security headers are set.
 * 5. Koyeb free-tier savings: public HTML is marked cacheable at the edge
 *    (`s-maxage` + `stale-while-revalidate`) so Cloudflare serves most traffic
 *    without ever touching the 0.1 vCPU container.
 */

const BLOCKED_UA_REGEX =
  /\b(1DM|1DM\+|IDM|Internet\s*Download\s*Manager|ADM|Advanced\s*Download\s*Manager|HTTrack|WebCopier|Teleport\s*Pro|SiteSucker|Offline\s*Explorer|WebStripper|WebZIP|BlackWidow|CyotekWebCopy|sqlmap|nikto|nuclei|acunetix|nessus|openvas|nmap|masscan|zgrab|gobuster|dirbuster|feroxbuster|wfuzz|ffuf|hydra|medusa|havij|commix|wpscan)\b/i;

const SCRIPT_CLIENT_UA_REGEX =
  /\b(curl|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|okhttp|scrapy|axios\/|node-fetch|java\/|libwww-perl|httpclient|restsharp|guzzle|mechanize|phantomjs|headlesschrome|puppeteer|playwright|selenium)\b/i;

const ALLOWED_BOTS_REGEX =
  /\b(Googlebot|Google-InspectionTool|AdsBot-Google|Storebot-Google|bingbot|msnbot|AdIdxBot|DuckDuckBot|Slurp|Baiduspider|YandexBot|Applebot|TelegramBot|Twitterbot|facebookexternalhit|Facebot|Discordbot|LinkedInBot|WhatsApp|Pinterestbot)\b/i;

export function middleware(request) {
  const { pathname } = request.nextUrl;
  const ua = request.headers.get("user-agent") || "";
  const ip = getClientIpFromHeaders(request.headers);
  const isTrustedBot = ALLOWED_BOTS_REGEX.test(ua);
  const isApi = pathname.startsWith("/api/");

  // ---- 0. Owner recovery + the admin area is NEVER decoyed ----------------
  //
  // `/admin`, `/api/admin/*` and `/api/publish` must keep working even when the
  // visitor's IP got flagged (mobile carriers share IPv4, a shared IP can be
  // banned by someone else's scraper). `?shield=off` additionally remembers a
  // 24h shield for this device and clears the ban, `?shield=on` removes it.
  const SHIELD_COOKIE = "hp_shield";
  const shieldParam = request.nextUrl.searchParams.get("shield");
  const isAdminPath =
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname.startsWith("/api/admin/") ||
    pathname.startsWith("/api/publish");

  if (shieldParam === "off" || shieldParam === "on") {
    if (shieldParam === "off") clearBan(ip);
    // No redirect: the in-page anti-inspect shield reads `?shield=off` from the
    // URL itself, so the parameter must stay visible for this first load.
    const res = NextResponse.next();
    if (shieldParam === "off") {
      res.cookies.set(SHIELD_COOKIE, "off", {
        maxAge: 60 * 60 * 24,
        path: "/",
        sameSite: "lax",
      });
    } else {
      res.cookies.set(SHIELD_COOKIE, "", { maxAge: 0, path: "/" });
    }
    return res;
  }

  const isShielded =
    isAdminPath || request.cookies.get(SHIELD_COOKIE)?.value === "off";
  const honeypotActive = !isTrustedBot && !isShielded;

  // ---- 1. Already-banned offender: permanent decoy diet ----
  if (honeypotActive && isBanned(ip)) {
    return decoyResponse(pathname, { reason: "banned" });
  }

  // ---- 2. Honeypot paths (scanners, backup grabbers, hidden trap links) ----
  if (honeypotActive && TRAP_PATH_REGEX.test(pathname)) {
    banIp(ip);
    return decoyResponse(pathname, { reason: "trap-path" });
  }

  // ---- 3. Download managers, cloners, exploit tools & empty User-Agents ----
  const looksLikeBot =
    honeypotActive &&
    (BLOCKED_UA_REGEX.test(ua) ||
      !ua.trim() ||
      SCRIPT_CLIENT_UA_REGEX.test(ua) ||
      /^(idm\.internet\.download\.manager|com\.dv\.adm|com\.lj\.videodownloader|webcast\.local\.player)/i.test(
        request.headers.get("x-requested-with") || ""
      ));

  if (looksLikeBot) {
    banIp(ip);
    return decoyResponse(pathname, {
      reason: "blocked-client",
    });
  }

  // ---- 4. Player API hardening: same-origin browser contexts only ----
  if (pathname.startsWith("/api/player/") && !isShielded) {
    if (isBanned(ip, "player")) {
      return decoyResponse(pathname, { reason: "banned" });
    }
    const fetchSite = (request.headers.get("sec-fetch-site") || "").toLowerCase();
    const referer = request.headers.get("referer") || "";
    const host = (
      request.headers.get("x-forwarded-host") ||
      request.headers.get("host") ||
      ""
    ).toLowerCase();

    let foreign = false;
    if (fetchSite && !["same-origin", "same-site"].includes(fetchSite)) foreign = true;
    if (!fetchSite && referer && host) {
      try {
        if (new URL(referer).host.toLowerCase() !== host) foreign = true;
      } catch {
        foreign = true;
      }
    }

    if (foreign) {
      // Scoped: only the player APIs are decoyed for this address, the rest of
      // the site keeps working (shared mobile IPs must not be blanked entirely).
      banIp(ip, 60 * 60 * 1000, "player");
      return decoyResponse(pathname, { reason: "foreign-player-call" });
    }
  }

  // ---- 5. CSRF guard for admin mutations ----
  if (
    pathname.startsWith("/api/admin/") &&
    !["GET", "HEAD", "OPTIONS"].includes(request.method)
  ) {
    const origin = request.headers.get("origin");
    const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
    if (origin && host) {
      try {
        if (new URL(origin).host.toLowerCase() !== host.toLowerCase()) {
          return NextResponse.json({ error: "Cross-origin admin request blocked" }, { status: 403 });
        }
      } catch {
        return NextResponse.json({ error: "Invalid Origin header" }, { status: 403 });
      }
    }
  }

  const response = NextResponse.next();

  // ---- 6. Mask hosting identity + hardened headers ----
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

  // ---- 7. Koyeb free-tier relief: let the edge cache public GET pages ----
  // (Only anonymous document navigations; RSC prefetches and APIs stay dynamic.)
  const isDocumentNav =
    request.method === "GET" &&
    !isApi &&
    !request.nextUrl.searchParams.has("_rsc") &&
    (request.headers.get("accept") || "").includes("text/html");

  const isAdminVisit = Boolean(request.cookies.get("admin_token")?.value);

  if (isAdminVisit) {
    // A logged-in admin must always see post-save changes instantly.
    response.headers.set("Cache-Control", "private, no-store, max-age=0, must-revalidate");
  } else if (isDocumentNav && !isTrustedBot) {
    response.headers.set(
      "Cache-Control",
      "public, s-maxage=90, stale-while-revalidate=600, stale-if-error=86400"
    );
  } else if (isDocumentNav) {
    // Crawlers always get a fresh render (and a longer edge TTL).
    response.headers.set("Cache-Control", "public, s-maxage=300, stale-while-revalidate=900");
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-touch-icon.png|sw.js).*)"],
};
