import { getDmPool, fetchViaProxy } from "./dm-proxy.js";
import { toEmbedUrl, unwrapIframeSrc } from "./embed-url.js";
import { resolvePlayerUrl } from "./player-resolver.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const JUNK_EMBED_HOST =
  /googletagmanager|recaptcha|disqus|facebook\.com\/plugins|platform\.twitter|about:blank/i;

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
  const cleaned = String(raw || "").trim().replace(/\s+/g, "");
  if (!cleaned || cleaned.length < 12) return "";
  try {
    const decoded = Buffer.from(cleaned, "base64").toString("utf8");
    // Only accept if it looks like printable HTML / URL text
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
  // If a server has no explicit "Indonesia"/"Indo" marker on AnimeXin, treat as multi/default
  return "multi";
}

/**
 * Checks whether a mirror option matches the 3 requested target players:
 *   1. Hardsub English Dailymotion AX  (Dailymotion + English / non-Indo)
 *   2. Hardsub English Odysee AX       (Odysee + English / non-Indo)
 *   3. Hardsub English Rumble AX       (Rumble + English / non-Indo)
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

/**
 * Parses an AnimeXin episode/movie HTML document and extracts:
 * - Page metadata (`pageTitle`, `detectedEpisodeNumber`)
 * - `allMirrors`: every option inside `<select class="mirror">` (`Select Video Server`)
 * - `selectedServers`: strictly the 3 requested English players (in exact order:
 *     1. Hardsub English Dailymotion AX
 *     2. Hardsub English Odysee AX
 *     3. Hardsub English Rumble AX
 *   with clean fallback to non-Indonesian Dailymotion/Odysee/Rumble if an episode labels
 *   them e.g. `Dailymotion Eng AX` or `Multi Sub`).
 */
export function parseAnimexinHtml(html, pageUrl = "https://animexin.dev/") {
  const sourceHtml = String(html || "");
  let pageOrigin = "https://animexin.dev";
  try {
    pageOrigin = new URL(pageUrl).origin;
  } catch {}

  // Extract episode title & number if present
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

  // Prefer parsing inside `<select class="mirror">...</select>` first so unrelated
  // filter `<option>` tags on the page are never scanned; fall back to any `<option>`
  // with base64/iframe payload.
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
      index: optionPosition, // 1-based index inside "Select Video Server" (1st = Dailymotion, 4th = Odysee, 11th = Rumble)
      originalLabel: rawLabel,
      embedUrl: normalizedUrl,
      rawEmbedUrl: embedSrc,
      provider,
      language,
    });
  }

  // Fallback if page has direct `<iframe src="...">` without `<select class="mirror">`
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

  // Pick ONLY the 3 requested English target servers:
  //   1. Hardsub English Dailymotion AX
  //   2. Hardsub English Odysee AX
  //   3. Hardsub English Rumble AX
  const selectedMirrors = [];
  for (const spec of TARGET_SPECS) {
    const candidates = allMirrors.filter((m) => m.provider === spec.key);
    if (candidates.length === 0) continue;

    // Priority 1: Exact label match ("Hardsub English Dailymotion AX", etc.)
    // Priority 2: Explicit English label (`Eng` / `English`, not `Indonesia`)
    // Priority 3: Multi-sub / unlabeled (not strictly `Indonesian`-only)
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

async function fetchDirectWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let referer = "https://animexin.dev/";
    try {
      referer = `${new URL(url).origin}/`;
    } catch {}

    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: referer,
      },
    });
    if (!res.ok) return { ok: false, status: res.status, html: "" };
    const html = await res.text();
    return { ok: html.length > 200, status: res.status, html };
  } catch (e) {
    return { ok: false, status: 0, html: "", error: e.message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches an AnimeXin URL on the server (trying direct first, then racing online proxies
 * if the cloud host IP is blocked by Cloudflare/WAF) and resolves the 3 target players.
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

  if (!html) {
    const direct = await fetchDirectWithTimeout(targetUrl, 8500);
    if (direct.ok && /mirror|<iframe|entry-title/i.test(direct.html)) {
      html = direct.html;
    } else {
      // Fallback: try online proxies from pool in case cloud datacenter IP got 403/503
      const pool = await getDmPool();
      const onlineProxies = (pool?.proxies || [])
        .filter((p) => p.status === "online" && p.url)
        .slice(0, 4);

      for (const p of onlineProxies) {
        let referer = "https://animexin.dev/";
        try {
          referer = `${new URL(targetUrl).origin}/`;
        } catch {}
        const pRes = await fetchViaProxy(p.url, targetUrl, {
          headers: {
            "User-Agent": UA,
            Accept: "text/html,application/xhtml+xml",
            "Accept-Language": "en-US,en;q=0.9",
            Referer: referer,
          },
        });
        if (pRes && pRes.ok) {
          const text = await pRes.text().catch(() => "");
          if (text && /mirror|<iframe|entry-title/i.test(text)) {
            html = text;
            break;
          }
        }
      }

      if (!html) {
        throw new Error(
          direct.status === 403 || direct.status === 503
            ? `AnimeXin blocked the server request (HTTP ${direct.status}). Check your link or paste page HTML.`
            : `Could not load AnimeXin page (${direct.status ? `HTTP ${direct.status}` : direct.error || "network error"}).`
        );
      }
    }
  }

  const parsed = parseAnimexinHtml(html, targetUrl);

  // Upgrade Dailymotion / Rumble links through `resolvePlayerUrl` so Rumble watch links
  // & Dailymotion Studio Player IDs are ready immediately on save!
  const upgradedSelected = await Promise.all(
    parsed.selectedServers.map(async (srv) => ({
      ...srv,
      embedUrl: await resolvePlayerUrl(srv.embedUrl, { deadlineMs: 2500 }),
    }))
  );

  return {
    url: targetUrl,
    pageTitle: parsed.pageTitle,
    detectedEpisodeNumber: parsed.detectedEpisodeNumber,
    selectedServers: upgradedSelected,
    allMirrors: parsed.allMirrors,
  };
}
