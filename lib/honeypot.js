/**
 * HONEYPOT / DECOY LAYER (Edge-safe: no Node built-ins).
 *
 * Philosophy: never tell a scraper "you are blocked". Feed it convincing but
 * completely fake data instead, and quietly ban the source IP. The attacker
 * wastes hours on dead endpoints while the real streams stay untouched.
 *
 * • Decoy stream URLs use the reserved `.invalid` TLD — they can never resolve,
 *   so no third-party host is ever contacted with fake traffic.
 * • Every decoy hit bans the IP for `BAN_TTL_MS`; banned IPs get decoys for the
 *   whole site (fake catalogue, fake player APIs, fake download links).
 * • Googlebot / Bingbot / social preview fetchers are never decoyed.
 */

export const BAN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

/** ip -> expiry timestamp */
const allBans = new Map();
/** ip -> expiry timestamp, scoped to /api/player/* only (a browser that opened a
 *  player API directly is not the same threat as a site cloner, so it must not
 *  blank the whole site for that network — mobile carriers share IPv4 a lot). */
const playerBans = new Map();
const BAN_MAX_ENTRIES = 2000;

export function banIp(ip, ttlMs = BAN_TTL_MS, scope = "all") {
  // Never ban a placeholder address: behind a proxy that strips the IP headers
  // every visitor looks like 0.0.0.0, and one bad request would decoy the whole
  // site for everybody.
  if (!ip || ip === "0.0.0.0") return;
  const bans = scope === "player" ? playerBans : allBans;
  if (bans.size >= BAN_MAX_ENTRIES) {
    const now = Date.now();
    for (const [key, exp] of bans) if (exp <= now) bans.delete(key);
    if (bans.size >= BAN_MAX_ENTRIES) {
      const oldest = bans.keys().next().value;
      if (oldest) bans.delete(oldest);
    }
  }
  bans.set(ip, Date.now() + ttlMs);
  try {
    console.warn(
      `[HONEYPOT] banned ${ip} for ${Math.round(ttlMs / 60000)} min (${scope})`
    );
  } catch {}
}

export function isBanned(ip, scope = "all") {
  if (!ip) return false;
  const bans = scope === "player" ? playerBans : allBans;
  const exp = bans.get(ip);
  if (!exp) return false;
  if (Date.now() > exp) {
    bans.delete(ip);
    return false;
  }
  return true;
}

/** Owner recovery: forget every ban (and player ban) for one address. */
export function clearBan(ip) {
  if (!ip) return;
  allBans.delete(ip);
  playerBans.delete(ip);
}

export function getClientIpFromHeaders(headers) {
  // Cloudflare (front proxy) sends the true client address here.
  const cf = (headers.get("cf-connecting-ip") || "").trim();
  if (cf) return cf;
  const fwd = headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0].trim();
    if (first) return first;
  }
  return (headers.get("x-real-ip") || "").trim() || "0.0.0.0";
}

/* ------------------------------------------------------------------ */
/* Decoy data generators                                               */
/* ------------------------------------------------------------------ */

const rnd = (n) => Math.random().toString(36).slice(2, 2 + n);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const DECOY_TITLES = [
  "Azure Sovereign Chronicles",
  "Nine Realms Immortal Saga",
  "Celestial Blade Rebirth",
  "Dragon Vein Ascension",
  "Void Emperor's Legacy",
  "Thunder Peak Sect",
];

/** Fake but plausible-looking player servers. `.invalid` never resolves. */
export function decoyStreamServers(count = 3) {
  const servers = [];
  for (let i = 0; i < count; i += 1) {
    const id = rnd(10);
    servers.push({
      name: `${pick(["Ultra HD", "Fast HD", "Premium 4K", "Backup HD"])} Server ${i + 1}`,
      embedUrl: `https://player${(i % 4) + 1}.decoy-stream.invalid/embed/${id}?token=${rnd(24)}`,
      type: "embed",
    });
  }
  return servers;
}

