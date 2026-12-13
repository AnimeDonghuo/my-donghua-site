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
  assert(!isOwnInfrastructureUrl("https://www.votka.com/share/679p7u"), "Third-party share links are not sweep-eligible");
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
  assert(
    /const list = wanted > 0 \? ordered\.slice\(0, wanted\)/.test(adminSrc) &&
      /: ordered\.map\(\(p\) => p\.url\)/.test(adminSrc),
    "An empty count sweeps every saved proxy, a number caps it"
  );
  assert(
    /a\.status === "online" \? 0 : 1/.test(adminSrc),
    "The sweep tries the proxies known to be online first, offline ones after"
  );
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
  assert(detectReferralAttribution("https://www.votka.com/share/6p8u6s").detected === true, "Affiliate link-service hosts are detected");
  assert(detectReferralAttribution("https://shop.example.com/?aff_ijd=99").detected === true, "aff_id style params are detected");
  assert(detectReferralAttribution("https://example.com/?affiliahjte=abc").detected === true, "affiliate params are detected");
  assert(detectReferralAttribution("https://example.com/?referhfral_code=77").detected === true, "referral_code params are detected");
  assert(detectReferralAttribution("https://example.com/?reeeef=nav_logo").detected === false, "Harmless ref= navigation params are not flagged");

  // 18. Anime4i grouped episodes + source-page metadata (separate from AnimeXin)
  console.log("\n18. Testing Anime4i grouped episodes and source metadata:");
  const {
    detectPageUnit,
    deriveSeriesName,
    planUnitNumbers,
    parseSeriesTotals,
    unitLabel,
  } = await import("../lib/scrape-units.js");
  const {
    resolveAnime4iSeries,
    isAnime4iUrl,
    parseAnime4iEpisodesFromHtml,
    parseAnime4iWatchUnit,
    summarizeAnime4iUnits,
  } = await import("../lib/anime4i-reader.js");
  const { readSourceMetadata, parseSeriesIndex } = await import("../lib/source-reader.js");

  // a) A block page stays a block — it is never expanded into 1..10
  const block = detectPageUnit({ title: "I Am the Fated Villain Episode 1-10 English Subtitles" });
  assert(
    block?.isBlock === true && block.start === 1 && block.end === 10,
    "A grouped episode page is detected as one block (1-10), not ten episodes"
  );
  assert(unitLabel(block) === "Episode 1-10", "The block keeps its real label 'Episode 1-10'");

  const single = detectPageUnit({ title: "I Am the Fated Villain Episode 43 English Subtitles" });
  assert(
    single?.isBlock === false && single.start === 43 && single.end === 43,
    "A single episode page is detected as one episode"
  );
  const dashRange = detectPageUnit({ slug: "i-am-the-fated-villain-episode-1-10-english-subtitles" });
  assert(
    dashRange?.isBlock === true && dashRange.end === 10,
    "The range is read from the URL slug as well as the title"
  );
  assert(
    deriveSeriesName("I Am the Fated Villain Episode 1-10 English Subtitles | Anime4i") ===
      "I Am the Fated Villain",
    "The series name is separated from the episode marker and the site suffix"
  );
  assert(
    parseSeriesTotals("To EP 43 All 60 EPs").totalEpisodes === 60 &&
      parseSeriesTotals("To EP 43 All 60 EPs").releasedEpisodes === 43,
    "Episode totals are read from the page ('43 / 60 EPs')"
  );

  // b) Anime4i URLs resolve to the details page even when an episode link is pasted
  assert(
    resolveAnime4iSeries("https://anime4i.com/i-am-the-fated-villain-episode-1-10-english-subtitles")
      ?.seriesUrl === "https://anime4i.com/anime/i-am-the-fated-villain",
    "An episode link resolves to its Anime4i series page"
  );
  assert(
    isAnime4iUrl("https://anime4i.com/anime/x") && !isAnime4iUrl("https://animexin.dev/x"),
    "Only Anime4i hosts are accepted by the Anime4i reader"
  );

  // c) The real Anime4i list (3 blocks + the singles that follow them)
  const a4iHtml = `
    <ul class="eplister">
      <li><a href="https://anime4i.com/i-am-the-fated-villain-episode-43-english-subtitles">
        <div class="epl-num">43</div><div class="epl-title">I Am the Fated Villain Episode 43 English Subtitles</div></a></li>
      <li><a href="https://anime4i.com/i-am-the-fated-villain-episode-31-english-subtitles">
        <div class="epl-num">31</div><div class="epl-title">I Am the Fated Villain Episode 31 English Subtitles</div></a></li>
      <li><a href="https://anime4i.com/i-am-the-fated-villain-episode-21-30-english-subtitles">
        <div class="epl-num">21-30</div><div class="epl-title">I Am the Fated Villain Episode 21-30 English Subtitles</div></a></li>
      <li><a href="https://anime4i.com/i-am-the-fated-villain-episode-1-10-english-subtitles">
        <div class="epl-num">1-10</div><div class="epl-title">I Am the Fated Villain Episode 1-10 English Subtitles</div></a></li>
    </ul>`;
  const a4iUnits = parseAnime4iEpisodesFromHtml(a4iHtml, "https://anime4i.com/anime/i-am-the-fated-villain");
  assert(
    a4iUnits.length === 4 && a4iUnits.filter((u) => u.isBlock).length === 2,
    "The Anime4i list yields exactly the 4 pages that exist (2 of them grouped)"
  );
  const summary = summarizeAnime4iUnits(a4iUnits);
  assert(
    summary.pages === 4 && summary.blocks === 2 && summary.latest === 43,
    "The Anime4i summary counts real pages, grouped pages and the latest episode"
  );
  const watchUnit = parseAnime4iWatchUnit(
    `<h1 class="entry-title">I Am the Fated Villain Episode 1-10 English Subtitles</h1>
     <p><strong>You are watching I Am the Fated Villain Episode 1-10 English Subtitles</strong></p>`,
    "https://anime4i.com/i-am-the-fated-villain-episode-1-10-english-subtitles"
  );
  assert(
    watchUnit?.isBlock === true && watchUnit.end === 10,
    "A watch page is labelled with its own block, not with a single episode number"
  );

  // d) A block never steals an episode number that already exists
  const planned = planUnitNumbers(
    a4iUnits,
    Array.from({ length: 43 }, (_, i) => ({ number: i + 1, title: `Episode ${i + 1}` }))
  );
  assert(
    planned.every((u) => !(u.isBlock && u.number >= 1 && u.number <= 43)),
    "A grouped entry takes a free post number instead of colliding with a real episode"
  );
  assert(
    planned.find((u) => u.end === 43)?.number === 43,
    "A single episode keeps its own number"
  );
  const rerun = planUnitNumbers(a4iUnits, planned.map((u) => ({ number: u.number, title: u.label })));
  assert(
    rerun.every((u, i) => u.number === planned[i].number),
    "Re-running the same series reuses the same numbers (no duplicates)"
  );

  // e) Metadata straight from the page, for titles the free APIs do not have
  const meta = readSourceMetadata(
    `<html><head><title>I Am the Fated Villain | Anime4i</title>
      <meta property="og:image" content="https://i1.wp.com/anime4i.com/poster.jpg">
      <meta property="og:description" content="Gu Changge awakens in a mysterious cultivation world and refuses his fate.">
     </head><body>
      <h1 class="entry-title">I Am the Fated Villain</h1>
      <div class="alternative">The Heavenly Fate Villain, Wo! Tianming Da Fanpai</div>
      <div class="spe"><span><b>Status:</b> Ongoing</span><span><b>Studio:</b> Qiji Animation</span>
        <span><b>Released:</b> Jul 15, 2026</span><span><b>Type:</b> ONA</span>
        <span><b>Episodes:</b> 60</span></div>
      <a href="/genres/action">Action</a><a href="/genres/cultivation">Cultivation</a>
      <a href="/genres/action">Action</a>
     </body></html>`,
    "https://anime4i.com/anime/i-am-the-fated-villain"
  );
  assert(meta.title === "I Am the Fated Villain", "Source metadata reads the page title");
  assert(
    meta.cover === "https://i1.wp.com/anime4i.com/poster.jpg",
    "Source metadata reads the poster from the page"
  );
  assert(
    meta.altTitle.includes("The Heavenly Fate Villain"),
    "Source metadata reads the alternative titles"
  );
  assert(
    meta.genres.length === 2 && meta.genres.includes("Action"),
    "Source metadata reads genres once each"
  );
  assert(
    meta.status === "Ongoing" && meta.releaseYear === 2026 && meta.studio === "Qiji Animation",
    "Source metadata reads status, year and studio"
  );
  assert(meta.totalEpisodes === 60, "Source metadata reads the episode count");

  // f) The details-page index keeps blocks and ignores other shows
  const index = parseSeriesIndex(
    `<a href="https://anime4i.com/i-am-the-fated-villain-episode-1-10-english-subtitles">Episode 1-10</a>
     <a href="https://anime4i.com/i-am-the-fated-villain-episode-43-english-subtitles">Episode 43</a>
     <a href="https://anime4i.com/other-show-episode-9-english-subtitles">Other show Episode 9</a>
     <a href="https://anime4i.com/?s=action">Search</a>`,
    "https://anime4i.com/anime/i-am-the-fated-villain"
  );
  assert(
    index.length === 2 && index.some((u) => u.isBlock && u.end === 10),
    "The series index keeps its blocks and never picks up another show"
  );

  // g) AnimeXin stays untouched by all of the above
  const animexinSrc = fs.readFileSync(new URL("../lib/animexin-scraper.js", import.meta.url), "utf8");
  assert(
    !/scrape-units|anime4i-reader|source-reader/.test(animexinSrc),
    "The AnimeXin scraper imports nothing from the Anime4i readers (it is unchanged)"
  );

  // 19. Custom scraper for titles the free APIs do not have (WeTV and friends)
  console.log("\n19. Testing the custom source scraper (WeTV-style pages):");
  const { readCustomSource, detectSourceKind } = await import("../lib/custom-source-reader.js");

  assert(
    detectSourceKind("https://wetv.vip/en/album/i1rja22ai2xfz79").kind === "wetv",
    "WeTV links are recognised by the custom scraper"
  );
  assert(
    detectSourceKind("https://anime4i.com/anime/x").kind === "anime4i" &&
      detectSourceKind("https://animexin.dev/x").kind === "animexin",
    "Known sources keep their own reader"
  );

  // The real WeTV album page as a text reader returns it (numbers glued together).
  const wetvText = `Title: The Heavenly Fate Villain - Watch Online on WeTV

# The Heavenly Fate Villain

- To EP 43

7.82026Updated to43EPAll 60 EPs

**Introduction:** Adapted from the novel of the same name on Feilu Novel Network. Gu Changge wakes up in a cultivation world only to discover he is the ultimate antagonist destined to fall at the hands of the "chosen ones".

[Play](https://wetv.vip/en/play/i1rja22ai2xfz79/w41023bfyg8)

![The Heavenly Fate Villain](https://vcover-hz-pic.wetvinfo.com/vcover_hz_pic/0/i1rja22ai2xfz791783666850076/0)

### [EP01: The Heavenly Fate Villain](https://wetv.vip/en/play/i1rja22ai2xfz79/w41023bfyg8-EP01%3A_The_Heavenly_Fate_Villain)

### [EP02: The Heavenly Fate Villain](https://wetv.vip/en/play/i1rja22ai2xfz79/u4102ttaqas-EP02%3A_The_Heavenly_Fate_Villain)
`;
  const wetv = readCustomSource(wetvText, "https://wetv.vip/en/album/i1rja22ai2xfz79");
  assert(wetv.title === "The Heavenly Fate Villain", "Custom scraper reads the title from the page");
  assert(
    wetv.cover === "https://vcover-hz-pic.wetvinfo.com/vcover_hz_pic/0/i1rja22ai2xfz791783666850076/0",
    "Custom scraper reads the real album poster"
  );
  assert(
    wetv.synopsis.startsWith("Adapted from the novel") && !/\bPlay\b\s*$/.test(wetv.synopsis),
    "Custom scraper reads the blurb without the page chrome"
  );
  assert(wetv.releaseYear === 2026, "Custom scraper reads the year even when glued to the rating");
  assert(wetv.rating === "7.8", "Custom scraper reads the rating");
  assert(
    wetv.totals.totalEpisodes === 60 && wetv.totals.releasedEpisodes === 43,
    "Custom scraper reads 'To EP 43' and 'All 60 EPs' as totals"
  );
  assert(
    wetv.units.length === 2 && wetv.units[0].start === 1 && wetv.units[1].start === 2,
    "Custom scraper lists the episode links the page really has"
  );

  // A page it cannot understand must return nothing rather than a guess
  const empty = readCustomSource("<html><body><p>nothing here</p></body></html>", "https://example.com/x");
  assert(
    !empty.cover && empty.units.length === 0,
    "An unreadable page yields no invented poster and no invented episodes"
  );

  // HTML input takes the poster from og:image
  const htmlMeta = readCustomSource(
    `<html><head><meta property="og:image" content="https://cdn.example.com/poster.jpg">
      <meta property="og:title" content="Some Donghua - Watch Online"></head>
     <body><h1>Some Donghua</h1></body></html>`,
    "https://example.com/album/x"
  );
  assert(
    htmlMeta.cover === "https://cdn.example.com/poster.jpg" && htmlMeta.title === "Some Donghua",
    "Custom scraper reads og:image and the title from HTML"
  );

  // 20. Nothing that builds may crash at runtime (undefined references)
  console.log("\n20. Testing for undefined references (build-clean, runtime-crash bugs):");
  const { execFileSync } = await import("node:child_process");
  let scopeOut = "";
  let scopeOk = true;
  try {
    scopeOut = execFileSync(
      process.execPath,
      [new URL("../scripts/scope-check.cjs", import.meta.url).pathname],
      { encoding: "utf8" }
    );
  } catch (err) {
    scopeOk = false;
    scopeOut = `${err.stdout || ""}${err.stderr || ""}`;
  }
  assert(
    scopeOk,
    `Every reference resolves to a declaration (this is the check that would have caught the live 'blockLabel is not defined' crash)${scopeOk ? "" : ` — ${scopeOut.trim().split("\n").slice(0, 4).join(" | ")}`}`
  );

  // The grouped-episode label must be reachable from BOTH the metadata function
  // and the page component — that is exactly what broke the live site.
  const watchSrc = fs.readFileSync(new URL("../app/watch/[slug]/[ep]/page.jsx", import.meta.url), "utf8");
  assert(
    /function blockLabelOf\(/.test(watchSrc) &&
      (watchSrc.match(/blockLabelOf\(/g) || []).length >= 3,
    "The grouped-episode label helper is shared by generateMetadata and the page"
  );

  // Two latent crashes that were already in the repo (found by the check above)
  const dmSrc2 = fs.readFileSync(new URL("../lib/dm-hls.js", import.meta.url), "utf8");
  assert(
    /const metaRes = await dmUpstreamFetch/.test(dmSrc2),
    "The Dailymotion token path declares metaRes before reading it"
  );
  const playerSrc2 = fs.readFileSync(new URL("../components/VideoPlayer.jsx", import.meta.url), "utf8");
  assert(
    /import \{ createPortal \} from "react-dom"/.test(playerSrc2) && /createPortal\(/.test(playerSrc2),
    "The player imports createPortal before portalling the quality selector"
  );

  // ---------------------------------------------------------------------------
  console.log("\n21. Testing the duplicate-episode cleanup (repeat imports):");
  {
    // Load the shipped helpers out of the route itself, so this tests the code
    // that actually runs, not a copy of it.
    const routeSrc = fs.readFileSync(new URL("../app/api/admin/anime4i/route.js", import.meta.url), "utf8");
    const grab = (from, to) => routeSrc.slice(routeSrc.indexOf(from), routeSrc.indexOf(to));
    const helperCode =
      grab('function blockRangeOf(title) {', '/** [1, 2, 3, 60]') +
      grab('/** [1, 2, 3, 60] -> "1-3, 60"', '/**\n * A title reduced') +
      grab("function formatNumbers(numbers = []) {", "function cleanDownloads(list) {");
    const helpers = new Function(
      helperCode + "\nreturn { compactEpisodes, numbersFromLabels, formatNumbers, titleKey };"
    )();

    const mkEp = (number, title, urls) => ({
      number,
      title,
      servers: (urls || []).map((u) => ({ name: "S", embedUrl: u })),
      downloadServers: [],
      hiddenFromLatest: true,
    });
    const docWith = (episodes) => ({
      episodes,
      dirty: false,
      markModified() {
        this.dirty = true;
      },
    });

    // The production shape: one grouped page saved again and again by re-runs.
    const broken = docWith([
      mkEp(1, "Episode 1-10", ["https://geo.dailymotion.com/player/x8lr5.html?video=a", "https://ok.ru/videoembed/1"]),
      mkEp(11, "Episode 11-20", ["https://geo.dailymotion.com/player/x8lr5.html?video=b"]),
      ...Array.from({ length: 12 }, () =>
        mkEp(1, "Episode 1-10", ["https://geo.dailymotion.com/player/x8lr5.html?video=a"])
      ),
    ]);
    const fixed = helpers.compactEpisodes(broken);
    assert(
      broken.episodes.length === 2,
      "14 stacked copies of the same episode collapse to the 2 entries the source really has"
    );
    assert(fixed.duplicateCopies === 12, "the cleanup reports every duplicate copy it merged");
    assert(broken.dirty === true, "the cleanup flags the document so .save() persists the fix");
    assert(
      broken.episodes[0].servers.length === 2 && broken.episodes[1].servers.length === 1,
      "merging duplicates keeps every player"
    );
    assert(
      new Set(broken.episodes[0].servers.map((s) => s.embedUrl)).size === broken.episodes[0].servers.length,
      "no player is stored twice after a merge"
    );
    assert(
      broken.episodes.map((e) => e.title).join("|") === "Episode 1-10|Episode 11-20",
      "the honest range labels survive the cleanup unchanged"
    );

    const again = helpers.compactEpisodes(broken);
    assert(again.changed === false, "running the cleanup twice changes nothing (re-imports stay safe)");

    const healthy = docWith([
      mkEp(1, "Episode 1-10", ["https://a/1"]),
      mkEp(11, "Episode 11-20", ["https://a/2"]),
      mkEp(43, "Episode 43", ["https://a/3"]),
    ]);
    const untouched = helpers.compactEpisodes(healthy);
    assert(
      untouched.changed === false && healthy.dirty === false && healthy.episodes.length === 3,
      "a healthy post is not written to at all"
    );

    const folded = docWith([
      mkEp(1, "Episode 1-10", ["https://a/1"]),
      mkEp(7, "Episode 7", ["https://b/7"]),
      mkEp(31, "Episode 31", ["https://c/31"]),
    ]);
    const foldedResult = helpers.compactEpisodes(folded);
    assert(
      folded.episodes.length === 2 && foldedResult.foldedSingles === 1,
      "a single inside a grouped page is folded into it, a single outside is kept"
    );
    assert(
      folded.episodes[0].servers.length === 2,
      "the folded single's player is added to the grouped entry, never dropped"
    );

    // The announcement line: AnimeXin prints "1-24"; Anime4i must read the same.
    const labels = [
      "Episode 1-10",
      "Episode 11-20",
      "Episode 21-30",
      ...Array.from({ length: 11 }, (_, i) => `Episode ${31 + i}`),
    ];
    assert(
      helpers.formatNumbers(helpers.numbersFromLabels(labels)) === "1-41",
      "3 grouped pages plus 11 singles announce as one compact range (1-41), not a list of 14 labels"
    );
    assert(
      helpers.formatNumbers(helpers.numbersFromLabels(["Episode 1-10", "Episode 21-30"])) === "1-10, 21-30",
      "a real hole in the source is announced as a hole, never filled in"
    );
    assert(
      helpers.numbersFromLabels(["Episode 1-9999"]).length === 0,
      "an absurd range is refused instead of inventing thousands of episodes"
    );

    // Board-post lookup: these titles used to create a second post for the show.
    assert(
      helpers.titleKey("God of Eternity") === helpers.titleKey("God of Eternity Season 2"),
      "a title with 'Season 2' matches the existing post instead of creating a duplicate one"
    );
    assert(
      helpers.titleKey("God of Eternity") === helpers.titleKey("God of Eternity (2026)"),
      "a title with a year in brackets matches the existing post"
    );
    assert(
      helpers.titleKey("God of Eternity") !== helpers.titleKey("God of War"),
      "two different shows are still kept apart"
    );
  }

  // ---------------------------------------------------------------------------
  console.log("\n22. Testing the Anime4i panel on a phone:");
  {
    const adminSrc = fs.readFileSync(new URL("../app/admin/page.jsx", import.meta.url), "utf8");
    assert(
      !/a4iUnits[\s\S]{0,4000}?<table/.test(adminSrc.slice(adminSrc.indexOf("a4iUnits.map"), adminSrc.indexOf("a4iUnits.map") + 9000)),
      "the Anime4i episode list is cards, not a table that crushed the title on a phone"
    );
    assert(
      /handleA4iRepair/.test(adminSrc) && /mode: "repair"/.test(adminSrc),
      "the panel can tidy posts an earlier import over-filled"
    );
    assert(
      /cleanupNote/.test(adminSrc),
      "the panel tells the admin when duplicates were merged, instead of hiding it"
    );
  }

  // ---------------------------------------------------------------------------
  console.log("\n23. Testing the AnimeXin episode list (the real Ancient God Sovereign page):");
  {
    const { parseAnimexinSeriesHtml, buildEpisodeUrlCandidates } = await import(
      "../lib/animexin-scraper.js"
    );

    // The real page mixes two slugs for ONE show: episodes 7-40 live under
    // "ancient-god-sovereign" (the show was renamed) while 1-6 stay under
    // "primeval-overlord", and episode 6 is even `/primeval-overlord-ep6/`.
    const realUrls = [
      ...Array.from({ length: 5 }, (_, i) => `https://animexin.dev/primeval-overlord-episode-${i + 1}-indonesia-english-sub/`),
      "https://animexin.dev/primeval-overlord-ep6/",
      ...Array.from({ length: 33 }, (_, i) => `https://animexin.dev/ancient-god-sovereign-episode-${i + 7}-indonesia-english-sub/`),
      "https://animexin.dev/ancient-god-sovereign-episode-40-end-indonesia-english-sub/",
    ];
    const numberFor = (url) => {
      const m = url.match(/episode-(\d{1,4})/) || url.match(/-ep(\d{1,4})\/?$/);
      return Number(m[1]);
    };
    const html = `<!DOCTYPE html><html><head><title>Ancient God Sovereign - AnimeXin</title></head><body>
      <h1 class="entry-title">Ancient God Sovereign</h1>
      <div class="eplister"><ul>
      ${realUrls.map((u) => `<li><a href="${u}">Ancient God Sovereign Episode ${numberFor(u)} Subtitle</a></li>`).join("\n")}
      <li><a href="https://animexin.dev/renegade-immortal-episode-9-indonesia-english-sub/">Other Show 9</a></li>
      </ul></div></body></html>`;

    const parsed = parseAnimexinSeriesHtml(html, "https://animexin.dev/primeval-overlord/");
    const numbers = parsed.episodes.map((e) => e.number);
    assert(numbers.length === 40, `all 40 episodes are found (found ${numbers.length})`);
    assert(
      numbers.join(",") === Array.from({ length: 40 }, (_, i) => i + 1).join(","),
      "episodes 1-40 are found with no gaps and no invented numbers"
    );
    assert(
      parsed.episodes.find((e) => e.number === 40)?.url ===
        "https://animexin.dev/ancient-god-sovereign-episode-40-end-indonesia-english-sub/",
      "episode 40 keeps the REAL url from the page (a renamed slug), not a guessed one"
    );
    assert(
      parsed.episodes.find((e) => e.number === 6)?.url === "https://animexin.dev/primeval-overlord-ep6/",
      "an episode with an unusual url (/primeval-overlord-ep6/) keeps that url"
    );
    assert(
      !parsed.episodes.some((e) => /renegade-immortal/.test(e.url)),
      "another show's episode in the same list is still ignored"
    );
    // The old behaviour is what caused "only 7 of 40": a guessed URL for ep 40.
    const guessed = buildEpisodeUrlCandidates("https://animexin.dev/primeval-overlord/", 40);
    assert(
      !guessed.includes(parsed.episodes.find((e) => e.number === 40).url),
      "the URL the old code guessed for episode 40 does not even exist (proof of the 7-of-40 bug)"
    );
  }

  // ---------------------------------------------------------------------------
  console.log("\n24. Testing proxy batch checking (25,000-line lists):");
  {
    const routeSrc = fs.readFileSync(new URL("../app/api/admin/proxies/route.js", import.meta.url), "utf8");
    assert(
      !/urls\.slice\(0, 30\)/.test(routeSrc),
      "a bulk proxy file is no longer cut down to 30 lines"
    );
    assert(
      /nextIndex/.test(routeSrc) && /checkProxyList/.test(routeSrc),
      "a big file is checked in parts and hands back a cursor instead of one giant request"
    );

    const dmSrc = fs.readFileSync(new URL("../lib/dm-proxy.js", import.meta.url), "utf8");
    assert(
      /OFFLINE_AFTER_FAILURES/.test(dmSrc) && /DEAD_AFTER_MS/.test(dmSrc),
      "a proxy is only discarded after repeated failures over a day, not after one bad check"
    );
    assert(
      /sweepOfflineProxies/.test(dmSrc) && /lastSweepAt/.test(dmSrc),
      "offline proxies are swept automatically about once a day"
    );
    assert(
      /const self = await checkDirectProbe\(\)/.test(dmSrc),
      "the sweep refuses to discard anything when the checker itself cannot reach its probe"
    );
    assert(
      /ADMIN_PROBE_URL/.test(dmSrc) && /checkDirectProbe/.test(dmSrc),
      "the self-check probes the same URL as the per-proxy check, so the two verdicts cannot disagree"
    );
    assert(
      /classifyFailure/.test(dmSrc) && /timeout|blocked|dead/.test(dmSrc),
      "failures are reported as timeout / blocked / dead, like the link checker"
    );
    assert(
      /BATCH_CONCURRENCY/.test(dmSrc) && /sliceMs/.test(dmSrc),
      "the checker bounds its sockets and its time so the site stays fast"
    );

    const adminSrc = fs.readFileSync(new URL("../app/admin/page.jsx", import.meta.url), "utf8");
    assert(
      /const PART = 4000/.test(adminSrc),
      "the panel uploads a huge file in text parts instead of one oversized request"
    );
    assert(
      /recheckAllSaved/.test(adminSrc),
      "'Re-check All' runs in parts, so it can no longer die with a JSON error"
    );
    assert(
      /export async function checkSavedProxiesSliced/.test(dmSrc) &&
        /nextIndex: nextIndex >= list\.length \? 0 : nextIndex/.test(dmSrc),
      "each Re-check slice hands back a cursor, so the next call advances instead of repeating it"
    );
    assert(
      /body: JSON\.stringify\(\{ action: "check_all", urls, start \}\)/.test(adminSrc),
      "the panel carries the list and the cursor, so a big pool is walked once"
    );
  }

  // ---------------------------------------------------------------------------
  console.log("\n25. Testing the Add Content page scraper and the batch expander:");
  {
    const adminSrc = fs.readFileSync(new URL("../app/admin/page.jsx", import.meta.url), "utf8");
    assert(
      /setImportProvider\("page"\)/.test(adminSrc),
      "the Add Content section has a page scraper next to the free APIs"
    );
    assert(
      /id: "tvmaze"/.test(adminSrc) && /id: "trakt"/.test(adminSrc),
      "more free, no-login providers are offered (TVMaze, Trakt)"
    );
    assert(
      /handleBatchExpand/.test(adminSrc) && /Expand to the whole show/.test(adminSrc),
      "the batch multi-post can expand a pasted episode link into the whole show"
    );

    const metaSrc = fs.readFileSync(new URL("../lib/metadata-importer.js", import.meta.url), "utf8");
    assert(
      /export async function searchTvmaze/.test(metaSrc) && /export async function searchTrakt/.test(metaSrc),
      "both new providers are implemented in the metadata importer"
    );
    assert(
      /export async function searchFromPage/.test(metaSrc),
      "the custom page reader is part of the same search, so one list can mix APIs and a page"
    );
  }

  console.log("\n26. Testing that batch work is not tied to one site:");
  {
    const routeSrc = fs.readFileSync(
      new URL("../app/api/admin/batch-animexin/route.js", import.meta.url),
      "utf8"
    );
    assert(
      /readAnySourcePage/.test(routeSrc),
      "the batch reader falls back to a site-independent page reader"
    );
    assert(
      /readGenericSeriesPage/.test(routeSrc),
      "a series page from any site can be expanded into its episode list"
    );
    assert(
      !/That does not look like an AnimeXin link/.test(routeSrc),
      "the batch no longer rejects links just because they are not AnimeXin"
    );

    const adminSrc = fs.readFileSync(new URL("../app/admin/page.jsx", import.meta.url), "utf8");
    assert(
      /episode links \(one per line\) from/.test(adminSrc) && /any site/.test(adminSrc),
      "the panel tells the admin that any site's links can be pasted"
    );
    assert(
      !/Mass batch — AnimeXin series/.test(adminSrc),
      "the mass batch is no longer labelled AnimeXin-only"
    );

    const generic = await import("../lib/generic-page-reader.js");
    const page = generic.extractPlayersFromPage(
      `<html><body><select><option value="https://ok.ru/videoembed/1">Ok.ru</option></select>
       <iframe src="https://player.streamwish.com/e/abc"></iframe>
       <a href="/genres/action/">Action</a></body></html>`,
      "https://example.com/show-episode-12/"
    );
    assert(
      page.length === 2 && page.some((p) => p.name === "Ok.ru"),
      "players are read from any page's real embeds, named by their host"
    );
    assert(
      generic.readEpisodeNumber("", "https://example.com/show-episode-12/") === 12,
      "the episode number is read from the page's own URL"
    );
    assert(
      generic.extractPlayersFromPage("<html><body><p>nothing</p></body></html>", "https://e.com/x/")
        .length === 0,
      "a page with no player yields no players (nothing is invented)"
    );
  }

  console.log("\n27. Testing that every saved proxy stays visible:");
  {
    const dmSrc = fs.readFileSync(new URL("../lib/dm-proxy.js", import.meta.url), "utf8");
    assert(
      /export async function recordProxyBatch/.test(dmSrc),
      "a bulk check records offline results on their entries instead of dropping them"
    );
    assert(
      /an offline saved proxy is kept|existing\) \{\s*applyResult/.test(dmSrc),
      "an offline proxy is kept and marked, not deleted after one bad check"
    );

    const adminSrc = fs.readFileSync(new URL("../app/admin/page.jsx", import.meta.url), "utf8");
    assert(
      /Saved proxies <span className="text-white">/.test(adminSrc),
      "the saved list shows a total count, so it cannot look empty"
    );
    assert(
      /chip\("online"/.test(adminSrc) && /chip\("offline"/.test(adminSrc),
      "the saved list can be filtered to the online and the offline proxies"
    );
    assert(
      /max-h-96/.test(adminSrc) && /max-h-72/.test(adminSrc) && /failures only/.test(adminSrc),
      "the saved list and the result log are tall enough to read on a phone, with a failures filter"
    );
    assert(
      /Stopped: \{dmProgress\.error\}/.test(adminSrc),
      "a run that stops says why, and keeps the results it already has"
    );
  }

  console.log("\n28. Testing that a check can never hang or freeze the panel:");
  {
    const dmSrc = fs.readFileSync(new URL("../lib/dm-proxy.js", import.meta.url), "utf8");
    assert(
      /function destroyAgent/.test(dmSrc) && /await destroyAgent\(agent\)/.test(dmSrc),
      "a proxy check tears its socket down instead of waiting for a dead proxy (the 504)"
    );
    assert(
      !/await agent\.close\(\)/.test(dmSrc),
      "neither probe calls close(), which blocks on a proxy that accepted and went silent"
    );

    const routeSrc = fs.readFileSync(new URL("../app/api/admin/proxies/route.js", import.meta.url), "utf8");
    assert(
      /const HARD_REQUEST_MS = 40000/.test(routeSrc) && /withDeadline\(/.test(routeSrc),
      "every check part stops itself before the platform can kill the request"
    );
    assert(
      /RUN_KEY/.test(routeSrc) && /async function readRun/.test(routeSrc) && /run: await readRun\(\)/.test(routeSrc),
      "the live state of a run is stored, so the panel can show progress after a reload"
    );

    const adminSrc = fs.readFileSync(new URL("../app/admin/page.jsx", import.meta.url), "utf8");
    assert(
      /async function fetchJson\(url, options = \{\}, timeoutMs = 95000\)/.test(adminSrc),
      "panel requests have a deadline, so the button can never stay on 'Checking…'"
    );
    assert(
      /const runActive = dmBusy \|\| dmStatus\?\.run\?\.phase === "running"/.test(adminSrc) &&
        /setInterval\(tick, 4000\)/.test(adminSrc),
      "the pool refreshes itself while a check runs, like the link checker"
    );
    assert(
      /if \(!retried\) \{\s*retried = true;/s.test(adminSrc),
      "a stalled part is retried before the run gives up"
    );
  }

  console.log("\n29. Testing the player defaults and honest view counts:");
  {
    const playerSrc = fs.readFileSync(new URL("../components/VideoPlayer.jsx", import.meta.url), "utf8");
    assert(
      /allow-storage-access-by-user-activation/.test(playerSrc),
      "third-party players may use their own storage, which a 'content is blocked' page needs"
    );
    assert(
      /setDmMode\("embed"\);/.test(playerSrc),
      "Dailymotion always opens on the Studio player, so nobody lands on a spinner first"
    );
    assert(
      !/directBroken|dm_direct_failed/.test(playerSrc),
      "no remembered failure decides the player any more — Studio is the default for every video"
    );
    assert(
      !/embedRelay|Player says blocked/.test(playerSrc),
      "the proxy relay button and its message are gone, since the normal player works"
    );

    const cfgSrc = fs.readFileSync(new URL("../next.config.mjs", import.meta.url), "utf8");
    assert(
      /"frame-src 'self' blob: https:"/.test(cfgSrc),
      "any https mirror may be framed, so a new host is not blocked by our own CSP"
    );
    assert(
      /"object-src 'none'"/.test(cfgSrc) && /"form-action 'self'"/.test(cfgSrc),
      "relaxing frame-src did not relax scripts, objects or form targets"
    );

    const embedSrc = fs.readFileSync(new URL("../lib/embed-url.js", import.meta.url), "utf8");
    assert(
      /return `https:\/\/geo\.dailymotion\.com\/player\/\$\{DEFAULT_DM_PLAYER_ID\}\.html\?video=\$\{dmId\}`;/.test(embedSrc),
      "every Dailymotion video gets the same canonical Studio address, new or old"
    );

    const linkSrc = fs.readFileSync(new URL("../lib/link-check.js", import.meta.url), "utf8");
    assert(
      /hosts\.add\("animedonghua\.nx\.kg"\)/.test(linkSrc),
      "our own domain is always recognised, so a sweep can never loop the site"
    );

    const viewSrc = fs.readFileSync(new URL("../app/api/episodes/views/route.js", import.meta.url), "utf8");
    assert(
      /claimView\(slug, ep, viewerKey\)/.test(viewSrc) && /VIEW_MEMORY_MS/.test(viewSrc),
      "a view is counted once per person per episode, remembered in the database"
    );
    const viewModel = fs.readFileSync(new URL("../models/View.js", import.meta.url), "utf8");
    assert(
      /unique: true/.test(viewModel) && /expireAfterSeconds: 0/.test(viewModel),
      "two tabs cannot both add a view, and old rows expire on their own"
    );
    const engagementSrc = fs.readFileSync(new URL("../components/EpisodeEngagement.jsx", import.meta.url), "utf8");
    assert(
      /sessionStorage\.getItem\(marker\)/.test(engagementSrc) && /view_sent:/.test(engagementSrc),
      "the page itself sends a view only once per session"
    );
  }

  console.log("\n30. Testing that no player can be saved with only half a URL:");
  {
    const embedSrc = fs.readFileSync(new URL("../lib/embed-url.js", import.meta.url), "utf8");
    assert(
      /export function isIncompletePlayerUrl/.test(embedSrc) && /export function keepPlayableServers/.test(embedSrc),
      "an address missing its id is recognised and refused"
    );
    for (const file of ["series", "episodes"]) {
      const src = fs.readFileSync(new URL(`../app/api/admin/${file}/route.js`, import.meta.url), "utf8");
      assert(
        /keepPlayableServers\(cleaned\)\.players/.test(src),
        `saving ${file} can never store an id-less player`
      );
    }
    for (const file of ["batch-animexin", "anime4i"]) {
      const src = fs.readFileSync(new URL(`../app/api/admin/${file}/route.js`, import.meta.url), "utf8");
      assert(
        /keepPlayableServers/.test(src),
        `the ${file} import path refuses an id-less player`
      );
    }

    const scraperSrc = fs.readFileSync(new URL("../lib/animexin-scraper.js", import.meta.url), "utf8");
    assert(
      /value\|data-em\|data-video\|data-src\|data-embed/.test(scraperSrc) &&
        /valueCandidates/.test(scraperSrc),
      "an <option value=\"\" data-src=\"…\"> player is read from its real attribute, not dropped"
    );
    assert(
      /data-lazy-src\|data-litespeed-src/.test(scraperSrc),
      "lazy-loaded iframes are read too"
    );
  }

  console.log("\n31. Testing the half-URL cause and the one-click repair:");
  {
    const url = (raw) => new URL(raw, import.meta.url).href;
    const { parseAnimexinHtml } = await import(url("../lib/animexin-scraper.js"));
    const embed = await import(url("../lib/embed-url.js"));
    const repair = await import(url("../lib/player-repair.js"));
    const page = (body) =>
      parseAnimexinHtml(`<h1 class="entry-title">Show Episode 1-10</h1>${body}`, "https://anime4i.com/show-episode-1-10-english-subtitles");

    // a) The exact shape that produced "https://geo.dailymotion.com/player/":
    //    the option holds the player PREFIX, the id sits in another attribute.
    const realFetch31 = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error("no network in this test");
    };
    const split = page(
      '<select class="mirror"><option value="https://geo.dailymotion.com/player/" data-video="x9f8k2p">Dailymotion</option></select>'
    );
    assert(
      split.allMirrors.length === 1 &&
        embed.getDailymotionVideoId(split.allMirrors[0].embedUrl) === "x9f8k2p",
      "a player split across two attributes is joined into one real address"
    );
    assert(
      !split.allMirrors.some((m) => embed.isIncompletePlayerUrl(m.embedUrl)),
      "the imported player always carries its video id"
    );

    const noId = page(
      '<select class="mirror"><option value="https://geo.dailymotion.com/player/">Dailymotion</option></select>'
    );
    assert(
      noId.allMirrors.length === 0,
      "a player with no id anywhere is not offered at all, instead of being stored half"
    );

    const okruSplit = page(
      '<select class="mirror"><option value="https://ok.ru/videoembed" data-video="7034710002228">Ok.ru</option></select>'
    );
    assert(
      okruSplit.allMirrors[0]?.embedUrl === "https://ok.ru/videoembed/7034710002228",
      "an OK.ru prefix is completed with its numeric id"
    );

    // b) The repair never guesses: same label wins, one candidate is enough,
    //    a choice between several is refused and reported.
    const brokenRow = {
      embedUrl: "https://geo.dailymotion.com/player/",
      serverName: "Dailymotion (Fast HD)",
      provider: "dailymotion",
    };
    const dmA = { embedUrl: "https://geo.dailymotion.com/player/x8lr5.html?video=aaa111", name: "Dailymotion", provider: "dailymotion" };
    const dmB = { embedUrl: "https://geo.dailymotion.com/player/x8lr5.html?video=bbb222", name: "Dailymotion 2", provider: "dailymotion" };
    const okruMirror = { embedUrl: "https://ok.ru/videoembed/123456789", name: "Ok.ru", provider: "okru" };

    assert(repair.pickRepairUrl(brokenRow, [okruMirror, dmA]).url === dmA.embedUrl, "a single matching player on the page repairs the row");
    assert(repair.pickRepairUrl(brokenRow, [dmA]).url === dmA.embedUrl, "the only player of that kind is accepted");
    const ambiguous = repair.pickRepairUrl({ ...brokenRow, serverName: "Unknown" }, [dmA, dmB]);
    assert(ambiguous.url === "" && /pick one by hand/i.test(ambiguous.reason), "two different players and no label match is refused, not guessed");
    assert(repair.pickRepairUrl(brokenRow, [okruMirror]).url === "", "a different provider is never used as a replacement");

    // c) Scanning the whole catalogue finds exactly the rows that cannot play.
    const docs = [
      {
        slug: "show",
        title: "Show",
        episodes: [
          {
            number: 2,
            servers: [
              { name: "Dailymotion", embedUrl: "https://geo.dailymotion.com/player/" },
              { name: "Ok.ru", embedUrl: "https://ok.ru/videoembed/123456789" },
            ],
          },
          { number: 3, servers: [{ name: "Dailymotion", embedUrl: dmA.embedUrl }] },
        ],
      },
    ];
    const broken = repair.findBrokenPlayers(docs);
    assert(
      broken.length === 1 && broken[0].episodeNumber === 2 && broken[0].serverIndex === 0,
      "the scan reports the exact episode and server that cannot play"
    );
    assert(repair.isCompletePlayerUrl(dmA.embedUrl) && !repair.isCompletePlayerUrl("https://geo.dailymotion.com/player/"), "a complete address is told apart from half of one");

    // d) Repairs are applied only to the row they were planned for.
    const applied = repair.applyRepairsToServers(
      [{ embedUrl: "https://geo.dailymotion.com/player/" }, { embedUrl: "https://ok.ru/videoembed/123456789" }],
      { 0: dmA.embedUrl }
    );
    assert(
      applied.servers[0].embedUrl === dmA.embedUrl &&
        applied.servers[1].embedUrl === "https://ok.ru/videoembed/123456789" &&
        applied.applied.length === 1,
      "only the broken row is rewritten, the working one is untouched"
    );

    // e) The admin has the tool, and it is wired to the route.
    const adminSrc = fs.readFileSync(new URL("../app/admin/page.jsx", import.meta.url), "utf8");
    assert(
      /handleRepairScan/.test(adminSrc) && /\/api\/admin\/repair-players/.test(adminSrc),
      "the admin can scan for half URLs from the panel"
    );
    assert(
      /async function handleRepairRun\(\)/.test(adminSrc) && /mode: "repair"/.test(adminSrc),
      "scanning and repairing are two separate, explicit steps"
    );
    const routeSrc = fs.readFileSync(new URL("../app/api/admin/repair-players/route.js", import.meta.url), "utf8");
    assert(
      /pickRepairUrl/.test(routeSrc) && /isAdmin\(request\)/.test(routeSrc),
      "the repair route decides replacements itself and is admin-only"
    );
    globalThis.fetch = realFetch31;
  }

  console.log(`\n=== Verification Results: ${passed} Passed, ${failed} Failed ===`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
