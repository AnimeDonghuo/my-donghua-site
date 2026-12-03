import { NextResponse } from "next/server";
import {
  banIp,
  clearBan,
  decoyResponse,
  getClientIpFromHeaders,
  isBanned,
  TRAP_PATH_REGEX,
} from "@/lib/honeypot";
import {
  getOriginAuthSecret,
  hasValidOriginAuth,
  isOriginAuthExempt,
} from "@/lib/origin-auth";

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

/* ------------------------------------------------------------------ */
/* Edge-safe helpers (no Node built-ins: middleware runs on the edge)  */
/* ------------------------------------------------------------------ */

/** Methods a document/page route may answer. Anything else is a 405. */
const PAGE_METHODS = ["GET", "HEAD", "OPTIONS"];
/** Never allowed, anywhere (TRACE/TRACK enable cross-site tracing tricks). */
const FORBIDDEN_METHODS = new Set(["TRACE", "TRACK", "CONNECT"]);

/** Max API request body we are willing to read (protects the 512 MB container). */
const MAX_API_BODY_BYTES = 1024 * 1024; // 1 MB

/**
 * Small in-memory sliding-window limiter for the edge. One bucket per
 * `<bucket>:<ip>` so a hot endpoint cannot starve the others.
 */
const edgeBuckets = new Map();
function edgeRateLimit(key, limit, windowMs) {
  const now = Date.now();
  let rec = edgeBuckets.get(key);
  if (!rec || now - rec.start > windowMs) {
    if (edgeBuckets.size >= 5000) {
      for (const [k, v] of edgeBuckets) {
        if (now - v.start > v.windowMs) edgeBuckets.delete(k);
        if (edgeBuckets.size < 4500) break;
      }
      if (edgeBuckets.size >= 5000) {
        const oldest = edgeBuckets.keys().next().value;
        if (oldest) edgeBuckets.delete(oldest);
      }
    }
    rec = { start: now, windowMs, count: 0 };
    edgeBuckets.set(key, rec);
  }
  rec.count += 1;
  if (rec.count > limit) {
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((rec.start + windowMs - now) / 1000)) };
  }
  return { allowed: true, retryAfter: 0 };
}

function allowHeaderFor(pathname) {
  return pathname.startsWith("/api/") ? "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS" : PAGE_METHODS.join(", ");
}

/** 405 with an explicit Allow header (RFC 9110). */
function methodNotAllowed(request, pathname) {
  const allow = allowHeaderFor(pathname);
  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: `Method ${request.method} is not allowed on this endpoint.` },
      { status: 405, headers: { Allow: allow, "Cache-Control": "no-store" } }
    );
  }
  return new NextResponse(
    `<!doctype html><html><head><meta charset="utf-8"><title>405 Method Not Allowed</title></head>` +
      `<body style="font-family:system-ui;background:#09090b;color:#e4e4e7;padding:48px">` +
      `<h1 style="margin:0 0 8px">405 — Method Not Allowed</h1>` +
      `<p style="color:#a1a1aa"><code>${request.method}</code> is not supported here. Allowed: ${allow}</p>` +
      `<p><a style="color:#fb923c" href="/">Go to the homepage</a></p></body></html>`,
    { status: 405, headers: { Allow: allow, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }
  );
}

export function middleware(request) {
  const { pathname } = request.nextUrl;

  // ---- CLOUDFLARE -> ORIGIN AUTHENTICATION (opt-in) ------------------------
  // The public `*.koyeb.app` hostname can be hit directly, where `CF-Ray` and
  // `CF-Connecting-IP` are just client-writable headers. When ORIGIN_AUTH_SECRET
  // is configured, a Cloudflare Request Header Transform Rule stamps
  // `X-Origin-Auth` on every edge request (overwriting any client value), so
  // requests that bypass Cloudflare are refused outright.
  const originSecret = getOriginAuthSecret();
  if (
    originSecret &&
    !isOriginAuthExempt(pathname) &&
    !hasValidOriginAuth(request.headers, originSecret)
  ) {
    return new NextResponse("Forbidden", {
      status: 403,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex",
      },
    });
  }

  const ua = request.headers.get("user-agent") || "";
  const ip = getClientIpFromHeaders(request.headers);
  const isTrustedBot = ALLOWED_BOTS_REGEX.test(ua);
  const isApi = pathname.startsWith("/api/");

  // ---- HTTP METHOD HYGIENE ------------------------------------------------
  // 1. TRACE/TRACK/CONNECT are always refused (cross-site tracing / tunnelling).
  // 2. Document routes only answer GET/HEAD/OPTIONS — a POST/PUT/DELETE to `/`
  //    must never render the homepage with 200.
  // 3. OPTIONS on a page answers 204 with an Allow header; API routes keep
  //    their own OPTIONS implementation (CORS-preflight).
  // 4. Large API bodies are rejected before they are parsed.
  const method = request.method.toUpperCase();
  if (FORBIDDEN_METHODS.has(method)) {
    return methodNotAllowed(request, pathname);
  }
  if (!isApi && method === "OPTIONS") {
    return new NextResponse(null, {
      status: 204,
      headers: { Allow: PAGE_METHODS.join(", "), "Cache-Control": "no-store" },
    });
  }
  if (!isApi && !PAGE_METHODS.includes(method)) {
    return methodNotAllowed(request, pathname);
  }
  if (isApi && ["POST", "PUT", "PATCH"].includes(method)) {
    const declared = Number(request.headers.get("content-length") || 0);
    if (Number.isFinite(declared) && declared > MAX_API_BODY_BYTES) {
      return NextResponse.json(
        { error: "Request body too large." },
        { status: 413, headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  // ---- API RATE LIMIT (player endpoints keep their own, higher limiter) ---
  const isAdminApi = pathname.startsWith("/api/admin/");
  if (isApi && !pathname.startsWith("/api/player/")) {
    const limited = edgeRateLimit(
      isAdminApi ? `api-admin:${ip}` : `api:${ip}`,
      isAdminApi ? 120 : 180,
      60 * 1000
    );
    if (!limited.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please slow down." },
        {
          status: 429,
          headers: { "Retry-After": String(limited.retryAfter), "Cache-Control": "no-store" },
        }
      );
    }
  }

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
    // Browsers always label a cross-site request, even when a form post carries
    // no Origin header at all — so the fetch metadata is checked first.
    const fetchSite = (request.headers.get("sec-fetch-site") || "").toLowerCase();
    if (fetchSite === "cross-site") {
      return NextResponse.json({ error: "Cross-origin admin request blocked" }, { status: 403 });
    }
    const origin = request.headers.get("origin");
    // The real Host header is the authority: X-Forwarded-Host is only a fallback,
    // so a spoofed proxy header cannot whitelist a foreign Origin.
    const host = request.headers.get("host") || request.headers.get("x-forwarded-host") || "";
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

  // Admin API responses are authenticated: never let a CDN or the browser cache
  // them (the settings endpoint can contain the publishing key for an admin).
  if (isAdminApi || pathname.startsWith("/api/publish")) {
    response.headers.set("Cache-Control", "private, no-store, max-age=0, must-revalidate");
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }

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
