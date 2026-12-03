import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { validatePublishAuth, getActivePublishApiConfig, isAdmin } from "@/lib/auth";
import {
  sendTelegramAnnouncement,
  syncExistingTelegramAnnouncement,
  getTelegramConfig,
  hasRealDownloadLinks,
} from "@/lib/telegram";
import { resolveServerList } from "@/lib/player-resolver";
import { invalidateCatalogCache } from "@/data/catalog";
import { parseAdminReleaseInput } from "@/lib/release-time";
import { getPublicSiteConfig } from "@/lib/site-config";
import { scrapeAnimexinPage } from "@/lib/animexin-scraper";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function buildInteractiveDocsHtml({ baseUrl, siteName, isConfigured }) {
  const endpoint = `${baseUrl}/api/publish`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${siteName} — Publishing API Guide & Bot Reference</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #09090b; color: #f4f4f5; line-height: 1.6; }
    .wrap { max-width: 1080px; margin: 0 auto; padding: 32px 20px 80px; }
    .hero { background: linear-gradient(135deg, #18181b, #291307); border: 1px solid #3f3f46; border-radius: 20px; padding: 26px; margin-bottom: 24px; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 800; }
    .badge-ok { background: #052e16; color: #4ade80; border: 1px solid #166534; }
    .badge-warn { background: #451a03; color: #fbbf24; border: 1px solid #92400e; }
    h1 { margin: 8px 0 6px; font-size: 26px; font-weight: 900; }
    h2 { margin: 28px 0 12px; font-size: 19px; font-weight: 800; color: #fb923c; border-bottom: 1px solid #27272a; padding-bottom: 8px; }
    h3 { margin: 18px 0 8px; font-size: 15px; font-weight: 800; color: #fff; }
    p, li { font-size: 14px; color: #d4d4d8; }
    .card { background: #121215; border: 1px solid #27272a; border-radius: 16px; padding: 20px; margin-bottom: 18px; }
    pre { background: #050507; border: 1px solid #27272a; border-radius: 12px; padding: 14px; overflow-x: auto; font-size: 12.5px; color: #e4e4e7; margin: 10px 0; position: relative; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #fdba74; }
    pre code { color: #e4e4e7; }
    table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 13px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #27272a; vertical-align: top; }
    th { color: #a1a1aa; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; background: #18181b; }
    .method { display: inline-block; padding: 2px 8px; border-radius: 6px; font-weight: 800; font-size: 11px; }
    .post { background: #ea580c; color: #fff; }
    .get { background: #2563eb; color: #fff; }
    .copy-btn { position: absolute; top: 8px; right: 8px; background: #27272a; color: #f4f4f5; border: 1px solid #3f3f46; border-radius: 8px; padding: 4px 10px; font-size: 11px; font-weight: 700; cursor: pointer; }
    .copy-btn:hover { background: #ea580c; border-color: #ea580c; }
    .grid2 { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); }
    a { color: #fb923c; text-decoration: none; font-weight: 700; }
    a:hover { text-decoration: underline; }
    .tester input, .tester select, .tester textarea { width: 100%; background: #09090b; border: 1px solid #3f3f46; color: #fff; border-radius: 10px; padding: 9px 12px; font-size: 13px; font-family: inherit; margin-top: 4px; }
    .tester textarea { font-family: ui-monospace, monospace; font-size: 12px; }
    .btn { background: #ea580c; color: #fff; border: 0; border-radius: 10px; padding: 10px 18px; font-weight: 800; font-size: 13px; cursor: pointer; }
    .btn:hover { background: #f97316; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hero">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
        <span class="badge ${isConfigured ? "badge-ok" : "badge-warn"}">
          ${isConfigured ? "● API KEY ACTIVE & READY" : "⚠ API KEY NOT GENERATED YET — OPEN /admin → SETTINGS"}
        </span>
        <span style="font-size:12px;color:#a1a1aa;">JSON Schema: <a href="?format=json">${endpoint}?format=json</a> · Admin Panel: <a href="/admin">/admin</a></span>
      </div>
      <h1>🚀 ${siteName} — Bot & Automation Publishing API</h1>
      <p style="margin:6px 0 0;">
        Complete self-documenting reference for building Telegram bots, scrapers, or auto-uploader scripts.
        Everything goes to one URL: <code>POST ${endpoint}</code>
      </p>
    </div>

    <h2>1. Where to Get Your API Key & How Authentication Works</h2>
    <div class="card">
      <ol style="margin:0;padding-left:18px;">
        <li>Log in to <a href="/admin">/admin</a> → open the <strong>⚙ Settings &amp; Telegram</strong> tab → scroll to <strong>🔐 Private Publishing API &amp; Key Manager</strong>.</li>
        <li>Click <strong>⚡ Generate New API Key</strong> (or type your own custom secret key and click Save) — you can view and copy it anytime right there!</li>
        <li>Every <code>POST ${endpoint}</code> request needs <strong>two security fields</strong> (either as HTTP headers OR inside your JSON body):
          <ul>
            <li><strong>API Key</strong>: Header <code>X-API-Key: YOUR_API_KEY</code> (or <code>Authorization: Bearer YOUR_API_KEY</code>, or JSON field <code>"apiKey": "YOUR_API_KEY"</code>)</li>
            <li><strong>Security Phrase</strong>: Header <code>X-AYU-Phrase: &lt;PHRASE&gt;</code> (set in Admin → Settings)</li>
          </ul>
        </li>
      </ol>
      <pre><button class="copy-btn" onclick="copyPre(this)">Copy</button><code>POST ${endpoint}
Content-Type: application/json
X-API-Key: adk_your_generated_api_key_here
X-AYU-Phrase: AYU</code></pre>
    </div>

    <h2>2. How Data Is Processed Automatically</h2>
    <div class="card">
      <ul style="margin:0;padding-left:18px;">
        <li><strong>Slug Generation</strong>: If you omit <code>slug</code>, the server automatically converts <code>title</code> into a clean URL slug (e.g. <code>"Battle Through the Heavens Season 5"</code> → <code>"battle-through-the-heavens-season-5"</code>).</li>
        <li><strong>Player URL Auto-Normalization</strong>: You can pass raw watch links or iframe embeds for Dailymotion, Rumble, Odysee, OK.ru, Google Drive, Mega, or direct <code>.mp4</code>/<code>.m3u8</code> URLs — the server automatically converts them into clean playable URLs.</li>
        <li><strong>Direct AnimeXin Auto-Scrape inside API</strong>: When calling <code>add_episode</code> or <code>create_movie</code>, you can pass <code>"animexinUrl": "https://animexin.dev/..."</code> (or <code>"animexinHtml": "..."</code>) and the server automatically extracts <code>Dailymotion (Fast HD)</code>, <code>ODYSEE</code>, <code>Rumble</code>, and <code>Hardsub English Ok.ru</code>!</li>
        <li><strong>Smart Telegram Auto-Sync</strong>: Pass <code>"announce": true</code> to post a poster card to your Telegram channel. If <code>downloadServers</code> is empty, the post says streaming is live; if you later call <code>add_episode</code> or <code>update_content</code> with <code>downloadServers</code>, the existing Telegram message updates automatically!</li>
      </ul>
    </div>

    <h2>3. All Supported Actions & Exact JSON Formats</h2>

    <div class="card">
      <h3>Action 1: <code>list_series</code> — Get Existing Series &amp; Movies (For Bot Menus)</h3>
      <p>Lets your bot list all series slugs, episode counts, and movie slugs so you know which <code>seriesSlug</code> to post to.</p>
      <pre><button class="copy-btn" onclick="copyPre(this)">Copy</button><code>{
  "apiKey": "YOUR_API_KEY",
  "ayuPhrase": "AYU",
  "action": "list_series",
  "q": "battle"
}</code></pre>
    </div>

    <div class="card">
      <h3>Action 2: <code>create_series</code> — Create a New Donghua / Anime Series</h3>
      <pre><button class="copy-btn" onclick="copyPre(this)">Copy</button><code>{
  "apiKey": "YOUR_API_KEY",
  "ayuPhrase": "AYU",
  "action": "create_series",
  "title": "Renegade Immortal",
  "altTitle": "Xian Ni",
  "slug": "renegade-immortal",
  "cover": "https://example.com/poster.jpg",
  "banner": "https://example.com/banner.jpg",
  "status": "Ongoing",
  "type": "3D Donghua",
  "releaseYear": 2026,
  "studio": "铸梦动画",
  "genres": ["Action", "Adventure", "Cultivation", "Fantasy"],
  "rating": "9.3",
  "subtitle": "English",
  "quality": "4K",
  "totalSeasons": 1,
  "featured": false,
  "synopsis": "Wang Lin defies fate on his path to immortality...",
  "announce": false
}</code></pre>
    </div>

    <div class="card">
      <h3>Action 3: <code>add_episode</code> — Add or Update an Episode (Most Used by Bots!)</h3>
      <p>Adds a new episode (or updates an existing episode if <code>number</code> already exists on that <code>seriesSlug</code>). Supports manual <code>servers</code>, <code>downloadServers</code>, AND optional <code>animexinUrl</code> / <code>animexinHtml</code>!</p>
      <pre><button class="copy-btn" onclick="copyPre(this)">Copy</button><code>{
  "apiKey": "YOUR_API_KEY",
  "ayuPhrase": "AYU",
  "action": "add_episode",
  "seriesSlug": "renegade-immortal",
  "number": 82,
  "season": 1,
  "title": "Episode 82",
  "subtitle": "English",
  "quality": "4K",
  "animexinUrl": "",
  "servers": [
    { "name": "Dailymotion (Fast HD)", "embedUrl": "https://www.dailymotion.com/video/x9abcde" },
    { "name": "ODYSEE", "embedUrl": "https://odysee.com/$/embed/@channel/video" },
    { "name": "Rumble", "embedUrl": "https://rumble.com/embed/v5xyz/" },
    { "name": "Hardsub English Ok.ru", "embedUrl": "https://ok.ru/videoembed/1234567890" }
  ],
  "downloadServers": [
    { "name": "1080p Full HD", "url": "https://t.me/YourChannel/123", "quality": "1080p", "format": "MKV", "size": "480 MB" }
  ],
  "announce": true
}</code></pre>
    </div>

    <div class="card">
      <h3>Action 4: <code>create_movie</code> — Create a Standalone or Multi-Part Movie</h3>
      <pre><button class="copy-btn" onclick="copyPre(this)">Copy</button><code>{
  "apiKey": "YOUR_API_KEY",
  "ayuPhrase": "AYU",
  "action": "create_movie",
  "title": "Throne of Seal: Electrolux Movie",
  "cover": "https://example.com/movie-poster.jpg",
  "banner": "https://example.com/movie-banner.jpg",
  "releaseYear": 2026,
  "genres": ["Action", "Adventure", "Fantasy"],
  "rating": "9.4",
  "subtitle": "English",
  "quality": "4K",
  "synopsis": "Standalone feature movie...",
  "streamingServers": [
    { "name": "Dailymotion (Fast HD)", "embedUrl": "https://geo.dailymotion.com/player.html?video=x9abcde" },
    { "name": "Hardsub English Ok.ru", "embedUrl": "https://ok.ru/videoembed/1234567890" }
  ],
  "downloadServers": [],
  "announce": true
}</code></pre>
    </div>

    <div class="card">
      <h3>Action 5: <code>update_content</code> / <code>publish_content</code> / <code>announce_telegram</code></h3>
      <pre><button class="copy-btn" onclick="copyPre(this)">Copy</button><code>// Update any series/movie field (rating, genres, status, downloadServers, etc.):
{
  "apiKey": "YOUR_API_KEY",
  "ayuPhrase": "AYU",
  "action": "update_content",
  "slug": "renegade-immortal",
  "rating": "9.5",
  "status": "Ongoing",
  "genres": ["Action", "Adventure", "Cultivation"]
}

// Show or hide a post on the public site:
{
  "apiKey": "YOUR_API_KEY",
  "ayuPhrase": "AYU",
  "action": "publish_content",
  "slug": "renegade-immortal",
  "published": true
}

// Manually broadcast an episode or movie to Telegram:
{
  "apiKey": "YOUR_API_KEY",
  "ayuPhrase": "AYU",
  "action": "announce_telegram",
  "slug": "renegade-immortal",
  "episodeNumber": 82
}</code></pre>
    </div>

    <h2>4. Ready-to-Use Bot Code Examples (Python &amp; Node.js)</h2>
    <div class="grid2">
      <div class="card">
        <h3>🐍 Python Bot Example (<code>requests</code>)</h3>
        <pre><button class="copy-btn" onclick="copyPre(this)">Copy</button><code>import requests

API_URL = "${endpoint}"
API_KEY = "YOUR_API_KEY"

payload = {
    "action": "add_episode",
    "seriesSlug": "renegade-immortal",
    "number": 82,
    "subtitle": "English",
    "quality": "4K",
    "servers": [
        {"name": "Dailymotion (Fast HD)", "embedUrl": "https://dai.ly/x9abcde"},
        {"name": "Hardsub English Ok.ru", "embedUrl": "https://ok.ru/videoembed/123456"}
    ],
    "downloadServers": [],
    "announce": True
}

r = requests.post(
    API_URL,
    headers={"X-API-Key": API_KEY, "X-AYU-Phrase": "AYU"},
    json=payload,
    timeout=30
)
print(r.status_code, r.json())</code></pre>
      </div>

      <div class="card">
        <h3>🟢 Node.js / JS Bot Example (<code>fetch</code>)</h3>
        <pre><button class="copy-btn" onclick="copyPre(this)">Copy</button><code>const res = await fetch("${endpoint}", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-API-Key": "<YOUR_PUBLISH_API_KEY>",
    "X-AYU-Phrase": "AYU",
  },
  body: JSON.stringify({
    action: "add_episode",
    seriesSlug: "renegade-immortal",
    number: 82,
    servers: [
      { name: "Dailymotion (Fast HD)", embedUrl: "https://dai.ly/x9abcde" },
    ],
    announce: true,
  }),
});
const data = await res.json();
console.log(data);</code></pre>
      </div>
    </div>

    <h2>5. Live Interactive API Tester (Test Right Here!)</h2>
    <div class="card tester">
      <p style="margin-top:0;">Test your API Key and inspect the exact JSON response returned by the server:</p>
      <div class="grid2">
        <div>
          <label style="font-size:12px;font-weight:700;color:#a1a1aa;">X-API-Key</label>
          <input id="tKey" type="password" placeholder="Paste your API Key from /admin → Settings" />
        </div>
        <div>
          <label style="font-size:12px;font-weight:700;color:#a1a1aa;">Preset Action Template</label>
          <select id="tPreset" onchange="loadPreset()">
            <option value="list_series">list_series (Safe Read Test)</option>
            <option value="add_episode">add_episode</option>
            <option value="create_series">create_series</option>
            <option value="create_movie">create_movie</option>
            <option value="update_content">update_content</option>
          </select>
        </div>
      </div>
      <div style="margin-top:12px;">
        <label style="font-size:12px;font-weight:700;color:#a1a1aa;">Request JSON Body</label>
        <textarea id="tBody" rows="9">{
  "ayuPhrase": "AYU",
  "action": "list_series",
  "limit": 10
}</textarea>
      </div>
      <div style="margin-top:12px;display:flex;gap:12px;align-items:center;">
        <button class="btn" onclick="sendTest()">▶ Send POST Request</button>
        <span id="tStatus" style="font-size:12px;color:#a1a1aa;"></span>
      </div>
      <pre id="tOut" style="display:none;margin-top:14px;"></pre>
    </div>
  </div>

  <script>
    const PRESETS = {
      list_series: { ayuPhrase: "AYU", action: "list_series", limit: 10 },
      add_episode: {
        ayuPhrase: "AYU",
        action: "add_episode",
        seriesSlug: "your-series-slug",
        number: 1,
        season: 1,
        subtitle: "English",
        quality: "4K",
        servers: [{ name: "Dailymotion (Fast HD)", embedUrl: "https://www.dailymotion.com/video/x8abcde" }],
        downloadServers: [],
        announce: false
      },
      create_series: {
        ayuPhrase: "AYU",
        action: "create_series",
        title: "Example Donghua Title",
        status: "Ongoing",
        type: "3D Donghua",
        releaseYear: 2026,
        genres: ["Action", "Adventure", "Cultivation"],
        rating: "9.2",
        synopsis: "Story description...",
        announce: false
      },
      create_movie: {
        ayuPhrase: "AYU",
        action: "create_movie",
        title: "Example Donghua Movie",
        releaseYear: 2026,
        genres: ["Action", "Fantasy"],
        rating: "9.3",
        streamingServers: [{ name: "Dailymotion (Fast HD)", embedUrl: "https://www.dailymotion.com/video/x8abcde" }],
        downloadServers: [],
        announce: false
      },
      update_content: {
        ayuPhrase: "AYU",
        action: "update_content",
        slug: "your-series-slug",
        rating: "9.5",
        genres: ["Action", "Adventure", "Fantasy"]
      }
    };
    function loadPreset() {
      const p = document.getElementById("tPreset").value;
      document.getElementById("tBody").value = JSON.stringify(PRESETS[p], null, 2);
    }
    function copyPre(btn) {
      const code = btn.parentElement.querySelector("code").innerText;
      navigator.clipboard.writeText(code);
      const prev = btn.innerText;
      btn.innerText = "Copied!";
      setTimeout(() => (btn.innerText = prev), 1400);
    }
    async function sendTest() {
      const key = document.getElementById("tKey").value.trim();
      const raw = document.getElementById("tBody").value;
      const st = document.getElementById("tStatus");
      const out = document.getElementById("tOut");
      st.innerText = "Sending...";
      out.style.display = "block";
      try {
        const res = await fetch("${endpoint}", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-API-Key": key,
            "X-AYU-Phrase": "AYU"
          },
          body: raw
        });
        const data = await res.json();
        st.innerText = "HTTP " + res.status + (res.ok ? " OK" : " Error");
        out.innerText = JSON.stringify(data, null, 2);
      } catch (e) {
        st.innerText = "Failed";
        out.innerText = e.message;
      }
    }
  </script>
</body>
</html>`;
}

/**
 * GET /api/publish
 * Self-documenting API endpoint!
 * - Opened in a browser: renders a complete visual Bot & API Guide + Interactive Tester
 * - Requested with `?format=json` or `Accept: application/json`: returns structured JSON schema
 *   describing authentication, actions, fields, and how payloads are processed.
 */
export async function GET(request) {
  // SECURITY: the interactive guide/tester must never be publicly readable.
  // Anyone hitting /api/publish in a browser gets a bare 404 (no docs, no hints),
  // while the logged-in admin (cookie or Bearer token) still gets the full guide.
  const adminAuthed = await isAdmin(request);
  if (!adminAuthed) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const proto = request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "") || "https";
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || url.host;
  const baseUrl = `${proto}://${host}`;

  const [site, pubAuth] = await Promise.all([
    getPublicSiteConfig(),
    getActivePublishApiConfig(),
  ]);

  const wantsJson =
    url.searchParams.get("format") === "json" ||
    (request.headers.get("accept") || "").includes("application/json") &&
      !(request.headers.get("accept") || "").includes("text/html");

  if (wantsJson) {
    return NextResponse.json({
      name: `${site.siteName} Private Publishing API`,
      endpoint: `${baseUrl}/api/publish`,
      method: "POST",
      status: pubAuth.isConfigured ? "ready" : "api_key_not_configured",
      whereToGetApiKey: `${baseUrl}/admin (Settings & Telegram tab -> Private Publishing API & Key Manager)`,
      authentication: {
        requiredFactors: [
          "API Key via header 'X-API-Key: <KEY>', 'Authorization: Bearer <KEY>', or JSON body '\"apiKey\": \"<KEY>\"'",
          "Security Phrase via header 'X-AYU-Phrase: AYU' or JSON body '\"ayuPhrase\": \"AYU\"'",
        ],
        rateLimit: "30 requests per minute per IP",
      },
      processingPipeline: [
        "1. Dual-factor auth (API Key + AYU phrase) & rate limit check",
        "2. Automatic slugify of title if slug is omitted",
        "3. Optional AnimeXin auto-scrape if 'animexinUrl' or 'animexinHtml' is provided",
        "4. Automatic normalization of player URLs (Dailymotion, OK.ru, Rumble, Odysee, Drive, MP4/HLS)",
        "5. MongoDB upsert/save + instant catalog cache invalidation",
        "6. Smart Telegram announcement or live message caption/button sync if 'announce' or existing post",
      ],
      actions: {
        list_series: {
          description: "List existing series & movies with slugs and episode counts",
          fields: { q: "optional search string", limit: "optional max items (default 50)" },
        },
        create_series: {
          required: ["title"],
          optional: [
            "slug",
            "altTitle",
            "cover",
            "banner",
            "status ('Ongoing'|'Completed'|'Upcoming')",
            "type ('3D Donghua'|'2D Donghua'|'Anime')",
            "releaseYear",
            "studio",
            "genres (string[])",
            "rating",
            "synopsis",
            "subtitle",
            "quality",
            "totalSeasons",
            "featured",
            "episodes",
            "announce (boolean)",
          ],
        },
        create_movie: {
          required: ["title"],
          optional: [
            "slug",
            "altTitle",
            "cover",
            "banner",
            "releaseYear",
            "studio",
            "genres (string[])",
            "rating",
            "synopsis",
            "subtitle",
            "quality",
            "animexinUrl",
            "animexinHtml",
            "streamingServers ([{ name, embedUrl }])",
            "downloadServers ([{ name, url, quality, format, size }])",
            "parts ([{ number, title, servers, downloadServers }])",
            "announce (boolean)",
          ],
        },
        add_episode: {
          required: ["seriesSlug", "number"],
          optional: [
            "season",
            "title",
            "releasedAt",
            "subtitle",
            "quality",
            "animexinUrl",
            "animexinHtml",
            "servers ([{ name, embedUrl }])",
            "downloadServers ([{ name, url, quality, format, size }])",
            "announce (boolean)",
          ],
        },
        update_content: {
          required: ["slug"],
          optional: ["title", "rating", "status", "genres", "cover", "banner", "synopsis", "streamingServers", "downloadServers"],
        },
        publish_content: {
          required: ["slug"],
          optional: ["published (boolean)"],
        },
        announce_telegram: {
          required: ["slug"],
          optional: ["episodeNumber", "overrideTitle", "overrideChannelId"],
        },
      },
    });
  }

  return new NextResponse(
    buildInteractiveDocsHtml({
      baseUrl,
      siteName: site.siteName || "Anime Donghuo",
      isConfigured: pubAuth.isConfigured,
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }
  );
}

/**
 * Private Publishing API
 * Dispatches operations based on 'action' or payload structure:
 * - list_series
 * - create_series
 * - create_movie
 * - add_episode
 * - update_content
 * - publish_content
 * - announce_telegram
 */
export async function POST(request) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Dual auth validation: API Key + AYU Phrase + Rate limiting
  const auth = await validatePublishAuth(request, body);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { action = "create_series" } = body;

  try {
    await connectDB();

    // 0. LIST SERIES & MOVIES (For Bots / Menus / Verification)
    if (action === "list_series") {
      const q = String(body.q || "").trim();
      const limit = Math.min(200, Math.max(1, Number(body.limit) || 50));
      const filter = q
        ? {
            $or: [
              { title: { $regex: q, $options: "i" } },
              { altTitle: { $regex: q, $options: "i" } },
              { slug: { $regex: q, $options: "i" } },
            ],
          }
        : {};
      const rows = await Series.find(filter)
        .sort({ updatedAt: -1 })
        .limit(limit)
        .select("title altTitle slug contentType status rating releaseYear episodes updatedAt")
        .lean();

      return NextResponse.json({
        ok: true,
        count: rows.length,
        results: rows.map((r) => ({
          title: r.title,
          altTitle: r.altTitle || "",
          slug: r.slug,
          contentType: r.contentType || "series",
          status: r.status || "Ongoing",
          rating: r.rating || "9.0",
          releaseYear: r.releaseYear,
          episodesCount: Array.isArray(r.episodes) ? r.episodes.length : 0,
          latestEpisode:
            Array.isArray(r.episodes) && r.episodes.length > 0
              ? r.episodes[r.episodes.length - 1]?.number
              : null,
        })),
      });
    }

    // 1. CREATE SERIES
    if (action === "create_series") {
      const {
        title,
        altTitle,
        slug,
        cover,
        banner,
        status = "Ongoing",
        type = "3D Donghua",
        releaseYear = new Date().getFullYear(),
        studio,
        genres = [],
        rating = "9.0",
        synopsis,
        subtitle = "English",
        quality = "4K",
        totalSeasons = 1,
        featured = false,
        episodes = [],
        announce = false,
      } = body;

      if (!title) return NextResponse.json({ error: "Title is required" }, { status: 400 });
      const finalSlug = slug ? slugify(slug) : slugify(title);

      const baseTime = Date.now();
      const resolvedEpisodes = Array.isArray(episodes)
        ? await Promise.all(
            episodes.map(async (ep) => {
              const offset = Number(ep?.season || 1) * 100000 + Number(ep?.number || 0);
              return {
                ...ep,
                addedAt: ep?.addedAt ? new Date(ep.addedAt) : new Date(baseTime + offset),
                servers: await resolveServerList(ep?.servers),
              };
            })
          )
        : [];
      resolvedEpisodes.sort((a, b) => Number(a.number || 0) - Number(b.number || 0));

      const seriesDoc = await Series.create({
        title,
        altTitle: altTitle || "",
        slug: finalSlug,
        contentType: "series",
        cover: cover || "",
        banner: banner || "",
        status,
        type,
        releaseYear: Number(releaseYear) || new Date().getFullYear(),
        studio: studio || "",
        genres: Array.isArray(genres) ? genres : [genres].filter(Boolean),
        rating: String(rating || "9.0"),
        synopsis: synopsis || "",
        subtitle,
        quality,
        totalSeasons: Number(totalSeasons) || 1,
        featured: Boolean(featured),
        episodes: resolvedEpisodes,
        published: true,
      });
      invalidateCatalogCache();

      let telegramResult = null;
      if (announce) {
        const config = await getTelegramConfig();
        if (config.isConfigured) {
          const firstEp = seriesDoc.episodes?.[0];
          const hasDownload = hasRealDownloadLinks(firstEp?.downloadServers);
          telegramResult = await sendTelegramAnnouncement({
            title: seriesDoc.title,
            season: seriesDoc.totalSeasons,
            episodeNumber: firstEp?.number || 1,
            subtitle: seriesDoc.subtitle,
            quality: seriesDoc.quality,
            posterUrl: seriesDoc.cover,
            contentType: "series",
            seriesSlug: seriesDoc.slug,
            hasDownload,
          });
          if (telegramResult.success && telegramResult.messageId) {
            seriesDoc.telegramAnnounced = true;
            seriesDoc.telegramMessageId = telegramResult.messageId;
            await seriesDoc.save();
          }
        }
      }

      return NextResponse.json({
        ok: true,
        message: "Series created successfully",
        data: seriesDoc,
        telegram: telegramResult,
      }, { status: 201 });
    }

    // 2. CREATE MOVIE
    if (action === "create_movie") {
      const {
        title,
        altTitle,
        slug,
        cover,
        banner,
        releaseYear = new Date().getFullYear(),
        studio,
        genres = [],
        rating = "9.0",
        synopsis,
        subtitle = "English",
        quality = "4K",
        animexinUrl = "",
        animexinHtml = "",
        streamingServers = [],
        downloadServers = [],
        episodes = [],
        parts = [],
        announce = false,
      } = body;

      if (!title) return NextResponse.json({ error: "Title is required" }, { status: 400 });
      const finalSlug = slug ? slugify(slug) : slugify(title);

      let scrapedMovieServers = [];
      if (String(animexinUrl || "").trim() || String(animexinHtml || "").trim()) {
        try {
          const scraped = await scrapeAnimexinPage(animexinUrl, animexinHtml);
          scrapedMovieServers = (scraped?.selectedServers || []).map((s) => ({
            name: s.name,
            embedUrl: s.embedUrl,
            type: "embed",
          }));
        } catch {
          // ignore if manual servers were also provided
        }
      }

      const rawParts = Array.isArray(parts) && parts.length > 0 ? parts : Array.isArray(episodes) ? episodes : [];
      const baseTime = Date.now();
      const resolvedParts = await Promise.all(
        rawParts.map(async (part, idx) => {
          const num = Number(part?.number || idx + 1);
          return {
            number: num,
            season: 1,
            title: part?.title || `Part ${num}`,
            releasedAt: String(releaseYear || new Date().getFullYear()),
            subtitle: part?.subtitle || subtitle || "English",
            quality: part?.quality || quality || "4K",
            addedAt: part?.addedAt ? new Date(part.addedAt) : new Date(baseTime + num),
            servers: await resolveServerList(part?.servers || part?.streamingServers || []),
            downloadServers: Array.isArray(part?.downloadServers) ? part.downloadServers : [],
          };
        })
      );
      resolvedParts.sort((a, b) => Number(a.number || 0) - Number(b.number || 0));

      const topServers = await resolveServerList([
        ...scrapedMovieServers,
        ...(Array.isArray(streamingServers) ? streamingServers : []),
      ]);
      const effectiveTopServers =
        topServers.length > 0
          ? topServers
          : resolvedParts[0]?.servers?.length
          ? resolvedParts[0].servers
          : [];

      const movieDoc = await Series.create({
        title,
        altTitle: altTitle || "",
        slug: finalSlug,
        contentType: "movie",
        cover: cover || "",
        banner: banner || "",
        status: "Completed",
        type: "Movie",
        releaseYear: Number(releaseYear) || new Date().getFullYear(),
        studio: studio || "",
        genres: Array.isArray(genres) ? genres : [genres].filter(Boolean),
        rating: String(rating || "9.0"),
        synopsis: synopsis || "",
        subtitle,
        quality,
        streamingServers: effectiveTopServers,
        downloadServers: Array.isArray(downloadServers) ? downloadServers : [],
        episodes: resolvedParts,
        published: true,
      });
      invalidateCatalogCache();

      let telegramResult = null;
      if (announce) {
        const movieHasDl = hasRealDownloadLinks(
          movieDoc.downloadServers,
          ...(Array.isArray(movieDoc.episodes) ? movieDoc.episodes.map((ep) => ep?.downloadServers) : [])
        );
        telegramResult = await sendTelegramAnnouncement({
          title: movieDoc.title,
          totalEpisodes: movieDoc.episodes?.length > 1 ? movieDoc.episodes.length : null,
          subtitle: movieDoc.subtitle,
          quality: movieDoc.quality,
          posterUrl: movieDoc.cover,
          contentType: "movie",
          seriesSlug: movieDoc.slug,
          hasDownload: movieHasDl,
        });
        if (telegramResult.success && telegramResult.messageId) {
          movieDoc.telegramAnnounced = true;
          movieDoc.telegramMessageId = telegramResult.messageId;
          await movieDoc.save();
        }
      }

      return NextResponse.json({
        ok: true,
        message: "Movie created successfully",
        data: movieDoc,
        telegram: telegramResult,
      }, { status: 201 });
    }

    // 3. ADD EPISODE
    if (action === "add_episode") {
      const {
        seriesSlug,
        number,
        season = 1,
        title = "",
        releasedAt = "Just now",
        subtitle = "English",
        quality = "4K",
        animexinUrl = "",
        animexinHtml = "",
        servers = [],
        downloadServers = [],
        announce = false,
      } = body;

      if (!seriesSlug) return NextResponse.json({ error: "seriesSlug is required" }, { status: 400 });

      let scrapedEpServers = [];
      let autoDetectedEpNum = null;
      if (String(animexinUrl || "").trim() || String(animexinHtml || "").trim()) {
        try {
          const scraped = await scrapeAnimexinPage(animexinUrl, animexinHtml);
          scrapedEpServers = (scraped?.selectedServers || []).map((s) => ({
            name: s.name,
            embedUrl: s.embedUrl,
            type: "embed",
          }));
          if (scraped?.detectedEpisodeNumber) {
            autoDetectedEpNum = Number(scraped.detectedEpisodeNumber);
          }
        } catch (scrapeErr) {
          if (!Array.isArray(servers) || servers.length === 0) {
            return NextResponse.json({ error: scrapeErr.message }, { status: 422 });
          }
        }
      }

      const finalNumber =
        number !== undefined && number !== null && number !== ""
          ? Number(number)
          : autoDetectedEpNum;

      if (finalNumber === undefined || finalNumber === null || !Number.isFinite(finalNumber)) {
        return NextResponse.json({ error: "Episode number is required" }, { status: 400 });
      }

      const seriesDoc = await Series.findOne({ slug: seriesSlug });
      if (!seriesDoc) return NextResponse.json({ error: "Series not found" }, { status: 404 });

      const priorSeriesTime = new Date(seriesDoc.updatedAt || seriesDoc.createdAt || 0).getTime();
      seriesDoc.episodes.forEach((ep) => {
        if (!ep.addedAt) {
          const offset = Number(ep.season || 1) * 100000 + Number(ep.number || 0);
          ep.addedAt = new Date(priorSeriesTime + offset);
        }
      });

      const existingIdx = seriesDoc.episodes.findIndex((e) => e.number === finalNumber);
      const existingEp = existingIdx >= 0 ? seriesDoc.episodes[existingIdx] : null;

      const fallbackPubDate = existingEp?.addedAt ? new Date(existingEp.addedAt) : new Date();
      const { releaseDate: parsedPubDate, customLabel: pubCustomLabel } = parseAdminReleaseInput(
        releasedAt,
        fallbackPubDate
      );

      const combinedServers = [
        ...scrapedEpServers,
        ...(Array.isArray(servers) ? servers : []),
      ];

      const cleanDlList = (Array.isArray(downloadServers) ? downloadServers : []).filter(
        (d) => d && String(d.name || "").trim() && String(d.url || "").trim()
      );

      const newEp = {
        number: finalNumber,
        season: Number(season) || 1,
        title: title || `Episode ${finalNumber}`,
        releasedAt: pubCustomLabel,
        subtitle: subtitle || "English",
        quality: quality || "4K",
        views: Number(existingEp?.views || 0),
        servers: await resolveServerList(combinedServers),
        downloadServers: cleanDlList,
        telegramAnnounced: existingEp?.telegramAnnounced || false,
        telegramMessageId: existingEp?.telegramMessageId || "",
        addedAt: parsedPubDate,
      };

      // Check if episode already exists, replace or append
      if (existingIdx >= 0) {
        seriesDoc.episodes[existingIdx] = newEp;
      } else {
        seriesDoc.episodes.push(newEp);
      }

      // Sort episodes ascending by number
      seriesDoc.episodes.sort((a, b) => a.number - b.number);
      await seriesDoc.save();
      invalidateCatalogCache();

      let telegramResult = null;
      const epHasDownload = hasRealDownloadLinks(newEp.downloadServers);

      if (announce) {
        telegramResult = await sendTelegramAnnouncement({
          title: seriesDoc.title,
          season: newEp.season,
          episodeNumber: newEp.number,
          subtitle: newEp.subtitle,
          quality: newEp.quality,
          posterUrl: seriesDoc.cover,
          contentType: "series",
          seriesSlug: seriesDoc.slug,
          hasDownload: epHasDownload,
        });

        if (telegramResult.success) {
          const updatedEp = seriesDoc.episodes.find((e) => e.number === finalNumber);
          if (updatedEp) {
            updatedEp.telegramAnnounced = true;
            updatedEp.telegramMessageId = telegramResult.messageId;
            await seriesDoc.save();
          }
        }
      } else if (newEp.telegramMessageId || existingIdx >= 0) {
        telegramResult = await syncExistingTelegramAnnouncement({
          messageId: newEp.telegramMessageId,
          title: seriesDoc.title,
          season: newEp.season,
          episodeNumber: newEp.number,
          subtitle: newEp.subtitle,
          quality: newEp.quality,
          contentType: "series",
          seriesSlug: seriesDoc.slug,
          hasDownload: epHasDownload,
        }).catch(() => null);
      }

      return NextResponse.json({
        ok: true,
        message: `Episode ${finalNumber} added to ${seriesDoc.title}`,
        episode: newEp,
        telegram: telegramResult,
      });
    }

    // 4. UPDATE CONTENT
    if (action === "update_content") {
      const { slug, ...updates } = body;
      if (!slug) return NextResponse.json({ error: "slug is required" }, { status: 400 });

      delete updates.apiKey;
      delete updates.ayuPhrase;
      delete updates.ayu;
      delete updates.action;

      if (Array.isArray(updates.streamingServers)) {
        updates.streamingServers = await resolveServerList(updates.streamingServers);
      }
      if (Array.isArray(updates.episodes)) {
        const existingDoc = await Series.findOne({ slug }).lean();
        const priorTime = new Date(
          existingDoc?.updatedAt || existingDoc?.createdAt || Date.now()
        ).getTime();
        const existingEpMap = new Map(
          (existingDoc?.episodes || []).map((e) => [Number(e.number), e])
        );
        updates.episodes = await Promise.all(
          updates.episodes.map(async (ep) => {
            const prev = existingEpMap.get(Number(ep?.number));
            const offset = Number(ep?.season || 1) * 100000 + Number(ep?.number || 0);
            return {
              ...ep,
              addedAt: ep?.addedAt
                ? new Date(ep.addedAt)
                : prev?.addedAt
                ? new Date(prev.addedAt)
                : new Date(priorTime + offset),
              servers: await resolveServerList(ep?.servers),
            };
          })
        );
        updates.episodes.sort((a, b) => Number(a.number || 0) - Number(b.number || 0));
      }

      const updatedDoc = await Series.findOneAndUpdate({ slug }, updates, { new: true });
      if (!updatedDoc) return NextResponse.json({ error: "Content not found" }, { status: 404 });
      invalidateCatalogCache();

      // Auto-sync any previously sent Telegram announcement if downloads or metadata changed
      try {
        const isMov = updatedDoc.contentType === "movie" || updatedDoc.type === "Movie";
        const latestEp = updatedDoc.episodes?.[updatedDoc.episodes.length - 1];
        const hasDl = isMov
          ? hasRealDownloadLinks(
              updatedDoc.downloadServers,
              ...(Array.isArray(updatedDoc.episodes)
                ? updatedDoc.episodes.map((ep) => ep?.downloadServers)
                : [])
            )
          : hasRealDownloadLinks(latestEp?.downloadServers);
        await syncExistingTelegramAnnouncement({
          messageId: updatedDoc.telegramMessageId,
          title: updatedDoc.title,
          season: latestEp?.season || updatedDoc.totalSeasons || 1,
          episodeNumber: isMov ? null : latestEp?.number,
          totalEpisodes: isMov && updatedDoc.episodes?.length > 1 ? updatedDoc.episodes.length : null,
          subtitle: latestEp?.subtitle || updatedDoc.subtitle || "English",
          quality: latestEp?.quality || updatedDoc.quality || "4K",
          contentType: isMov ? "movie" : "series",
          seriesSlug: updatedDoc.slug,
          hasDownload: hasDl,
        });
      } catch {
        // ignore
      }

      return NextResponse.json({
        ok: true,
        message: "Content updated successfully",
        data: updatedDoc,
      });
    }

    // 5. PUBLISH / UNPUBLISH CONTENT
    if (action === "publish_content") {
      const { slug, published = true } = body;
      if (!slug) return NextResponse.json({ error: "slug is required" }, { status: 400 });

      const updatedDoc = await Series.findOneAndUpdate(
        { slug },
        { published: Boolean(published) },
        { new: true }
      );
      if (!updatedDoc) return NextResponse.json({ error: "Content not found" }, { status: 404 });
      invalidateCatalogCache();

      return NextResponse.json({
        ok: true,
        message: `Content ${published ? "published" : "unpublished"} successfully`,
        data: updatedDoc,
      });
    }

    // 6. TRIGGER TELEGRAM ANNOUNCEMENT
    if (action === "announce_telegram") {
      const { slug, episodeNumber, overrideTitle, overrideChannelId } = body;
      if (!slug) return NextResponse.json({ error: "slug is required" }, { status: 400 });

      const doc = await Series.findOne({ slug });
      if (!doc) return NextResponse.json({ error: "Series or movie not found" }, { status: 404 });

      const isMovie = doc.contentType === "movie" || doc.type === "Movie";
      let epObj = null;
      if (!isMovie && episodeNumber) {
        epObj = doc.episodes?.find((e) => e.number === Number(episodeNumber));
      } else if (!isMovie && doc.episodes?.length) {
        epObj = doc.episodes[doc.episodes.length - 1]; // latest episode
      }

      const hasDl = isMovie
        ? hasRealDownloadLinks(
            doc.downloadServers,
            ...(Array.isArray(doc.episodes) ? doc.episodes.map((e) => e?.downloadServers) : [])
          )
        : hasRealDownloadLinks(epObj?.downloadServers);

      const result = await sendTelegramAnnouncement({
        title: overrideTitle || doc.title,
        season: epObj ? epObj.season : doc.totalSeasons || 1,
        episodeNumber: epObj ? epObj.number : null,
        totalEpisodes: isMovie && doc.episodes?.length > 1 ? doc.episodes.length : null,
        subtitle: epObj?.subtitle || doc.subtitle || "English",
        quality: epObj?.quality || doc.quality || "4K",
        posterUrl: doc.cover,
        contentType: isMovie ? "movie" : "series",
        seriesSlug: doc.slug,
        hasDownload: hasDl,
        overrideChannelId,
      });

      return NextResponse.json({
        ok: result.success,
        telegram: result,
      });
    }

    return NextResponse.json({ error: `Unknown action: '${action}'` }, { status: 400 });
  } catch (err) {
    console.error("Publishing API error:", err);
    return NextResponse.json(
      { error: err.code === 11000 ? "Slug conflict: That item already exists" : err.message },
      { status: 500 }
    );
  }
}
