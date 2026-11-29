import { getDmPool, fetchViaProxy } from "./dm-proxy.js";
import { toEmbedUrl, unwrapIframeSrc } from "./embed-url.js";
import { resolvePlayerUrl } from "./player-resolver.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const JUNK_EMBED_HOST =
  /googletagmanager|recaptcha|disqus|facebook\.com\/plugins|platform\.twitter|about:blank/i;

// Known AnimeXin mirror domains in case one domain is behind Cloudflare challenge on a datacenter IP
const ANIMEXIN_ALT_HOSTS = ["animexin.dev", "animexin.vip", "animexin.top"];

function decodeHtmlEntities(str = "") {
  return String(str)
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function stripTags(str = "") {
  return decodeHtmlEntities(String(str).replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function safeBase64Decode(raw = "") {
  let cleaned = String(raw || "")
    .trim()
    .replace(/[\r\n\t]/g, "")
    .replace(/ /g, "+");
  if (!cleaned || cleaned.length < 12) return "";
  // Normalize URL-safe base64 & add padding if needed
  const std = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (std.length % 4)) % 4;
  const padded = std + "=".repeat(padLen);
  try {
    const decoded = Buffer.from(padded, "base64").toString("utf8");
    if (/iframe|src=|https?:\/\/|\/\//i.test(decoded)) {
      return decoded;
    }
    return "";
  } catch {
    return "";
  }
}

function extractEmbedSrcFromValue(rawValue, pageOrigin = "https://animexin.dev") {
  const val = decodeHtmlEntities(String(rawValue || "").trim());
  if (!val) return "";

  let candidate = "";
  if (/^(https?:)?\/\//i.test(val)) {
    candidate = val;
  } else if (/<iframe|<script/i.test(val)) {
    candidate = unwrapIframeSrc(val);
  } else {
    const decoded = decodeHtmlEntities(safeBase64Decode(val));
    if (decoded) {
      if (/^(https?:)?\/\//i.test(decoded.trim())) {
        candidate = decoded.trim();
      } else {
        candidate =
          unwrapIframeSrc(decoded) ||
          (decoded.match(/src\s*=\s*["']([^"']+)["']/i) || [])[1] ||
          (decoded.match(/https?:\/\/[^\s"'<>\\]+/i) || [])[0] ||
          "";
      }
    }
  }

  candidate = decodeHtmlEntities(String(candidate || "").replace(/\\\//g, "/")).trim();
  if (!candidate) return "";
  if (candidate.startsWith("//")) candidate = `https:${candidate}`;
  if (candidate.startsWith("/")) {
    try {
      candidate = new URL(candidate, pageOrigin).toString();
    } catch {
      return "";
    }
  }
  if (!/^https?:\/\//i.test(candidate) || JUNK_EMBED_HOST.test(candidate)) return "";
  return candidate;
}

export function detectProviderKey(label = "", embedUrl = "") {
  const combined = `${label} ${embedUrl}`.toLowerCase();
  if (combined.includes("dailymotion") || combined.includes("dai.ly")) return "dailymotion";
  if (combined.includes("odysee")) return "odysee";
  if (combined.includes("rumble")) return "rumble";
  if (combined.includes("ok.ru") || combined.includes("odnoklassniki") || combined.includes("okcdn")) return "okru";
  if (combined.includes("dtube") || combined.includes("d.tube")) return "dtube";
  if (combined.includes("mega.nz") || /\bmega\b/.test(combined)) return "mega";
  if (combined.includes("gdrive") || combined.includes("drive.google")) return "gdrive";
  if (combined.includes("dood") || combined.includes("playmogo")) return "dood";
  return "other";
}

export function detectLanguageKey(label = "") {
  const lower = String(label || "").toLowerCase();
  const hasEng = /\beng(?:lish)?\b/i.test(lower);
  const hasIndo = /\bindo(?:nesia|nesian)?\b/i.test(lower);
  if (hasEng && hasIndo) return "multi";
  if (hasEng) return "english";
  if (hasIndo) return "indonesian";
  return "multi";
}

/**
 * Target players requested by admin:
 *   1. Hardsub English Dailymotion AX
 *   2. Hardsub English Odysee AX
 *   3. Hardsub English Rumble AX
 */
const TARGET_SPECS = [
  {
    key: "dailymotion",
    exactPattern: /hardsub\s+english\s+dailymotion/i,
    friendlyName: "Server 1 (Dailymotion Eng)",
    order: 1,
  },
  {
    key: "odysee",
    exactPattern: /hardsub\s+english\s+odysee/i,
    friendlyName: "Server 2 (Odysee Eng)",
    order: 2,
  },
  {
    key: "rumble",
    exactPattern: /hardsub\s+english\s+rumble/i,
    friendlyName: "Server 3 (Rumble Eng)",
    order: 3,
  },
];

function isChallengeHtml(html = "") {
  const s = String(html || "");
  if (s.length < 350) return true;
  if (
    /Just a moment\.\.\.|cf-browser-verification|challenge-platform|Attention Required!\s*\|\s*Cloudflare/i.test(
      s
    ) &&
    !/<select[^>]*mirror/i.test(s)
  ) {
    return true;
  }
  return false;
}

/**
 * Parses an AnimeXin episode/movie HTML document (or WordPress REST API post content)
 * and extracts `allMirrors` + `selectedServers` (the 3 English target players).
 */
export function parseAnimexinHtml(html, pageUrl = "https://animexin.dev/") {
  const sourceHtml = String(html || "");
  let pageOrigin = "https://animexin.dev";
  try {
    pageOrigin = new URL(pageUrl).origin;
  } catch {}

  const h1Match =
    sourceHtml.match(/<h1[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i) ||
    sourceHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = h1Match ? stripTags(h1Match[1]) : "";
  const epMatch =
    pageTitle.match(/\b(?:episode|ep)\.?\s*(\d+)\b/i) ||
    String(pageUrl || "").match(/-(?:episode|ep)-(\d+)\b/i);
  const detectedEpisodeNumber = epMatch ? Number(epMatch[1]) : null;

  const allMirrors = [];
  const seenUrls = new Set();

  // Prefer `<select class="mirror">...</select>`, fallback to full HTML
  const mirrorSelectBlocks = [];
  const selectRe = /<select[^>]*class=["'][^"']*\bmirror\b[^"']*["'][^>]*>([\s\S]*?)<\/select>/gi;
  let selMatch;
  while ((selMatch = selectRe.exec(sourceHtml)) !== null) {
    mirrorSelectBlocks.push(selMatch[1]);
  }
  const optionPool = mirrorSelectBlocks.length > 0 ? mirrorSelectBlocks.join("\n") : sourceHtml;

  const optionRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
  let optMatch;
  let optionPosition = 0;

  while ((optMatch = optionRe.exec(optionPool)) !== null) {
    const attrs = optMatch[1] || "";
    const rawLabel = stripTags(optMatch[2] || "");
    if (!rawLabel || /^select\s+video\s+server$/i.test(rawLabel)) continue;

    const valMatch =
      attrs.match(/\bvalue\s*=\s*"([^"]*)"/i) ||
      attrs.match(/\bvalue\s*=\s*'([^']*)'/i) ||
      attrs.match(/\bvalue\s*=\s*([^\s>]+)/i);
    const rawVal = valMatch ? valMatch[1] : "";
    if (!rawVal) continue;

    const embedSrc = extractEmbedSrcFromValue(rawVal, pageOrigin);
    if (!embedSrc) continue;

    optionPosition += 1;
    const normalizedUrl = toEmbedUrl(embedSrc);
    const dedupeKey = `${rawLabel.toLowerCase()}::${normalizedUrl}`;
    if (seenUrls.has(dedupeKey)) continue;
    seenUrls.add(dedupeKey);

    const provider = detectProviderKey(rawLabel, normalizedUrl);
    const language = detectLanguageKey(rawLabel);

    allMirrors.push({
      index: optionPosition,
      originalLabel: rawLabel,
      embedUrl: normalizedUrl,
      rawEmbedUrl: embedSrc,
      provider,
      language,
    });
  }

  // Fallback if page has direct `<iframe src="...">`
  if (allMirrors.length === 0) {
    const iframeRe = /<iframe\b[^>]*\b(?:data-)?src\s*=\s*["']([^"']+)["'][^>]*>/gi;
    let ifMatch;
    while ((ifMatch = iframeRe.exec(sourceHtml)) !== null) {
      const embedSrc = extractEmbedSrcFromValue(ifMatch[1], pageOrigin);
      if (!embedSrc) continue;
      const normalizedUrl = toEmbedUrl(embedSrc);
      if (seenUrls.has(normalizedUrl)) continue;
      seenUrls.add(normalizedUrl);
      optionPosition += 1;
      const provider = detectProviderKey("", normalizedUrl);
      allMirrors.push({
        index: optionPosition,
        originalLabel: `Player ${optionPosition} (${provider})`,
        embedUrl: normalizedUrl,
        rawEmbedUrl: embedSrc,
        provider,
        language: "multi",
      });
    }
  }

  const selectedMirrors = [];
  for (const spec of TARGET_SPECS) {
    const candidates = allMirrors.filter((m) => m.provider === spec.key);
    if (candidates.length === 0) continue;

    const chosen =
      candidates.find((m) => spec.exactPattern.test(m.originalLabel)) ||
      candidates.find((m) => m.language === "english") ||
      candidates.find((m) => m.language !== "indonesian") ||
      null;

    if (chosen) {
      selectedMirrors.push({
        index: chosen.index,
        name: chosen.originalLabel,
        friendlyName: spec.friendlyName,
        embedUrl: chosen.embedUrl,
        provider: spec.key,
        language: chosen.language,
      });
    }
  }

  return {
    pageTitle,
    detectedEpisodeNumber,
    selectedServers: selectedMirrors,
    allMirrors,
  };
}

async function fetchTextWithTimeout(url, headers = {}, timeoutMs = 5500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        ...headers,
      },
    });
    const text = await res.text().catch(() => "");
    return { ok: res.ok, status: res.status, text };
  } catch (e) {
    return { ok: false, status: 0, text: "", error: e.message };
  } finally {
    clearTimeout(timer);
  }
}

function extractPostSlugFromUrl(targetUrl) {
  try {
    const u = new URL(targetUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : "";
  } catch {
    return "";
  }
}

/**
 * Tries WordPress REST API (`/wp-json/wp/v2/posts?slug=<slug>`) which on many
 * AnimeStream WordPress installs bypasses HTML page WAF rules and returns post
 * meta (`ero_embed` / `ab_embedgroup`) or rendered HTML!
 */
async function tryWordPressApiFallback(origin, slug) {
  if (!slug) return "";
  const apiUrl = `${origin}/wp-json/wp/v2/posts?slug=${encodeURIComponent(slug)}`;
  const res = await fetchTextWithTimeout(apiUrl, { Referer: `${origin}/` }, 4500);
  if (!res.ok || !res.text) return "";
  try {
    const arr = JSON.parse(res.text);
    const post = Array.isArray(arr) ? arr[0] : null;
    if (!post) return "";
    const titleHtml = post?.title?.rendered ? `<h1 class="entry-title">${post.title.rendered}</h1>` : "";
    const contentHtml = post?.content?.rendered || "";
    const metaDump = JSON.stringify(post?.meta || {});
    return `${titleHtml}\n${contentHtml}\n${metaDump}`;
  } catch {
    return "";
  }
}

/**
 * Fetches an AnimeXin URL via multi-tier strategy so cloud-datacenter blocks
 * (Cloudflare 403/503) never hang or silently fail:
 *   Tier 1: Direct fetch (5.5s timeout)
 *   Tier 2: Parallel race across online proxies + alternate AnimeXin domains + WP REST API + public CORS relays
 */
export async function scrapeAnimexinPage(rawUrl, providedHtml = "") {
  const cleanUrl = String(rawUrl || "").trim();
  if (!cleanUrl && !providedHtml) {
    throw new Error("Please enter an AnimeXin episode or movie URL.");
  }

  let targetUrl = cleanUrl || "https://animexin.dev/";
  if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
    targetUrl = `https://${cleanUrl}`;
  }

  let html = String(providedHtml || "").trim();
  let fetchMethod = html ? "client-html" : "direct";
  const diagnostics = [];

  if (!html) {
    let origin = "https://animexin.dev";
    let pathnameAndSearch = "/";
    try {
      const parsedU = new URL(targetUrl);
      origin = parsedU.origin;
      pathnameAndSearch = `${parsedU.pathname}${parsedU.search}`;
    } catch {}

    // Tier 1: Fast direct fetch
    const direct = await fetchTextWithTimeout(targetUrl, { Referer: `${origin}/` }, 5500);
    if (direct.ok && !isChallengeHtml(direct.text)) {
      const check = parseAnimexinHtml(direct.text, targetUrl);
      if (check.allMirrors.length > 0) {
        html = direct.text;
        fetchMethod = "direct";
      } else {
        diagnostics.push(`direct HTTP ${direct.status} (0 mirrors in HTML)`);
      }
    } else {
      diagnostics.push(
        direct.status
          ? `direct HTTP ${direct.status}${isChallengeHtml(direct.text) ? " (Cloudflare challenge)" : ""}`
          : `direct error (${direct.error || "timeout"})`
      );
    }

    // Tier 2: Race fallbacks in PARALLEL (never hang sequentially!)
    if (!html) {
      const pool = await getDmPool();
      const onlineProxies = (pool?.proxies || [])
        .filter((p) => p.status === "online" && p.url)
        .slice(0, 4);

      const fallbackTasks = [];

      // 2a. Configured online proxies in parallel
      for (const p of onlineProxies) {
        fallbackTasks.push(
          (async () => {
            const pRes = await fetchViaProxy(p.url, targetUrl, {
              headers: {
                "User-Agent": UA,
                Accept: "text/html,application/xhtml+xml",
                "Accept-Language": "en-US,en;q=0.9",
                Referer: `${origin}/`,
              },
            });
            if (!pRes || !pRes.ok) throw new Error("proxy non-200");
            const text = await pRes.text();
            if (isChallengeHtml(text)) throw new Error("proxy challenge");
            const check = parseAnimexinHtml(text, targetUrl);
            if (!check.allMirrors.length) throw new Error("proxy 0 mirrors");
            return { html: text, via: `proxy (${new URL(p.url).hostname})` };
          })()
        );
      }

      // 2b. Public web relays (AllOrigins / CodeTabs) — residential/edge IPs often pass Cloudflare cleanly
      const relayUrls = [
        {
          name: "relay-allorigins",
          url: `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
        },
        {
          name: "relay-codetabs",
          url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`,
        },
      ];
      for (const relay of relayUrls) {
        fallbackTasks.push(
          (async () => {
            const r = await fetchTextWithTimeout(relay.url, {}, 6500);
            if (!r.ok || isChallengeHtml(r.text)) throw new Error(`${relay.name} failed`);
            const check = parseAnimexinHtml(r.text, targetUrl);
            if (!check.allMirrors.length) throw new Error(`${relay.name} 0 mirrors`);
            return { html: r.text, via: relay.name };
          })()
        );
      }

      // 2c. Alternate AnimeXin mirror domains
      for (const host of ANIMEXIN_ALT_HOSTS) {
        const altUrl = `https://${host}${pathnameAndSearch}`;
        if (altUrl.toLowerCase() === targetUrl.toLowerCase()) continue;
        fallbackTasks.push(
          (async () => {
            const r = await fetchTextWithTimeout(altUrl, { Referer: `https://${host}/` }, 5000);
            if (!r.ok || isChallengeHtml(r.text)) throw new Error(`${host} failed`);
            const check = parseAnimexinHtml(r.text, altUrl);
            if (!check.allMirrors.length) throw new Error(`${host} 0 mirrors`);
            return { html: r.text, via: host };
          })()
        );
      }

      // 2d. WordPress JSON API fallback
      const slug = extractPostSlugFromUrl(targetUrl);
      if (slug) {
        fallbackTasks.push(
          (async () => {
            const wpHtml = await tryWordPressApiFallback(origin, slug);
            if (!wpHtml) throw new Error("wp-json empty");
            const check = parseAnimexinHtml(wpHtml, targetUrl);
            if (!check.allMirrors.length) throw new Error("wp-json 0 mirrors");
            return { html: wpHtml, via: "wp-json" };
          })()
        );
      }

      if (fallbackTasks.length > 0) {
        try {
          const winner = await Promise.any(fallbackTasks);
          if (winner?.html) {
            html = winner.html;
            fetchMethod = winner.via;
          }
        } catch {
          diagnostics.push("all fallbacks blocked/timed out");
        }
      }
    }

    if (!html) {
      throw new Error(
        `AnimeXin blocked cloud server access (${diagnostics.join(", ")}). Tip: tap "Paste Page Source" right below to decode instantly, or add a working proxy in Telegram/Admin.`
      );
    }
  }

  const parsed = parseAnimexinHtml(html, targetUrl);

  // Fast bounded player URL normalization (1.5s max so scraping NEVER hangs on Dailymotion/Rumble!)
  const upgradedSelected = await Promise.all(
    parsed.selectedServers.map(async (srv) => {
      try {
        const resolved = await Promise.race([
          resolvePlayerUrl(srv.embedUrl, { deadlineMs: 1400 }),
          new Promise((res) => setTimeout(() => res(srv.embedUrl), 1500)),
        ]);
        return { ...srv, embedUrl: resolved || srv.embedUrl };
      } catch {
        return srv;
      }
    })
  );

  return {
    url: targetUrl,
    via: fetchMethod,
    pageTitle: parsed.pageTitle,
    detectedEpisodeNumber: parsed.detectedEpisodeNumber,
    selectedServers: upgradedSelected,
    allMirrors: parsed.allMirrors,
  };
}
