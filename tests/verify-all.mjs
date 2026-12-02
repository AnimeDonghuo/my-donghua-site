import fs from "node:fs";
import http from "node:http";
import { ProxyAgent, Pool, fetch as undiciFetch } from "undici";
import { formatTelegramAnnouncement } from "../lib/telegram.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { createToken } from "../lib/auth.js";

async function runTests() {
  console.log("=== Running Anime Donghuo Automated Verification Suite ===");
  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✓ PASS: ${message}`);
      passed++;
    } else {
      console.error(`  ✕ FAIL: ${message}`);
      failed++;
    }
  }

  // 1. Rate Limiting Tests
  console.log("\n1. Testing Rate Limiting System:");
  const testIp = "192.168.1.100";
  const r1 = checkRateLimit(`test:${testIp}`, 3, 5000);
  assert(r1.allowed === true && r1.remaining === 2, "First request within limit allowed");
  const r2 = checkRateLimit(`test:${testIp}`, 3, 5000);
  const r3 = checkRateLimit(`test:${testIp}`, 3, 5000);
  const r4 = checkRateLimit(`test:${testIp}`, 3, 5000);
  assert(r4.allowed === false && r4.remaining === 0, "Exceeding rate limit blocked");

  // 2. JWT Admin Token Generation
  console.log("\n2. Testing Admin JWT Token Generation:");
  process.env.JWT_SECRET = "test_super_secret_jwt_key_at_least_32_chars_long_12345";
  const token = await createToken({ role: "admin" });
  assert(typeof token === "string" && token.split(".").length === 3, "Valid signed HS256 JWT generated");

  // 3. Telegram Announcement Formatter Tests
  console.log("\n3. Testing Telegram Announcement Formatter:");
  const seriesAnnouncement = formatTelegramAnnouncement({
    title: "Battle Through the Heavens",
    season: 5,
    episodeNumber: 105,
    totalEpisodes: 202,
    subtitle: "English",
    quality: "4K ✨",
    contentUrl: "https://animedonghuo.com/watch/battle-through-the-heavens-season-5/105",
    apkUrl: "https://animedonghuo.com/app",
    contentType: "series",
  });

  assert(seriesAnnouncement.includes("🔥 <b>Battle Through the Heavens Season 5</b>"), "Contains formatted title and season with fire emoji");
  assert(seriesAnnouncement.includes("🟡 <b>Episode:</b> 105 (202)"), "Contains formatted episode number and total count");
  assert(seriesAnnouncement.includes("🟡 <b>Subtitle:</b> English"), "Contains subtitle info");
  assert(seriesAnnouncement.includes("🟡 <b>Quality:</b> 4K ✨"), "Contains quality with sparkle");
  // Contract: no real download link => the post must say "Watch Online" (never
  // claim a Download Link exists); with one, it says "Download Link".
  assert(
    seriesAnnouncement.includes("🔥 <b>Watch Online:</b> ⚡ Added ⚡"),
    "No download link -> Watch Online line (never a fake Download Link claim)"
  );
  const withDownload = formatTelegramAnnouncement({
    title: "Battle Through the Heavens",
    season: 5,
    episodeNumber: 105,
    contentUrl: "https://animedonghuo.com/watch/btth/105",
    apkUrl: "https://animedonghuo.com/app",
    hasDownload: true,
  });
  assert(
    withDownload.includes("🔥 <b>Download Link:</b> ⚡ Added ⚡"),
    "Real download link -> Download Link line"
  );
  assert(seriesAnnouncement.includes("▶ <b>Episode 105:</b>"), "Contains episode link");
  assert(seriesAnnouncement.includes("⬇ <b>DOWNLOAD APK:</b>"), "Contains APK link");

  // Movie Announcement Formatter
  const movieAnnouncement = formatTelegramAnnouncement({
    title: "Shrouding the Heavens: The Origin",
    subtitle: "English",
    quality: "4K",
    contentUrl: "https://animedonghuo.com/series/shrouding-the-heavens-the-origin",
    apkUrl: "https://animedonghuo.com/app",
    contentType: "movie",
  });
  assert(movieAnnouncement.includes("🔥 <b>Shrouding the Heavens: The Origin</b> [Movie]"), "Movie announcement correctly formatted");
  assert(movieAnnouncement.includes("▶ <b>Watch Movie:</b>"), "Contains watch movie action link");

  // Subtitle command variations
  const subIndo = formatTelegramAnnouncement({ title: "Test", episodeNumber: 1, subtitle: "indo", contentUrl: "#", apkUrl: "#" });
  assert(subIndo.includes("Indonesian"), "Subtitle 'indo' maps to 'Indonesian'");

  const subBoth = formatTelegramAnnouncement({ title: "Test", episodeNumber: 1, subtitle: "both", contentUrl: "#", apkUrl: "#" });
  assert(subBoth.includes("English &amp; Indonesian") || subBoth.includes("English & Indonesian"), "Subtitle 'both' maps to 'English & Indonesian'");

  // 4. Security guards
  console.log("\n4. Testing Security Guards:");
  const { TRAP_PATH_REGEX } = await import("../lib/honeypot.js");
  const traps = ["/.env", "/.env.local", "/.git/config", "/package.json", "/lib/auth.js", "/db.sql", "/backup.zip", "/middleware.js"];
  const allowed = ["/", "/admin", "/download", "/series/a", "/watch/a/1", "/robots.txt", "/sitemap.xml", "/manifest.webmanifest", "/api/search"];
  assert(traps.every((p) => TRAP_PATH_REGEX.test(p)), "Sensitive files (env/git/config/backups/logs) are trapped");
  assert(allowed.every((p) => !TRAP_PATH_REGEX.test(p)), "Legitimate routes are never trapped");

  const { isAdmin } = await import("../lib/auth.js");
  const forgedJwt = [
    Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify({ role: "admin" })).toString("base64url"),
    "",
  ].join(".");
  const forgedReq = {
    cookies: { get: () => ({ value: forgedJwt }) },
    headers: { get: () => null },
  };
  assert((await isAdmin(forgedReq)) === false, "Algorithm 'none' JWT is rejected");

  const emptyReq = { cookies: { get: () => undefined }, headers: { get: () => null } };
  assert((await isAdmin(emptyReq)) === false, "Anonymous request is not admin");

  // 5. Client-IP resolution (rate-limit / ban key spoofing)
  console.log("\n5. Testing Client-IP Resolution (header spoofing):");
  const { resolveClientIp } = await import("../lib/client-ip.js");
  const hdr = (o) => ({ get: (k) => o[k.toLowerCase()] ?? null });
  assert(resolveClientIp(hdr({ "x-forwarded-for": "1.2.3.4, 198.51.100.9" })) === "198.51.100.9", "Spoofed left-most X-Forwarded-For entry is ignored (edge hop wins)");
  assert(resolveClientIp(hdr({ "x-forwarded-for": "198.51.100.9, 10.0.0.5" })) === "198.51.100.9", "Internal proxy hop falls back to the public entry");
  assert(resolveClientIp(hdr({ "x-forwarded-for": "198.51.100.9", "cf-connecting-ip": "7.7.7.7" })) === "198.51.100.9", "CF-Connecting-IP ignored without CF-Ray (direct request)");
  assert(resolveClientIp(hdr({ "x-forwarded-for": "198.51.100.9", "cf-connecting-ip": "7.7.7.7", "cf-ray": "8abc" })) === "7.7.7.7", "CF-Connecting-IP trusted behind a real Cloudflare edge");
  assert(resolveClientIp(hdr({ "x-forwarded-for": "<script>, ::::" })) === "0.0.0.0", "Junk header never becomes a limiter key");

  // 6. SSRF guards for the player proxy routes
  console.log("\n6. Testing SSRF Guards:");
  const { assertPublicTarget, looksInternalUrl } = await import("../lib/url-safety.js");
  const blockedTargets = [
    "http://127.0.0.1/",
    "http://localhost:3000/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://10.0.0.7/",
    "http://192.168.1.1/",
    "http://172.16.5.4/",
    "file:///etc/passwd",
    "http://metadata.google.internal/",
  ];
  let allBlocked = true;
  for (const target of blockedTargets) {
    try {
      await assertPublicTarget(target);
      allBlocked = false;
    } catch {}
  }
  assert(allBlocked, "Localhost / RFC1918 / metadata / non-http targets are refused");
  assert(looksInternalUrl("http://127.0.0.1:3128") === true, "Loopback proxy URL flagged");
  assert(looksInternalUrl("socks5://proxy.example.com") === true, "Non-http proxy scheme flagged");
  assert(looksInternalUrl("http://proxy.example.com:8080") === false, "Public http proxy URL allowed");

  // 7. Redirect handling / DNS / connection behaviour of safeFollowFetch
  console.log("\n7. Testing safeFollowFetch (redirects, loops, DNS, errors):");
  const { safeFollowFetch, isPrivateAddress, parseLegacyIpv4 } = await import("../lib/url-safety.js");

  const realFetch = globalThis.fetch;
  const mockFetch = (handler) => {
    globalThis.fetch = async (input, init) => handler(String(input), init);
  };
  const res = (status, location) => ({
    status,
    headers: { get: (k) => (k.toLowerCase() === "location" ? location || null : null) },
    body: { cancel: async () => {} },
    url: "",
  });

  try {
    // a) multi-hop redirect chain to a public host is followed
    let calls = 0;
    mockFetch((url) => {
      calls += 1;
      if (calls === 1) return res(302, "/step2");
      if (calls === 2) return res(301, "http://8.8.8.8/final.m3u8");
      return res(200, null);
    });
    const chained = await safeFollowFetch("http://93.184.216.34/a.m3u8");
    assert(chained?.status === 200 && calls === 3, "Public redirect chain is followed hop by hop");

    // b) redirect to a private / metadata address is refused
    mockFetch(() => res(302, "http://169.254.169.254/latest/meta-data/"));
    assert((await safeFollowFetch("http://93.184.216.34/b.m3u8")) === null, "Redirect to cloud-metadata address refused");
    mockFetch(() => res(302, "http://127.0.0.1:8080/internal"));
    assert((await safeFollowFetch("http://93.184.216.34/c.m3u8")) === null, "Redirect to loopback refused");

    // c) redirect loop terminates instead of hanging
    let loopCalls = 0;
    mockFetch(() => {
      loopCalls += 1;
      return res(302, "/again");
    });
    assert((await safeFollowFetch("http://93.184.216.34/loop.m3u8")) === null && loopCalls <= 4, "Redirect loop stops after max hops");

    // d) unparsable Location / relative escape
    mockFetch(() => res(302, "http://[::1]/"));
    assert((await safeFollowFetch("http://93.184.216.34/d.m3u8")) === null, "IPv6 loopback redirect refused");

    // e) connection error propagates (callers handle it) instead of returning junk
    mockFetch(() => {
      throw new Error("ECONNREFUSED");
    });
    let threw = false;
    try {
      await safeFollowFetch("http://93.184.216.34/e.m3u8");
    } catch {
      threw = true;
    }
    assert(threw, "Connection error is surfaced, not swallowed into a fake success");

    // f) DNS failure for an unresolvable host
    mockFetch(() => res(200, null));
    assert((await safeFollowFetch("http://definitely-not-a-real-host.invalid/x")) === null, "Unresolvable host refused");

    // g) initial literal private target refused before any request
    let touched = false;
    mockFetch(() => {
      touched = true;
      return res(200, null);
    });
    assert((await safeFollowFetch("http://192.168.0.10/x")) === null && touched === false, "Private initial URL refused without a request");
  } finally {
    globalThis.fetch = realFetch;
  }

  // 8. Address classification (legacy IPv4 + IPv4-mapped IPv6)
  console.log("\n8. Testing address classification:");
  const privateAddresses = [
    "127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "224.0.0.1", "239.255.255.250", "255.255.255.255",
    "198.51.100.7", "203.0.113.9", "192.0.2.5",
    "::1", "::", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a00:1",
    "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "2001:db8::1",
    "64:ff9b::7f00:1", "2002:7f00:0001::", "::ffff:127.0.0.1%eth0",
    "2130706433", "0x7f000001", "0177.0.0.1", "127.1", "not-an-ip",
  ];
  const publicAddresses = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "104.16.0.1"];
  assert(privateAddresses.every((ip) => isPrivateAddress(ip)), "Private/loopback/link-local/multicast/reserved are all detected");
  assert(publicAddresses.every((ip) => !isPrivateAddress(ip)), "Public addresses are not misclassified");
  assert(
    parseLegacyIpv4("2130706433") === "127.0.0.1" &&
      parseLegacyIpv4("0x7f000001") === "127.0.0.1" &&
      parseLegacyIpv4("0177.0.0.1") === "127.0.0.1" &&
      parseLegacyIpv4("127.1") === "127.0.0.1",
    "Legacy IPv4 spellings resolve to 127.0.0.1 and are blocked"
  );

  // 9. Edge-hop identity (secondary rate-limit bucket on the login route)
  console.log("\n9. Testing edge-hop identity:");
  const { getEdgeHopIp } = await import("../lib/client-ip.js");
  const hdrs = (obj) => ({ get: (k) => obj[Object.keys(obj).find((x) => x.toLowerCase() === k.toLowerCase())] ?? "" });
  assert(
    getEdgeHopIp(hdrs({ "X-Forwarded-For": "203.0.113.9, 162.158.1.1" })) === "162.158.1.1",
    "Edge hop is the right-most forwarded entry (not the client-controlled one)"
  );
  assert(
    getEdgeHopIp(hdrs({ "X-Forwarded-For": "9.9.9.9, 1.1.1.1" })) === "1.1.1.1" &&
      getEdgeHopIp(hdrs({ "X-Forwarded-For": "junk, <script>" })) === "" &&
      getEdgeHopIp(hdrs({})) === "",
    "Junk / missing forwarded entries never become a limiter key"
  );

  // 10. Pool proxy connection pinning (DNS + peer address, including reconnects)
  console.log("\n10. Testing pool proxy connection guards:");
  const { pinnedLookup, pinnedProxyConnect } = await import("../lib/url-safety.js");
  const cb = (fn, ...args) => new Promise((resolve) => fn(...args, (err, out) => resolve({ err, out })));

  const lookupLoopback = await cb(pinnedLookup, "localhost", { all: true });
  assert(
    Boolean(lookupLoopback.err) && /public address/i.test(lookupLoopback.err.message),
    "Proxy hostname resolving to loopback is refused by the pinned resolver"
  );
  const lookupLoopbackAll = await cb(pinnedLookup, "localhost", {});
  assert(Boolean(lookupLoopbackAll.err), "Pinned resolver refuses loopback without the { all } flag too");

  const proxyServer = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end("proxied");
  });
  await new Promise((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
  const proxyPort = proxyServer.address().port;

  const literal = await cb(pinnedProxyConnect, { hostname: "127.0.0.1", port: proxyPort, protocol: "http:" });
  assert(
    Boolean(literal.err) && /non-public address/i.test(literal.err.message) && !literal.out,
    "Connection-level check refuses a literal private proxy address (lookup is never called for IPs)"
  );
  const byName = await cb(pinnedProxyConnect, { hostname: "localhost", port: proxyPort, protocol: "http:" });
  assert(Boolean(byName.err), "Connection-level check refuses a hostname that resolves to loopback");
  const reconnect = await cb(pinnedProxyConnect, { hostname: "127.0.0.1", port: proxyPort, protocol: "http:" });
  assert(
    Boolean(reconnect.err) && /non-public address/i.test(reconnect.err.message),
    "Reconnect is re-validated (guard runs per socket, not once per agent)"
  );
  proxyServer.close();

  const proxyAgent = new ProxyAgent({
    uri: `http://127.0.0.1:${proxyPort}`,
    connections: 4,
    clientFactory: (origin) => new Pool(origin, { connections: 4, connect: pinnedProxyConnect }),
  });
  let tunneled = false;
  try {
    const res = await undiciFetch("http://93.184.216.34/x", { dispatcher: proxyAgent });
    tunneled = true;
    await res.body?.cancel?.().catch(() => {});
  } catch {}
  await proxyAgent.close().catch(() => {});
  assert(!tunneled, "ProxyAgent cannot open a CONNECT tunnel through an internal proxy URL");

  const { fetchViaProxy } = await import("../lib/dm-proxy.js");
  assert(
    (await fetchViaProxy(`http://127.0.0.1:${proxyPort}`, "http://93.184.216.34/x")) === null,
    "fetchViaProxy refuses an internal proxy URL before dialling"
  );

  // 11. Cloudflare -> origin authentication (opt-in gate)
  console.log("\n11. Testing origin authentication:");
  const {
    hasValidOriginAuth,
    isOriginAuthExempt,
    isOriginAuthEnabled,
    constantTimeEqual,
    ORIGIN_AUTH_HEADER,
  } = await import("../lib/origin-auth.js");
  const ohdrs = (obj) => ({ get: (k) => obj[Object.keys(obj).find((x) => x.toLowerCase() === k.toLowerCase())] ?? "" });

  assert(!isOriginAuthEnabled("") && hasValidOriginAuth(ohdrs({}), ""), "Gate is disabled (no behaviour change) when no secret is configured");
  assert(!hasValidOriginAuth(ohdrs({}), "s3cret"), "Missing origin header is rejected when a secret is configured");
  assert(!hasValidOriginAuth(ohdrs({ [ORIGIN_AUTH_HEADER]: "wrong" }), "s3cret"), "Wrong origin header is rejected");
  assert(!hasValidOriginAuth(ohdrs({ [ORIGIN_AUTH_HEADER]: "s3cret-but-longer" }), "s3cret"), "Longer guess is rejected");
  assert(hasValidOriginAuth(ohdrs({ "X-Origin-Auth": "s3cret" }), "s3cret"), "Matching origin header (any casing) is accepted");
  assert(
    isOriginAuthExempt("/api/health") && isOriginAuthExempt("/api/health/") && !isOriginAuthExempt("/") &&
      !isOriginAuthExempt("/api/healthz") && !isOriginAuthExempt("/api/admin/stats"),
    "Only the liveness probe is exempt from the origin gate"
  );
  assert(
    constantTimeEqual("abc", "abc") && !constantTimeEqual("abc", "abd") && !constantTimeEqual("", "") &&
      !constantTimeEqual("abc", "abcd"),
    "Secret comparison is strict (empty never matches)"
  );

  // 12. Player control contract (buttons exist, are wired, and nothing floats over the video)
  console.log("\n12. Testing player control contract:");
  const playerSrc = fs.readFileSync(new URL("../components/VideoPlayer.jsx", import.meta.url), "utf8");

  assert(!/setCssRotate/.test(playerSrc), "No reference to the removed css-rotate state (used to throw on fullscreen exit)");
  assert(
    /onClick=\{handleToggleFullscreen\}/.test(playerSrc) && /function handleToggleFullscreen/.test(playerSrc),
    "Fullscreen/rotate button is wired to its handler"
  );
  assert(
    /qualityHost && !isMp4ListMode/.test(playerSrc) && /createPortal\(/.test(playerSrc),
    "Quality selector is portalled into the action row instead of floating over the video"
  );
  assert(
    !/className="absolute top-3 right-3 z-30"/.test(playerSrc),
    "No player control is absolutely positioned over the video area (would cover the native speaker/fullscreen buttons)"
  );
  assert(
    !/Use own player/.test(playerSrc) && !/Using Dailymotion&#x27;s own player|Using Dailymotion's own player/.test(playerSrc),
    "No 'switch player' hint banner is shown to visitors"
  );
  assert(
    !/setUseProxySegments\(true\);\s*\n\s*\} else \{\s*\n\s*setDmMode/.test(playerSrc),
    "A failed direct stream goes straight to the Dailymotion player (no extra retry delay)"
  );
  const bareHandlers = [...playerSrc.matchAll(/onClick=\{(\w+)\}/g)].map((m) => m[1]);
  const definedHandlers = new Set([
    ...playerSrc.matchAll(/function (\w+)\(/g),
    ...playerSrc.matchAll(/const (\w+) = (?:async )?\(/g),
  ].map((m) => m[1]));
  const dangling = [...new Set(bareHandlers)].filter((name) => !definedHandlers.has(name));
  assert(dangling.length === 0, `Every onClick handler resolves to a definition (dangling: ${dangling.join(", ") || "none"})`);

  // 13. Dailymotion extraction tries hosts that are not IP-blocked for servers
  console.log("\n13. Testing Dailymotion extraction routes:");
  const dmSrc = fs.readFileSync(new URL("../lib/dm-hls.js", import.meta.url), "utf8");
  assert(
    /const DM_GEO_BASE = "https:\/\/geo\.dailymotion\.com"/.test(dmSrc),
    "Embed host (geo.dailymotion.com) is used for player metadata"
  );
  assert(
    /\[DM_GEO_BASE, DM_BASE\]\.map\(/.test(dmSrc) && /Promise\.all\(/.test(dmSrc),
    "Both metadata hosts are queried in parallel (fast failover, no extra spinner)"
  );
  assert(
    /embed\/video\/\$\{encodeURIComponent\(videoId\)\}/.test(dmSrc) && /\.m3u8/.test(dmSrc),
    "Embed-page HLS scrape exists as a no-API fallback"
  );

  // 14. Link inspector (admin "open this link like a browser, follow redirects")
  console.log("\n14. Testing link inspector:");
  const { inspectLink } = await import("../lib/link-check.js");
  const realFetch2 = globalThis.fetch;
  const htmlRes = (status, body, headers = {}) => ({
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    body: body === null ? null : {
      getReader: () => {
        let sent = false;
        return {
          read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new TextEncoder().encode(body) })),
          cancel: async () => {},
        };
      },
      cancel: async () => {},
    },
  });

  try {
    // a) redirect chain then a normal page
    let calls = 0;
    globalThis.fetch = async (input) => {
      calls += 1;
      if (calls === 1) return htmlRes(302, null, { location: "/step-two" });
      if (calls === 2) return htmlRes(301, null, { location: "http://8.8.8.8/final" });
      return htmlRes(200, "<html><head><title>Prank Page</title></head><body><h1>Hello friend</h1></body></html>", {
        "content-type": "text/html; charset=utf-8",
      });
    };
    const chainRes = await inspectLink("http://93.184.216.34/start");
    assert(chainRes.ok && chainRes.status === 200, "Link inspector reaches the final page");
    assert(chainRes.chain.length === 3 && chainRes.chain[0].status === 302 && chainRes.chain[1].location === "http://8.8.8.8/final", "Every redirect hop is reported");
    assert(chainRes.finalUrl === "http://8.8.8.8/final" && chainRes.redirected === true, "Final URL after redirects is reported");
    assert(chainRes.title === "Prank Page" && /Hello friend/.test(chainRes.preview), "Page title and text preview are extracted");

    // b) redirect into a private/metadata address is refused
    globalThis.fetch = async () => htmlRes(302, null, { location: "http://169.254.169.254/latest/meta-data/" });
    const blockedRes = await inspectLink("http://93.184.216.34/go");
    assert(!blockedRes.ok && /Blocked destination/i.test(blockedRes.error), "Redirect to metadata/private address is refused");

    // c) redirect loop is bounded
    globalThis.fetch = async () => htmlRes(302, null, { location: "/loop" });
    const loopRes = await inspectLink("http://93.184.216.34/loop");
    assert(!loopRes.ok && /Too many redirects/i.test(loopRes.error) && loopRes.chain.length === 7, "Redirect loop stops at the hop limit");

    // d) connection error is reported, not thrown
    globalThis.fetch = async () => {
      const err = new Error("fetch failed");
      err.cause = { code: "ECONNREFUSED" };
      throw err;
    };
    const connRes = await inspectLink("http://93.184.216.34/dead");
    assert(!connRes.ok && /ECONNREFUSED/.test(connRes.error), "Connection errors are returned as a readable status");

    // e) bad input / unsupported scheme
    assert((await inspectLink("not a url")).error === "Invalid URL", "Invalid URLs are rejected");
    assert(/http/i.test((await inspectLink("file:///etc/passwd")).error), "Non-http schemes are rejected");

    // f) broken link (404) is reported as failed but keeps its status
    globalThis.fetch = async () => htmlRes(404, "<title>Not found</title>", { "content-type": "text/html" });
    const notFound = await inspectLink("http://93.184.216.34/missing");
    assert(notFound.ok === false && notFound.status === 404, "A broken link reports its real status instead of a generic error");
  } finally {
    globalThis.fetch = realFetch2;
  }

  // 15. Link checker: proxy sweep is scoped to our own hosts
  console.log("\n15. Testing link-checker sweep scope:");
  const { isOwnInfrastructureUrl } = await import("../lib/link-check.js");
  assert(isOwnInfrastructureUrl("https://geo.dailymotion.com/player/x8lr5.html?video=x"), "Player host is sweep-eligible");
  assert(isOwnInfrastructureUrl("https://animexin.dev/series/x"), "Mirror host is sweep-eligible");
  assert(isOwnInfrastructureUrl("https://app.animedonghua.nx.kg/browse"), "Own site is sweep-eligible");
  assert(!isOwnInfrastructureUrl("https://www.wishlink.com/share/679p7u"), "Third-party share links are not sweep-eligible");
  assert(!isOwnInfrastructureUrl("https://dailymotion.com.evil.test/"), "Look-alike domains are not sweep-eligible");
  process.env.LINK_CHECK_SWEEP_EXTRA_HOSTS = "judge-demo.dev, another.example";
  assert(isOwnInfrastructureUrl("https://judge-demo.dev/start"), "An owner-approved domain added via env becomes sweep-eligible");
  assert(isOwnInfrastructureUrl("https://sub.another.example/x"), "Subdomains of an approved domain are eligible");
  assert(!isOwnInfrastructureUrl("https://judge-demo.dev.evil.test/"), "Env allowlist cannot be spoofed with a look-alike host");
  delete process.env.LINK_CHECK_SWEEP_EXTRA_HOSTS;
  assert(!isOwnInfrastructureUrl("https://judge-demo.dev/start"), "Removing the env entry removes sweep access again");
  const adminSrc = fs.readFileSync(new URL("../app/admin/page.jsx", import.meta.url), "utf8");
  assert(/async function lcRunSweep\(targetUrl\)/.test(adminSrc), "One shared sweep runner is used by every sweep button");
  assert(/lcRunSweep\(lcResult\.finalUrl\)/.test(adminSrc), "A refused link can still have its resolved destination swept");
  assert(!/!lcCanSweep\(lcUrl\.trim\(\)\)/.test(adminSrc), "Try-all is no longer hard-gated in the UI (server decides per link)");
  assert(adminSrc.includes("lcRunSweep(lcResult.finalUrl)"), "Destination-sweep button is offered for the resolved destination");
  assert(/hops followed/.test(adminSrc) && /row\.chain\.map/.test(adminSrc), "Each swept proxy can expand the redirect chain it followed");
  assert(/reached \$\{lcHostOf\(row\.finalUrl\)\}/.test(adminSrc), "Each swept proxy reports the destination host it reached");
  assert(/landed on a Dailymotion host/.test(adminSrc) && /reached another host/.test(adminSrc), "Sweep summary separates player hosts from any other destination");
  assert(/const \[lcTotal, setLcTotal\]/.test(adminSrc) && /const \[lcRunning, setLcRunning\]/.test(adminSrc), "Sweep tracks its total and the proxy currently being tried");
  assert(/bg-emerald-500 transition-all/.test(adminSrc) && /bg-red-500 transition-all/.test(adminSrc), "Progress bar fills green for passes and red for failures");
  assert(/setLcRunning\(proxy\)/.test(adminSrc) && /animate-pulse/.test(adminSrc), "Proxies are shown one by one while the run is in progress");
  assert(/const \[lcCount, setLcCount\] = useState\(""\)/.test(adminSrc), "The proxy count box is blank by default (blank = the whole pool)");
  assert(/wanted > 0 \? saved\.slice\(0, wanted\) : saved/.test(adminSrc), "An empty count sweeps every saved proxy, a number caps it");
  assert(!/Math\.min\(60/.test(adminSrc), "No hidden 60-proxy cap in the UI");
  const libSrc2 = fs.readFileSync(new URL("../lib/link-check.js", import.meta.url), "utf8");
  assert(/animedonghua\.nx\.kg/.test(adminSrc) && /animedonghua\.nx\.kg/.test(libSrc2), "UI host list and server host list agree on our own domain");
  const routeSrc = fs.readFileSync(new URL("../app/api/admin/link-check/route.js", import.meta.url), "utf8");
  assert(/mode === "all"/.test(routeSrc) && /sweepBlocked: true/.test(routeSrc), "Refused sweeps answer 403 with a reason");
  assert(/detectReferralAttribution/.test(routeSrc) && /hop/.test(routeSrc), "Every redirect hop of a swept link is inspected for attribution");
  // 16. Stay-active check: wait, then re-request the same route
  console.log("\n16. Testing stay-active (hold) probe:");
  const realFetch3 = globalThis.fetch;
  try {
    // a) second request succeeds after the wait window
    let seq = 0;
    globalThis.fetch = async () => {
      seq += 1;
      return seq === 1 ? htmlRes(200, "<title>Live</title>", { "content-type": "text/html" }) : htmlRes(200, null, {});
    };
    const held = await inspectLink("http://93.184.216.34/x", { holdMs: 300 });
    assert(held.stayActive === true && held.stayStatus === 200, "Session that survives the wait window is reported active");
    assert(held.holdMs === 300 && typeof held.stayMs === "number", "Wait window and re-check latency are reported");
    assert(seq === 2, "Exactly one extra request is made for the stay-active test");

    // b) connection dies during the wait window
    seq = 0;
    globalThis.fetch = async () => {
      seq += 1;
      if (seq === 1) return htmlRes(200, "<title>Live</title>", { "content-type": "text/html" });
      const err = new Error("fetch failed");
      err.cause = { code: "ECONNRESET" };
      throw err;
    };
    const dropped = await inspectLink("http://93.184.216.34/x", { holdMs: 200 });
    assert(dropped.stayActive === false && /ECONNRESET/.test(dropped.stayError), "A proxy that drops its session is reported as failed");

    // c) hold is clamped and off by default
    seq = 0;
    globalThis.fetch = async () => {
      seq += 1;
      return htmlRes(200, "<title>Live</title>", { "content-type": "text/html" });
    };
    const noHold = await inspectLink("http://93.184.216.34/x");
    assert(noHold.stayActive === null && seq === 1, "Stay-active test is off unless requested (one request only)");
    const clamped = await inspectLink("http://93.184.216.34/x", { holdMs: 999999 });
    assert(clamped.holdMs === 8000, "Wait window is clamped to 8s");
  } finally {
    globalThis.fetch = realFetch3;
  }

  // 17. Referral/affiliate detection for sweeps
  console.log("\n17. Testing referral attribution detection:");
  const { detectReferralAttribution } = await import("../lib/link-check.js");
  assert(detectReferralAttribution("https://fakegmail.vercel.app/").detected === false, "A plain site link is sweep-eligible");
  assert(detectReferralAttribution("https://www.amazon.in/dp/B0HKG6WT5N").detected === false, "A plain product URL without a tag is sweep-eligible");
  const tagged = detectReferralAttribution("https://www.amazon.in/dp/B0HKG6WT5N?tag=wishlink_1345698-21");
  assert(tagged.detected === true && /tag=/.test(tagged.reason), "Amazon affiliate tag is detected");
  assert(detectReferralAttribution("https://www.wishlink.com/share/6p8u6s").detected === true, "Affiliate link-service hosts are detected");
  assert(detectReferralAttribution("https://shop.example.com/?aff_id=99").detected === true, "aff_id style params are detected");
  assert(detectReferralAttribution("https://example.com/?affiliate=abc").detected === true, "affiliate params are detected");
  assert(detectReferralAttribution("https://example.com/?referral_code=77").detected === true, "referral_code params are detected");
  assert(detectReferralAttribution("https://example.com/?ref=nav_logo").detected === false, "Harmless ref= navigation params are not flagged");

  console.log(`\n=== Verification Results: ${passed} Passed, ${failed} Failed ===`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