export function decoyDownloadServers(count = 3) {
  const qual = ["480p", "720p", "1080p", "4K"];
  return Array.from({ length: count }, (_, i) => ({
    name: `Direct Download [${qual[i % qual.length]}]`,
    url: `https://dl${(i % 3) + 1}.decoy-mirror.invalid/files/${rnd(16)}.mkv?expires=${Date.now() + 3600000}`,
    quality: qual[i % qual.length],
    type: "direct",
    format: i === 3 ? "MKV" : "MP4",
    size: `${(Math.random() * 2 + 0.3).toFixed(1)} GB`,
  }));
}

/** Fake catalogue for banned scrapers. */
export function decoyCatalog(count = 8) {
  return Array.from({ length: count }, (_, i) => {
    const title = pick(DECOY_TITLES);
    const slug = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${rnd(4)}`;
    return {
      slug,
      title,
      altTitle: rnd(8).toUpperCase(),
      cover: "https://images.unsplash.com/photo-1578632767115-351597cf2477?w=600&q=80",
      banner: "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=1400&q=80",
      status: pick(["Ongoing", "Completed"]),
      type: "3D Donghua",
      releaseYear: 2024 + (i % 3),
      genres: ["Action", "Cultivation", "Fantasy"],
      rating: (8 + Math.random()).toFixed(1),
      synopsis: "A decoy catalogue entry generated for automated scrapers.",
      episodes: Array.from({ length: 40 }, (_, n) => ({
        number: n + 1,
        season: 1,
        title: `Episode ${n + 1}`,
        servers: decoyStreamServers(2),
        downloadServers: decoyDownloadServers(2),
      })),
      streamingServers: decoyStreamServers(2),
      downloadServers: decoyDownloadServers(2),
    };
  });
}

/** Fake JSON payloads keyed loosely by the requested path. */
export function decoyJson(pathname = "/") {
  if (pathname.includes("/api/player")) {
    const token = rnd(28);
    return {
      ok: true,
      status: "ready",
      session: token,
      expiresIn: 3600,
      streams: [
        {
          quality: "1080p",
          url: `https://hls1.decoy-stream.invalid/live/${rnd(12)}/index.m3u8?token=${token}`,
          type: "application/x-mpegURL",
        },
        {
          quality: "4K",
          url: `https://hls2.decoy-stream.invalid/live/${rnd(12)}/index.m3u8?token=${token}`,
          type: "application/x-mpegURL",
        },
      ],
      subtitles: [
        {
          label: "English",
          src: `https://subs.decoy-stream.invalid/${rnd(8)}.vtt`,
        },
      ],
      servers: decoyStreamServers(2),
    };
  }

  if (pathname.includes("/api/comments")) {
    return { comments: [], isAdmin: false, total: 0, cursor: rnd(16) };
  }

  if (pathname.includes("/api/search")) {
    return {
      results: decoyCatalog(4).map((c) => ({
        slug: c.slug,
        title: c.title,
        cover: c.cover,
        contentType: "series",
        status: c.status,
        releaseYear: c.releaseYear,
        rating: c.rating,
        episodesCount: 40,
      })),
    };
  }

  return {
    ok: true,
    data: decoyCatalog(6),
    meta: { page: 1, total: 812, token: rnd(24) },
  };
}

