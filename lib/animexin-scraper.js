import { getDmPool, fetchViaProxy } from "./dm-proxy.js";
import { toEmbedUrl, unwrapIframeSrc } from "./embed-url.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const JUNK_EMBED_HOST =
  /googletagmanager|recaptcha|disqus|facebook\.com\/plugins|platform\.twitter|about:blank/i;

// Known AnimeXin mirror domains — racing all of them simultaneously beats single-host Cloudflare blocks!
const ANIMEXIN_ALT_HOSTS = [
  "animexin.dev",
  "animexin.vip",
  "animexin.top",
  "animexin.xyz",
  "animexinax.com",
];

// Short-lived cache (10 min) so re-clicking or checking mirrors is 0ms instant
const scrapeCache = new Map();
const SCRAPE_CACHE_TTL_MS = 10 * 60 * 1000;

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
  const cleaned = String(raw || "")
    .trim()
    .replace(/[\r\n\t]/g, "")
    .replace(/ /g, "+");
  if (!cleaned || cleaned.length < 12) return "";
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
 * Target players requested by admin (with exact site server names):
 *   1. Hardsub English Dailymotion AX -> "Dailymotion (Fast HD)"
 *   2. Hardsub English Odysee AX      -> "ODYSEE"
 *   3. Hardsub English Rumble AX      -> "Rumble"
 *   4. Hardsub English Ok.ru          -> "Hardsub English Ok.ru"
 */
const TARGET_SPECS = [
  {
    key: "dailymotion",
    exactPattern: /hardsub\s+english\s+dailymotion/i,
    siteServerName: "Dailymotion (Fast HD)",
    order: 1,
  },
  {
    key: "odysee",
    exactPattern: /hardsub\s+english\s+odysee/i,
    siteServerName: "ODYSEE",
    order: 2,
  },
  {
    key: "rumble",
    exactPattern: /hardsub\s+english\s+rumble/i,
    siteServerName: "Rumble",
    order: 3,
  },
  {
    key: "okru",
    exactPattern: /hardsub\s+english\s+ok\.?ru/i,
    siteServerName: "Hardsub English Ok.ru",
    order: 4,
  },
];

