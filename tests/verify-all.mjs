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

  console.log(`\n=== Verification Results: ${passed} Passed, ${failed} Failed ===`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