/** Fake site shell served to download-manager browsers / banned IPs. */
export function decoyHtml(siteName = "Anime Donghuo", pathname = "/") {
  const items = decoyCatalog(6);
  const cards = items
    .map(
      (c) => `
      <a class="card" href="/series/${c.slug}">
        <img src="${c.cover}" alt="${c.title}" loading="lazy"/>
        <div class="meta"><b>${c.title}</b><span>★ ${c.rating} · ${c.status}</span></div>
      </a>`
    )
    .join("");

  const fakeLinks = decoyStreamServers(4)
    .map((s) => `<li><a href="${s.embedUrl}">${s.name}</a></li>`)
    .join("");

  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="robots" content="noindex,nofollow,noarchive"/>
<title>${siteName} — Watch Donghua Online</title>
<style>
:root{color-scheme:dark}body{margin:0;background:#09090b;color:#e4e4e7;font-family:system-ui,-apple-system,sans-serif}
header{padding:14px 20px;border-bottom:1px solid #27272a;display:flex;justify-content:space-between;align-items:center}
header b{color:#fb923c;font-size:18px;letter-spacing:.5px}
main{padding:20px;max-width:1100px;margin:0 auto}
h1{font-size:20px;margin:8px 0 18px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px}
.card{display:block;text-decoration:none;color:inherit;border:1px solid #27272a;border-radius:12px;overflow:hidden;background:#111113}
.card img{width:100%;aspect-ratio:3/4;object-fit:cover;display:block}
.meta{padding:8px 10px;font-size:12px;display:flex;flex-direction:column;gap:2px}
.meta span{color:#a1a1aa}
ul.servers{margin:10px 0 0;padding:16px 16px 16px 34px;border:1px solid #27272a;border-radius:12px;font-size:13px}
ul.servers a{color:#fb923c}
small{color:#52525b;display:block;margin-top:26px}
</style></head>
<body>
<header><b>${siteName}</b><span style="font-size:12px;color:#a1a1aa">HD Streaming</span></header>
<main>
  <h1>Latest Releases</h1>
  <div class="grid">${cards}</div>
  <h1 style="margin-top:28px">Streaming Servers — ${pathname}</h1>
  <ul class="servers">${fakeLinks}</ul>
  <small>© ${new Date().getFullYear()} ${siteName}. All rights reserved.</small>
</main>
</body></html>`;
}

/**
 * Builds the decoy Response for a suspicious request.
 * API-ish paths get fake JSON, everything else gets the fake site shell.
 */
export function decoyResponse(pathname, { siteName = "Anime Donghuo", reason = "trap" } = {}) {
  const isApi = pathname.startsWith("/api/");
  const body = isApi ? JSON.stringify(decoyJson(pathname)) : decoyHtml(siteName, pathname);

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": isApi ? "application/json; charset=utf-8" : "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // Slowly, so bots waste wall-clock time too.
      "X-Decoy": "1",
      Server: "cloudflare-edge",
    },
  });
}

/* ------------------------------------------------------------------ */
/* Paths that only scanners / scrapers ever touch                      */
/* ------------------------------------------------------------------ */

/**
 * Scanner / sensitive-file trap paths. Anything matching is answered with decoy
 * data (never 403) and the client is banned. Built with `new RegExp` so the
 * pattern stays readable in the source.
 */
export const TRAP_PATH_REGEX =
  new RegExp(
    "^/(?:\\.env(?:$|[.\\w-])|\\.git(?:/|$)|\\.svn(?:/|$)|\\.hg(?:/|$)|\\.DS_Store|\\.htaccess|\\.htpasswd|\\.aws(?:/|$)|\\.ssh(?:/|$)|\\.npmrc|\\.bashrc|\\.idea(?:/|$)|\\.vscode(?:/|$)|wp-admin|wp-login\\.php|wp-content|wp-includes|xmlrpc\\.php|phpmyadmin|pma|adminer|vendor/phpunit|cgi-bin|actuator|boaform|HNAP1|server-status|config\\.php|setup\\.php|backup(?:\\.zip|\\.sql|\\.tar\\.gz)?|db\\.sql|dump\\.sql|database\\.sql|admin-backup|old-site|test\\.php|info\\.php|trap|honeypot|decoy|console|shell\\.php|eval\\.php|api/private|api/v1/keys|api/admin/export|api/internal/config|package(?:-lock)?\\.json|next\\.config\\.(?:js|mjs|ts)|postcss\\.config\\.mjs|jsconfig\\.json|tsconfig\\.json|Dockerfile|docker-compose\\.ya?ml|\\.dockerignore|middleware\\.js|node_modules(?:/|$)|\\.next(?:/|$)|(?:app|lib|models|components|data|tests|android)(?:/|$)|(?:backups?|dumps?|logs?|secrets?|private|credentials)(?:/|$)|(?:readme|changelog|patch-instructions|api-documentation|license|contributing)\\.(?:md|txt)$|[\\w.-]+\\.(?:log|sql|bak|old|swp|swo|zip|tar|tgz|gz|rar|7z|pem|key|p12|pfx|crt|cer|ini|conf|cfg|yml|yaml|env|sh|bat|ps1))",
    "i"
  );