export function formatMirrorDisplayName(provider = "", originalLabel = "") {
  if (provider === "dailymotion") return "Dailymotion (Fast HD)";
  if (provider === "odysee") return "ODYSEE";
  if (provider === "rumble") return "Rumble";
  if (provider === "okru") {
    const lang = detectLanguageKey(originalLabel);
    if (lang !== "indonesian") return "Hardsub English Ok.ru";
  }
  return originalLabel || "Server";
}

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
      name: formatMirrorDisplayName(provider, rawLabel),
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
      const fallbackLabel = `Player ${optionPosition} (${provider})`;
      allMirrors.push({
        index: optionPosition,
        name: formatMirrorDisplayName(provider, fallbackLabel),
        originalLabel: fallbackLabel,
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
        name: spec.siteServerName,
        originalLabel: chosen.originalLabel,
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

async function fetchTextWithSignal(url, headers = {}, signal) {
  const res = await fetch(url, {
    signal,
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
      "Cache-Control": "no-cache",
      ...headers,
    },
  });
  const text = await res.text().catch(() => "");
  return { ok: res.ok, status: res.status, text };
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

async function tryWordPressApiWithSignal(origin, slug, signal) {
  if (!slug) throw new Error("no slug");
  const apiUrl = `${origin}/wp-json/wp/v2/posts?slug=${encodeURIComponent(slug)}`;
  const res = await fetchTextWithSignal(apiUrl, { Referer: `${origin}/` }, signal);
  if (!res.ok || !res.text) throw new Error("wp-json non-200");
  const arr = JSON.parse(res.text);
  const post = Array.isArray(arr) ? arr[0] : null;
  if (!post) throw new Error("wp-json empty");
  const titleHtml = post?.title?.rendered
    ? `<h1 class="entry-title">${post.title.rendered}</h1>`
    : "";
  const contentHtml = post?.content?.rendered || "";
  const metaDump = JSON.stringify(post?.meta || {});
  return `${titleHtml}\n${contentHtml}\n${metaDump}`;
}

/**
 * ZERO-DELAY PARALLEL RACE:
 * Instead of trying Direct first (failing on Cloudflare) and ONLY THEN trying relays,
 * we launch Direct + Edge Relays + Alternate AnimeXin Domains + WP REST API + Online Proxies
 * ALL AT TIME t = 0ms simultaneously via `Promise.any`!
 * Whichever path passes Cloudflare first wins immediately (~0.5s - 1.3s) and aborts the rest!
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
  let fetchMethod = html ? "browser-relay" : "race";

  // Return cached instant result if the same URL was just scraped recently
  if (!html) {
    const cached = scrapeCache.get(targetUrl.toLowerCase());
    if (cached && Date.now() - cached.at < SCRAPE_CACHE_TTL_MS) {
      return { ...cached.data, via: `${cached.data.via} (cached)` };
    }
  }

  if (!html) {
    let origin = "https://animexin.dev";
    let pathnameAndSearch = "/";
    try {
      const parsedU = new URL(targetUrl);
      origin = parsedU.origin;
      pathnameAndSearch = `${parsedU.pathname}${parsedU.search}`;
    } catch {}

    const raceController = new AbortController();
    const masterTimer = setTimeout(() => raceController.abort(), 5500);
    const { signal } = raceController;

    try {
      const pool = await getDmPool().catch(() => null);
      const onlineProxies = (pool?.proxies || [])
        .filter((p) => p.status === "online" && p.url)
        .slice(0, 3);

      const raceTasks = [];

      const validateHtmlCandidate = (candidateHtml, sourceUrl, viaLabel) => {
        if (!candidateHtml || isChallengeHtml(candidateHtml)) {
          throw new Error(`${viaLabel} challenged`);
        }
        const check = parseAnimexinHtml(candidateHtml, sourceUrl);
        if (!check.allMirrors.length) {
          throw new Error(`${viaLabel} 0 mirrors`);
        }
        return { parsed: check, via: viaLabel };
      };

      // 1. Direct target URL (0ms start)
      raceTasks.push(
        (async () => {
          const r = await fetchTextWithSignal(targetUrl, { Referer: `${origin}/` }, signal);
          if (!r.ok) throw new Error(`direct ${r.status}`);
          return validateHtmlCandidate(r.text, targetUrl, "direct");
        })()
      );

      // 2. Alternate AnimeXin mirror domains in parallel (0ms start — animexin.vip / .top / .xyz)
      for (const host of ANIMEXIN_ALT_HOSTS) {
        const altUrl = `https://${host}${pathnameAndSearch}`;
        if (altUrl.toLowerCase() === targetUrl.toLowerCase()) continue;
        raceTasks.push(
          (async () => {
            const r = await fetchTextWithSignal(altUrl, { Referer: `https://${host}/` }, signal);
            if (!r.ok) throw new Error(`${host} ${r.status}`);
            return validateHtmlCandidate(r.text, altUrl, host);
          })()
        );
      }

      // 3. Fast Edge Relays in parallel (0ms start — bypasses datacenter IP Cloudflare blocks immediately!)
      const relays = [
        {
          name: "codetabs-relay",
          url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`,
          parse: (txt) => txt,
        },
        {
          name: "allorigins-raw",
          url: `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
          parse: (txt) => txt,
        },
        {
          name: "allorigins-json",
          url: `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`,
          parse: (txt) => {
            try {
              return JSON.parse(txt)?.contents || "";
            } catch {
              return "";
            }
          },
        },
        {
          name: "corsproxy",
          url: `https://corsproxy.io/?url=${encodeURIComponent(targetUrl)}`,
          parse: (txt) => txt,
        },
      ];

      for (const relay of relays) {
        raceTasks.push(
          (async () => {
            const r = await fetchTextWithSignal(relay.url, {}, signal);
            if (!r.ok) throw new Error(`${relay.name} ${r.status}`);
            const bodyHtml = relay.parse(r.text);
            return validateHtmlCandidate(bodyHtml, targetUrl, relay.name);
          })()
        );
      }

      // 4. Configured online proxies in parallel (0ms start)
      for (const p of onlineProxies) {
        raceTasks.push(
          (async () => {
            const pRes = await fetchViaProxy(p.url, targetUrl, {
              headers: {
                "User-Agent": UA,
                Accept: "text/html,application/xhtml+xml",
                "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8",
                Referer: `${origin}/`,
              },
            });
            if (!pRes || !pRes.ok) throw new Error("proxy non-200");
            const text = await pRes.text();
            return validateHtmlCandidate(text, targetUrl, `proxy (${new URL(p.url).hostname})`);
          })()
        );
      }

      // 5. WordPress JSON API on primary + `.vip` (0ms start)
      const slug = extractPostSlugFromUrl(targetUrl);
      if (slug) {
        for (const wpOrigin of [origin, "https://animexin.vip"]) {
          raceTasks.push(
            (async () => {
              const wpHtml = await tryWordPressApiWithSignal(wpOrigin, slug, signal);
              return validateHtmlCandidate(wpHtml, targetUrl, `wp-json (${new URL(wpOrigin).hostname})`);
            })()
          );
        }
      }

      const winner = await Promise.any(raceTasks);
      // Immediately cancel slower in-flight tasks once we have our mirrors!
      raceController.abort();

      const payload = {
        url: targetUrl,
        via: winner.via,
        pageTitle: winner.parsed.pageTitle,
        detectedEpisodeNumber: winner.parsed.detectedEpisodeNumber,
        selectedServers: winner.parsed.selectedServers,
        allMirrors: winner.parsed.allMirrors,
      };
      scrapeCache.set(targetUrl.toLowerCase(), { at: Date.now(), data: payload });
      return payload;
    } catch {
      throw new Error(
        `Cloudflare blocked automated relays for this link. Tap "Paste Page Source" below to decode instantly.`
      );
    } finally {
      clearTimeout(masterTimer);
    }
  }

  // Instant decode path when browser-fetched or pasted HTML is supplied (~1ms, zero network wait!)
  const parsed = parseAnimexinHtml(html, targetUrl);
  const payload = {
    url: targetUrl,
    via: fetchMethod,
    pageTitle: parsed.pageTitle,
    detectedEpisodeNumber: parsed.detectedEpisodeNumber,
    selectedServers: parsed.selectedServers,
    allMirrors: parsed.allMirrors,
  };
  if (parsed.allMirrors.length > 0 && cleanUrl) {
    scrapeCache.set(targetUrl.toLowerCase(), { at: Date.now(), data: payload });
  }
  return payload;
}
