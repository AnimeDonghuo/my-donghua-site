import { getDmPool, fetchViaProxy } from "./dm-proxy.js";
import { toEmbedUrl, unwrapIframeSrc, isIncompletePlayerUrl } from "./embed-url.js";

const BROWSER_UAS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
];

const JUNK_EMBED_HOST =
  /googletagmanager|recaptcha|disqus|facebook\.com\/plugins|platform\.twitter|about:blank/i;

// Known AnimeXin mirror domains — racing all of them simultaneously finds whichever domain responds clean!
const ANIMEXIN_ALT_HOSTS = [
  "animexin.dev",
  "animexin.vip",
  "animexin.top",
  "animexin.xyz",
  "animexin.co",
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
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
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
    .replace(/[\r\n\t]/g, "");
  if (!cleaned || cleaned.length < 12) return "";

  // Handle URL-encoded base64 values (`%3D`, `%2B`, `%2F`) inside WordPress JSON / HTML attributes
  if (/%[0-9A-Fa-f]{2}/.test(cleaned)) {
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {}
  }

  cleaned = cleaned.replace(/ /g, "+");
  const std = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (std.length % 4)) % 4;
  const padded = std + "=".repeat(padLen);
  try {
    const decoded = Buffer.from(padded, "base64").toString("utf8");
    if (/iframe|src=|https?:\/\/|\/\/|embed|video/i.test(decoded)) {
      return decoded;
    }
    return "";
  } catch {
    return "";
  }
}

/**
 * True when a scraped value is a player address without its video: it names a
 * real player host but carries no id, e.g. `https://geo.dailymotion.com/player/`
 * or `//ok.ru/videoembed/`.
 *
 * Themesia-based sites (Anime4i and others) publish exactly this in one
 * attribute — the prefix belongs to the player, while the id sits in a DIFFERENT
 * attribute of the same `<option>` (`data-video="x9f8k2p"`) or in the label.
 * Treating such a value as "a real player URL" is what stored half a URL.
 */
function looksLikePlayerPrefix(value = "") {
  const v = decodeHtmlEntities(String(value || "").trim())
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&");
  if (!v) return false;
  let abs = v;
  if (abs.startsWith("//")) abs = `https:${abs}`;
  if (!/^https?:\/\//i.test(abs)) return false;
  if (!/dailymotion|dai\.ly|ok\.ru|odnoklassniki|rumble|odysee/i.test(abs)) return false;
  // Only a bare player address counts — a full URL with an id is a normal mirror.
  return isIncompletePlayerUrl(abs);
}

/**
 * Joins the two halves a Themesia page splits a player across:
 *   value="https://geo.dailymotion.com/player/"  +  data-video="x9f8k2p"
 *   value="https://ok.ru/videoembed"             +  data-video="7034710002228"
 *   value="https://geo.dailymotion.com/player/"  +  label "Dailymotion x9f8k2p"
 * The id is only taken when it really is one (Dailymotion: 5+ id characters,
 * OK.ru: digits); anything else is left alone and the row is dropped later.
 */
function joinPlayerPrefixWithId(prefix, attrsText = "", labelText = "") {
  const raw = decodeHtmlEntities(String(prefix || "").trim()).replace(/^\/\//, "https://");
  const host = (() => {
    try {
      return new URL(raw).hostname.toLowerCase();
    } catch {
      return "";
    }
  })();
  const isOkRu = /(?:^|\.)ok\.ru$/.test(host);
  const idPattern = isOkRu ? /^\d{6,}$/ : /^[A-Za-z0-9_-]{5,}$/;
  const isUrlLike = (value) => /^(?:https?:)?\/\//i.test(value) || /\//.test(value);

  // 1) The id usually sits in a sibling data-* attribute of the same tag.
  const idAttrs = new Set([
    "data-video",
    "data-vid",
    "data-em",
    "data-embed",
    "data-id",
    "data-code",
    "data-slug",
    "data-tplayernv",
  ]);
  const attrRe = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let attrMatch;
  while ((attrMatch = attrRe.exec(String(attrsText || ""))) !== null) {
    const key = String(attrMatch[1] || "").toLowerCase();
    if (!idAttrs.has(key)) continue;
    const value = decodeHtmlEntities((attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "").trim());
    if (!value || isUrlLike(value) || !idPattern.test(value)) continue;
    return buildPlayerUrl(raw, value, host);
  }

  // 2) Some themes write it in the label: "Dailymotion x9f8k2p".
  const fromLabel = String(labelText || "").match(
    /(?:dailymotion|dai\.ly|ok\.ru|odnoklassniki|rumble|odysee)\s*[:#|-]?\s*([A-Za-z0-9_-]{5,})/i
  );
  if (fromLabel && idPattern.test(fromLabel[1])) {
    return buildPlayerUrl(raw, fromLabel[1], host);
  }

  return "";
}

function buildPlayerUrl(prefix, id, host) {
  if (/(?:^|\.)ok\.ru$/.test(host)) return `https://ok.ru/videoembed/${id}`;
  if (/rumble/i.test(host)) return `https://rumble.com/embed/${id}/`;
  if (/odysee/i.test(host)) return `https://odysee.com/$/embed/${id}`;
  // Dailymotion: the player prefix takes `?video=<id>`; `toEmbedUrl` then
  // canonicalises it to the Studio player like every other Dailymotion link.
  return `${prefix}${prefix.includes("?") ? "&" : "?"}video=${encodeURIComponent(id)}`;
}

function extractEmbedSrcFromValue(rawValue, pageOrigin = "https://animexin.dev") {
  let val = decodeHtmlEntities(String(rawValue || "").trim())
    .replace(/\\\//g, "/")
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'");
  if (!val) return "";

  let candidate = "";
  if (/^(https?:)?\/\//i.test(val)) {
    candidate = val;
  } else if (/<iframe|<embed|<video|<script/i.test(val)) {
    candidate =
      unwrapIframeSrc(val) ||
      (val.match(/\b(?:data-litespeed-src|data-lazy-src|data-src|src)\s*=\s*["']([^"']+)["']/i) || [])[1] ||
      "";
  } else {
    const decoded = decodeHtmlEntities(safeBase64Decode(val));
    if (decoded) {
      if (/^(https?:)?\/\//i.test(decoded.trim())) {
        candidate = decoded.trim();
      } else {
        candidate =
          unwrapIframeSrc(decoded) ||
          (decoded.match(/\b(?:data-litespeed-src|data-lazy-src|data-src|src)\s*=\s*["']([^"']+)["']/i) || [])[1] ||
          (decoded.match(/https?:\/\/[^\s"'<>\\]+/i) || [])[0] ||
          (decoded.match(/\/\/[a-z0-9.-]+\.[a-z]{2,}\/[^\s"'<>\\]+/i) || [])[0] ||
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
  const hasEng = /\beng(?:lish)?\b|\bsub\s*eng\b/i.test(lower);
  const hasIndo = /\bindo(?:nesia|nesian)?\b|\bsub\s*indo\b/i.test(lower);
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
 *   4. Hardsub English Ok.ru          -> "Ok.ru"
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
    siteServerName: "Ok.ru",
    order: 4,
  },
  {
    // MEGA is only collected from the sites that really publish it (see
    // MEGA_SOURCE_HOSTS below), so it never shows up out of nowhere.
    key: "mega",
    exactPattern: /mega/i,
    siteServerName: "Mega",
    order: 5,
  },
];

/** Sites that publish MEGA mirrors next to their iframe players. */
const MEGA_SOURCE_HOSTS = /^(?:[\w-]+\.)*(?:animixplay\.com|animix\.com\.in|aniwaves\.org)$/i;

/**
 * All MEGA links found in a page (script blobs, data attributes, plain anchors),
 * already rewritten to MEGA's `/embed/` form with their decryption key intact.
 */
export function extractMegaLinksFromHtml(html = "") {
  const src = String(html || "")
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&");
  const re =
    /https?:\/\/(?:[\w-]+\.)*(?:mega\.nz|mega\.co\.nz|mega\.io)\/(?:file|folder|embed)\/[^\s"'<>\\]+|https?:\/\/(?:[\w-]+\.)*(?:mega\.nz|mega\.co\.nz|mega\.io)\/#![^\s"'<>\\]+/gi;
  const out = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(src)) !== null) {
    const url = m[0].replace(/[).,;]+$/, "");
    const embed = toEmbedUrl(url);
    if (!embed || seen.has(embed)) continue;
    seen.add(embed);
    out.push(embed);
  }
  return out;
}

export function formatMirrorDisplayName(provider = "", originalLabel = "") {
  if (provider === "dailymotion") return "Dailymotion (Fast HD)";
  if (provider === "odysee") return "ODYSEE";
  if (provider === "rumble") return "Rumble";
  // Visitors only ever see "Ok.ru" — no "Hardsub English" prefix, no repetition.
  if (provider === "okru") return "Ok.ru";
  if (provider === "mega") return "Mega";
  return originalLabel || "Server";
}

/** Labels that are only a language (or the generic "All Sub Player") — never shown to visitors. */
const LANGUAGE_ONLY_LABEL =
  /^(?:all\s*sub\s*player\s*\d*|english|eng|indonesia(?:n)?|portuguese|turkish|spanish|italian|multi(?:\s*sub)?|server\s*\d*)$/i;

/** Public name for one mirror: the provider name when known, never a bare language label. */
export function publicMirrorName(mirror = {}, position = 1) {
  const provider = mirror.provider || "other";
  if (provider !== "other") return formatMirrorDisplayName(provider, mirror.originalLabel);
  const label = String(mirror.originalLabel || "").trim();
  if (label && !LANGUAGE_ONLY_LABEL.test(label)) return label;
  return position > 1 ? `Server ${position}` : "Server";
}

/**
 * Turns every parsed mirror into the player list the site actually shows.
 *
 * 1. Preferred: the exact AnimeXin names ("Hardsub English Dailymotion AX", "… Ok.ru", …).
 * 2. The site often labels mirrors **only by language** ("All Sub Player", "All Sub Player 2",
 *    "Indonesia", "English", "Portuguese", …). There the English label is the hardsub English
 *    player whatever host it sits on (Dailymotion, Rumble, Ok.ru, Odysee…), so those are taken
 *    and named after the host that was detected.
 */
export function selectTargetServers(allMirrors = []) {
  const selected = [];
  // Only the servers literally named English count ("English", "English Sub",
  // "Hardsub English Dailymotion AX"). "All Sub Player" and other languages are
  // never chosen while an English server exists.
  const englishLabelled = (m) => {
    const label = String(m.originalLabel || "");
    if (/indo/i.test(label)) return false;
    if (/\ball\s*sub\b/i.test(label)) return false;
    return /\beng(?:lish)?\b/i.test(label);
  };
  const usedProviders = new Set();
  const usedUrls = new Set();

  const push = (mirror, name) => {
    if (!mirror || !mirror.embedUrl || usedUrls.has(mirror.embedUrl)) return false;
    usedUrls.add(mirror.embedUrl);
    selected.push({
      index: mirror.index,
      name,
      originalLabel: mirror.originalLabel,
      embedUrl: mirror.embedUrl,
      provider: mirror.provider,
      language: mirror.language,
    });
    return true;
  };

  // 1. Exact site server names.
  for (const spec of TARGET_SPECS) {
    const candidates = allMirrors.filter((m) => m.provider === spec.key);
    if (candidates.length === 0) continue;
    const chosen =
      candidates.find((m) => spec.exactPattern.test(m.originalLabel)) ||
      candidates.find(englishLabelled) ||
      null;
    if (chosen && !usedProviders.has(spec.key)) {
      usedProviders.add(spec.key);
      push(chosen, spec.siteServerName);
    }
  }
  if (selected.length > 0) return selected;

  // 2. Language-labelled site: the English entries, whatever host they sit on.
  const englishPool = allMirrors.filter(englishLabelled);

  // 3. Last resort (no English-labelled mirror on the page at all): the known
  //    video hosts, still skipping Indonesian and the generic "All Sub Player".
  const providerPool = allMirrors.filter(
    (m) => m.provider !== "other" && m.language !== "indonesian"
  );
  const finalPool = englishPool.length ? englishPool : providerPool;

  for (const mirror of finalPool) {
    if (selected.length >= 4) break;
    if (mirror.provider !== "other" && usedProviders.has(mirror.provider)) continue;
    if (mirror.provider !== "other") usedProviders.add(mirror.provider);
    push(mirror, publicMirrorName(mirror, selected.length + 1));
  }
  return selected;
}

function isChallengeHtml(html = "") {
  const s = String(html || "");
  if (s.length < 250) return true;
  if (
    /Just a moment\.\.\.|cf-browser-verification|challenge-platform|Attention Required!\s*\|\s*Cloudflare|sgcaptcha|LiteSpeed Web Server/i.test(
      s
    ) &&
    !/<select|<option|<iframe|data-em|mirror/i.test(s)
  ) {
    return true;
  }
  return false;
}

/**
 * Parses an AnimeXin episode/movie HTML document, WordPress REST API JSON, RSS feed item,
 * or base64/data-attribute player list and extracts `allMirrors` + `selectedServers`.
 */
export function parseAnimexinHtml(html, pageUrl = "https://animexin.dev/") {
  // Unescape JSON-escaped HTML (`\"`, `\/`) if input came from a JSON/WP/relay wrapper
  const rawInput = String(html || "");
  const sourceHtml =
    rawInput.includes("\\/") && !rawInput.includes("<option")
      ? rawInput.replace(/\\\//g, "/").replace(/\\"/g, '"')
      : rawInput;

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
  let optionPosition = 0;

  const pushMirror = (rawLabel, rawVal) => {
    const cleanLabel = stripTags(rawLabel || "");
    if (/^select\s+video\s+server$/i.test(cleanLabel)) return;
    const embedSrc = extractEmbedSrcFromValue(rawVal, pageOrigin);
    if (!embedSrc) return;
    // Last gate: a known player address with no id ("/player/", "ok.ru/videoembed")
    // is not a player. It is never offered, so a batch can't store a dead row.
    if (isIncompletePlayerUrl(embedSrc)) return;

    const normalizedUrl = toEmbedUrl(embedSrc);
    const provider = detectProviderKey(cleanLabel, normalizedUrl);
    const effectiveLabel = cleanLabel || `Server (${provider})`;
    const dedupeKey = `${effectiveLabel.toLowerCase()}::${normalizedUrl}`;
    if (seenUrls.has(dedupeKey)) return;
    seenUrls.add(dedupeKey);

    optionPosition += 1;
    const language = detectLanguageKey(effectiveLabel);
    allMirrors.push({
      index: optionPosition,
      name: formatMirrorDisplayName(provider, effectiveLabel),
      originalLabel: effectiveLabel,
      embedUrl: normalizedUrl,
      rawEmbedUrl: embedSrc,
      provider,
      language,
    });
  };

  // 1. `<select class="mirror">...</select>` + all `<option value="...">Label</option>` across document
  const mirrorSelectBlocks = [];
  const selectRe = /<select[^>]*class=["'][^"']*\bmirror\b[^"']*["'][^>]*>([\s\S]*?)<\/select>/gi;
  let selMatch;
  while ((selMatch = selectRe.exec(sourceHtml)) !== null) {
    mirrorSelectBlocks.push(selMatch[1]);
  }
  const poolsToScan = mirrorSelectBlocks.length > 0 ? [mirrorSelectBlocks.join("\n"), sourceHtml] : [sourceHtml];

  for (const poolHtml of poolsToScan) {
    if (allMirrors.length > 0) break;
    const optionRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
    let optMatch;
    while ((optMatch = optionRe.exec(poolHtml)) !== null) {
      const attrs = optMatch[1] || "";
      const label = optMatch[2] || "";
      // Every candidate is collected, because the FIRST match is not always the
      // real one: Themesia writes `<option value="" data-src="https://…">` and the
      // empty `value` used to win, silently dropping that player. The first
      // non-empty candidate is used.
      const valueCandidates = [];
      const attrRe =
        /\b(value|data-em|data-video|data-src|data-embed|data-iframe|data-lazy-src|data-litespeed-src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
      let attrMatch;
      while ((attrMatch = attrRe.exec(attrs)) !== null) {
        const value = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
        if (value.trim()) valueCandidates.push(value.trim());
      }
      for (const candidate of valueCandidates) {
        // A candidate that is only the player PREFIX ("https://geo.dailymotion
        // .com/player/", "https://ok.ru/videoembed") is not a player — the id is
        // in another attribute of the same option. Joining the two halves is the
        // fix for the "it added a player but with only half the URL" rows.
        let usable = candidate;
        if (looksLikePlayerPrefix(candidate)) {
          const joined = joinPlayerPrefixWithId(candidate, attrs, label);
          // No id anywhere on that option: the row would be a player that can
          // never play, so it is not offered at all.
          if (!joined) continue;
          usable = joined;
        }
        // Stop at the first candidate that really yields a player URL.
        const before = allMirrors.length;
        pushMirror(label, usable);
        if (allMirrors.length > before) break;
      }
    }
  }

  // 2. ThemeStream / Eastheme `<li|a|button data-em="..." | data-video="..." | data-tplayernv="...">Label</...>`
  const dataAttrRe =
    /<(?:li|a|button|div|span|iframe)\b([^>]*\b(?:data-em|data-video|data-embed|data-src|data-frame|data-lazy-src|data-litespeed-src)\s*=\s*["'][^"']+["'][^>]*)>([\s\S]*?)<\/(?:li|a|button|div|span|iframe)>/gi;
  let daMatch;
  while ((daMatch = dataAttrRe.exec(sourceHtml)) !== null) {
    const attrs = daMatch[1] || "";
    const label = daMatch[2] || "";
    const valMatch = attrs.match(
      /\b(?:data-em|data-video|data-embed|data-src|data-frame|data-lazy-src|data-litespeed-src)\s*=\s*["']([^"']+)["']/i
    );
    if (valMatch && valMatch[1]) {
      let usable = valMatch[1];
      if (looksLikePlayerPrefix(usable)) {
        const joined = joinPlayerPrefixWithId(usable, attrs, label);
        if (!joined) continue;
        usable = joined;
      }
      pushMirror(label, usable);
    }
  }

  // 3. Inline JS arrays / WordPress custom meta JSON (`{"server":"...","link":"..."}` or base64 strings `PGlmcmFtZS...`)
  if (allMirrors.length === 0) {
    // Scan for base64-encoded `<iframe` blocks (`PGlmcmFtZ` or `PGlmcmFtZ` or `aHR0cHM6Ly`)
    const b64Re = /["']((?:PGltZnJhbW|PGI?mcmFtZ|PGlmcmFtZ|PHNjcmlwd|aHR0cHM6Ly)[A-Za-z0-9+/=_-]{16,})["']/g;
    let bMatch;
    while ((bMatch = b64Re.exec(sourceHtml)) !== null) {
      pushMirror("", bMatch[1]);
    }
  }

  // 4. Direct `<iframe src | data-src | data-litespeed-src | data-lazy-src="...">`
  if (allMirrors.length === 0) {
    const iframeRe =
      /<iframe\b[^>]*\b(?:data-litespeed-src|data-lazy-src|data-src|src)\s*=\s*["']([^"']+)["'][^>]*>/gi;
    let ifMatch;
    while ((ifMatch = iframeRe.exec(sourceHtml)) !== null) {
      pushMirror("", ifMatch[1]);
    }
  }

  // 5. Direct raw embed URLs inside scripts/JSON (Dailymotion, Rumble, Odysee, OK.ru)
  if (allMirrors.length === 0) {
    const rawUrlRe =
      /https?:\/\/(?:geo\.dailymotion\.com\/player[^\s"'<>\\]+|(?:www\.)?dailymotion\.com\/embed\/video\/[a-zA-Z0-9]+|rumble\.com\/embed\/[a-zA-Z0-9]+[^\s"'<>\\]*|odysee\.com\/\$\/embed\/[^\s"'<>\\]+|ok\.ru\/videoembed\/\d+[^\s"'<>\\]*)/gi;
    let uMatch;
    while ((uMatch = rawUrlRe.exec(sourceHtml)) !== null) {
      pushMirror("", uMatch[0]);
    }
  }

  // 6. MEGA mirrors — only the sites that actually host them next to their players.
  let pageHostname = "";
  try {
    pageHostname = new URL(pageUrl).hostname;
  } catch {}
  if (MEGA_SOURCE_HOSTS.test(pageHostname)) {
    for (const megaUrl of extractMegaLinksFromHtml(sourceHtml)) {
      pushMirror("Mega", megaUrl);
    }
  } else {
    // Every other site: MEGA is ignored even if the page links one, so a MEGA
    // server only ever appears for the sites that really publish it.
    for (let i = allMirrors.length - 1; i >= 0; i -= 1) {
      if (allMirrors[i].provider === "mega") allMirrors.splice(i, 1);
    }
  }

  const selectedMirrors = selectTargetServers(allMirrors);

  return {
    pageTitle,
    detectedEpisodeNumber,
    selectedServers: selectedMirrors,
    allMirrors,
  };
}

/** Hosts that already are a real video player. */
const KNOWN_EMBED_HOST =
  /(?:dailymotion|dai\.ly|rumble\.|odysee|ok\.ru|odnoklassniki|okcdn|dood|playmogo|dtube|mega\.nz|drive\.google|youtube|youtu\.be)/i;

/**
 * Some episodes point their mirrors at an internal gateway page instead of the player.
 * Fetch those (max 3, in parallel, 5 s each) and swap in the real player URL they hide.
 */
async function resolveUnknownEmbeds(parsed, pageUrl = "") {
  if (!parsed || !Array.isArray(parsed.allMirrors)) return parsed;
  const unknown = parsed.allMirrors
    .filter((m) => m.provider === "other" && m.embedUrl && !KNOWN_EMBED_HOST.test(m.embedUrl))
    .slice(0, 3);
  if (!unknown.length) return parsed;

  await Promise.all(
    unknown.map(async (mirror) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetchTextWithSignal(
          mirror.embedUrl,
          { Referer: pageUrl || mirror.embedUrl },
          controller.signal,
          1
        );
        if (!res || !res.ok) return;
        const inner = parseAnimexinHtml(res.text, mirror.embedUrl);
        const best =
          inner.allMirrors.find(
            (x) => x.provider !== "other" && KNOWN_EMBED_HOST.test(`${x.embedUrl} ${x.rawEmbedUrl || ""}`)
          ) || inner.allMirrors[0];
        if (!best || !best.embedUrl || best.embedUrl === mirror.embedUrl) return;
        mirror.rawEmbedUrl = best.rawEmbedUrl || best.embedUrl;
        mirror.embedUrl = best.embedUrl;
        if (best.provider !== "other") mirror.provider = best.provider;
      } catch {
        // keep the original embed URL
      } finally {
        clearTimeout(timer);
      }
    })
  );
  return parsed;
}

async function fetchTextWithSignal(url, headers = {}, signal, uaIndex = 0) {
  const ua = BROWSER_UAS[uaIndex % BROWSER_UAS.length];
  const res = await fetch(url, {
    signal,
    redirect: "follow",
    headers: {
      "User-Agent": ua,
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
      "Sec-Fetch-Dest": "document",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Site": "none",
      "Sec-Fetch-User": "?1",
      "Upgrade-Insecure-Requests": "1",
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

async function tryWordPressEndpoints(origin, slug, signal) {
  if (!slug) throw new Error("no slug");

  // Try WP v2 posts JSON (includes content + all custom meta fields if exposed)
  const apiUrl = `${origin}/wp-json/wp/v2/posts?slug=${encodeURIComponent(slug)}`;
  const res = await fetchTextWithSignal(
    apiUrl,
    {
      Accept: "application/json,text/plain,*/*",
      Referer: `${origin}/`,
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
    },
    signal,
    1
  );
  if (res.ok && res.text && res.text.trim().startsWith("[")) {
    const arr = JSON.parse(res.text);
    const post = Array.isArray(arr) ? arr[0] : null;
    if (post) {
      const titleHtml = post?.title?.rendered
        ? `<h1 class="entry-title">${post.title.rendered}</h1>`
        : "";
      const contentHtml = post?.content?.rendered || "";
      const fullJsonDump = JSON.stringify(post);
      return `${titleHtml}\n${contentHtml}\n${fullJsonDump}`;
    }
  }

  // Also try WordPress oEmbed endpoint (`?url=...`) which bypasses page cache rules on many WP sites
  const oembedUrl = `${origin}/wp-json/oembed/1.0/embed?url=${encodeURIComponent(
    `${origin}/${slug}/`
  )}`;
  const oeRes = await fetchTextWithSignal(
    oembedUrl,
    { Accept: "application/json", Referer: `${origin}/` },
    signal,
    2
  );
  if (oeRes.ok && oeRes.text) {
    return oeRes.text;
  }

  throw new Error("wp endpoints returned no player data");
}

/**
 * ZERO-DELAY PARALLEL RACE:
 * Launches Direct (with full browser Sec-Fetch headers) + Alternate AnimeXin Domains +
 * Multiple Independent Relays + WordPress JSON/Feed Endpoints + Configured Proxies
 * simultaneously via `Promise.any` (12s ceiling so slower residential relays never cut off early).
 * Also collects exact diagnostic reasons if every single path fails so the admin sees WHY!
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
  // Ensure trailing slash on AnimeXin episode slugs so WordPress doesn't waste a 301 redirect hop
  try {
    const u = new URL(targetUrl);
    if (u.pathname && u.pathname !== "/" && !u.pathname.endsWith("/") && !/\.[a-z0-9]{2,5}$/i.test(u.pathname)) {
      u.pathname = `${u.pathname}/`;
      targetUrl = u.toString();
    }
  } catch {}

  const html = String(providedHtml || "").trim();

  // Instant decode path when browser-fetched or pasted HTML is supplied (~1ms, zero network wait!)
  if (html) {
    const parsed = parseAnimexinHtml(html, targetUrl);
    const payload = {
      url: targetUrl,
      via: "html-decode",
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

  // Return cached instant result if the same URL was just scraped recently
  const cached = scrapeCache.get(targetUrl.toLowerCase());
  if (cached && Date.now() - cached.at < SCRAPE_CACHE_TTL_MS) {
    return { ...cached.data, via: `${cached.data.via} (cached)` };
  }

  let origin = "https://animexin.dev";
  let pathnameAndSearch = "/";
  try {
    const parsedU = new URL(targetUrl);
    origin = parsedU.origin;
    pathnameAndSearch = `${parsedU.pathname}${parsedU.search}`;
  } catch {}

  const raceController = new AbortController();
  // Give 12 seconds (instead of 5.5s!) so slower WordPress/PHP responses or relays don't abort right before finishing
  const masterTimer = setTimeout(() => raceController.abort(), 12000);
  const { signal } = raceController;

  const failureReasons = [];

  try {
    const pool = await getDmPool().catch(() => null);
    const onlineProxies = (pool?.proxies || [])
      .filter((p) => p.status === "online" && p.url)
      .slice(0, 4);

    const raceTasks = [];

    const validateHtmlCandidate = (candidateHtml, sourceUrl, viaLabel) => {
      if (!candidateHtml || candidateHtml.length < 250) {
        const msg = `${viaLabel}: empty`;
        failureReasons.push(msg);
        throw new Error(msg);
      }
      const check = parseAnimexinHtml(candidateHtml, sourceUrl);
      if (check.allMirrors.length > 0) {
        return { parsed: check, via: viaLabel };
      }
      if (isChallengeHtml(candidateHtml)) {
        const msg = `${viaLabel}: bot/WAF challenge`;
        failureReasons.push(msg);
        throw new Error(msg);
      }
      // Check if admin accidentally pasted a series overview URL (contains episode list links, no video mirror)
      if (/class=["'][^"']*eplister[^"']*["']/i.test(candidateHtml)) {
        const msg = `${viaLabel}: series overview page (no episode player on overview URL)`;
        failureReasons.push(msg);
        throw new Error(msg);
      }
      const msg = `${viaLabel}: HTML fetched (${candidateHtml.length} chars) but 0 mirrors matched`;
      failureReasons.push(msg);
      throw new Error(msg);
    };

    // 1. Direct target URL — Desktop Chrome & Mobile Chrome headers (0ms start)
    raceTasks.push(
      (async () => {
        const r = await fetchTextWithSignal(
          targetUrl,
          { Referer: "https://www.google.com/" },
          signal,
          0
        );
        if (!r.ok) {
          failureReasons.push(`direct: HTTP ${r.status}`);
          throw new Error(`direct ${r.status}`);
        }
        return validateHtmlCandidate(r.text, targetUrl, "direct");
      })()
    );

    raceTasks.push(
      (async () => {
        const nocacheUrl = `${targetUrl}${targetUrl.includes("?") ? "&" : "?"}_=${Date.now()}`;
        const r = await fetchTextWithSignal(
          nocacheUrl,
          { Referer: `${origin}/` },
          signal,
          2
        );
        if (!r.ok) throw new Error(`direct-mobile ${r.status}`);
        return validateHtmlCandidate(r.text, targetUrl, "direct-mobile");
      })()
    );

    // 2. Alternate AnimeXin mirror domains in parallel
    for (const host of ANIMEXIN_ALT_HOSTS) {
      const altUrl = `https://${host}${pathnameAndSearch}`;
      if (altUrl.toLowerCase() === targetUrl.toLowerCase()) continue;
      raceTasks.push(
        (async () => {
          const r = await fetchTextWithSignal(altUrl, { Referer: `https://${host}/` }, signal, 1);
          if (!r.ok) {
            failureReasons.push(`${host}: HTTP ${r.status}`);
            throw new Error(`${host} ${r.status}`);
          }
          return validateHtmlCandidate(r.text, altUrl, host);
        })()
      );
    }

    // 3. Independent Web Relays in parallel (handles datacenter IP blocks on LiteSpeed / Hosting WAF / CF)
    const relays = [
      {
        name: "codetabs",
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
      {
        name: "corslol",
        url: `https://api.cors.lol/?url=${encodeURIComponent(targetUrl)}`,
        parse: (txt) => txt,
      },
      {
        name: "thingproxy",
        url: `https://thingproxy.freeboard.io/fetch/${targetUrl}`,
        parse: (txt) => txt,
      },
    ];

    for (const relay of relays) {
      raceTasks.push(
        (async () => {
          const r = await fetchTextWithSignal(relay.url, {}, signal, 0);
          if (!r.ok) {
            failureReasons.push(`${relay.name}: HTTP ${r.status}`);
            throw new Error(`${relay.name} ${r.status}`);
          }
          const bodyHtml = relay.parse(r.text);
          return validateHtmlCandidate(bodyHtml, targetUrl, relay.name);
        })()
      );
    }

    // 4. Configured online proxies in Admin Proxy Pool
    for (const p of onlineProxies) {
      raceTasks.push(
        (async () => {
          const pRes = await fetchViaProxy(p.url, targetUrl, {
            headers: {
              "User-Agent": BROWSER_UAS[0],
              Accept: "text/html,application/xhtml+xml",
              "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
              Referer: `${origin}/`,
            },
          });
          if (!pRes || !pRes.ok) throw new Error("proxy non-200");
          const text = await pRes.text();
          return validateHtmlCandidate(text, targetUrl, `proxy (${new URL(p.url).hostname})`);
        })()
      );
    }

    // 5. WordPress JSON API on primary + `.vip`
    const slug = extractPostSlugFromUrl(targetUrl);
    if (slug) {
      for (const wpOrigin of [origin, "https://animexin.vip"]) {
        raceTasks.push(
          (async () => {
            const wpHtml = await tryWordPressEndpoints(wpOrigin, slug, signal);
            return validateHtmlCandidate(wpHtml, targetUrl, `wp-json (${new URL(wpOrigin).hostname})`);
          })()
        );
      }
    }

    const winner = await Promise.any(raceTasks);
    raceController.abort();

    // Mirrors that point at a gateway page: resolve them to the real player, then
    // (re)pick the servers now that the providers are known.
    await resolveUnknownEmbeds(winner.parsed, targetUrl).catch(() => {});
    winner.parsed.selectedServers = selectTargetServers(winner.parsed.allMirrors);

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
    const isSeriesPage = failureReasons.some((r) => r.includes("series overview page"));
    if (isSeriesPage) {
      throw new Error(
        "That link is a Series Overview page (episode list), not an Episode Watch page. Open a specific episode (e.g. ...-episode-12-subtitle-indonesia/) and paste that link."
      );
    }
    const diagSummary = failureReasons.slice(0, 3).join(" · ");
    throw new Error(
      `AnimeXin host blocked server-to-server requests (${
        diagSummary || "datacenter IP / LiteSpeed firewall"
      }). Paste the page HTML (view-source:${targetUrl}) below to decode all mirrors in 0.1s!`
    );
  } finally {
    clearTimeout(masterTimer);
  }
}

/* ============================================================================
 * SERIES / DETAILS PAGE (one page -> every episode link)
 * ============================================================================ */

/**
 * Parses an AnimeXin **series overview** page and returns every episode link it
 * lists. Used by the mass batch, where the admin pastes only the details page.
 */
export function parseAnimexinSeriesHtml(html = "", pageUrl = "https://animexin.dev/") {
  const source = String(html || "");
  let origin = "https://animexin.dev";
  let pathname = "/";
  try {
    const u = new URL(pageUrl);
    origin = u.origin;
    pathname = u.pathname;
  } catch {}

  const titleMatch =
    source.match(/<h1[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i) ||
    source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = stripTags(titleMatch ? titleMatch[1] : "")
    .replace(/\s*[-–|]\s*animexin.*$/i, "")
    .replace(/\s*[-–|]\s*(?:subtitle\s+indonesia|english\s+sub).*$/i, "")
    .trim();

  // Words of the series slug, e.g. "wan-jie-du-zun-ten-thousand-worlds"
  const seriesWords = pathname
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && w !== "episode" && w !== "subtitle" && w !== "indonesia");

  /** Does this URL belong to the series page we were given? */
  const isSameSeries = (path) => {
    const lower = path.toLowerCase();
    if (!seriesWords.length) return true;
    const words = new Set(lower.split(/[^a-z0-9]+/).filter(Boolean));
    const hits = seriesWords.filter((w) => words.has(w)).length;
    // Require at least 2 shared words (or the whole slug when it is tiny), so
    // bookmarks, category pages and OTHER series are never picked up.
    return hits >= Math.min(2, seriesWords.length);
  };

  /** Episode number from the URL path, the query string or the link text. */
  const detectEpisodeNumber = (path, search, text) => {
    let m =
      path.match(/(?:episode|ep)[-_.]?(\d{1,4})(?=[-/_.]|$)/i) ||
      search.match(/[?&](?:ep|episode|eps)=(\d{1,4})\b/i) ||
      path.match(/-(\d{1,4})(?:-subtitle[^/]*)?\/?$/i);
    if (m) return Number(m[1]);
    const textMatch = String(text || "").match(/\bepisode\s*(\d{1,4})\b/i);
    if (textMatch) return Number(textMatch[1]);
    const bare = String(text || "").trim().match(/^(\d{1,4})$/);
    if (bare) return Number(bare[1]);
    return null;
  };

  const collect = (strict) => {
    const found = [];
    const seenNums = new Set();
    const linkRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,400}?)<\/a>/gi;
    let match;
    while ((match = linkRe.exec(source)) !== null) {
      const href = match[1];
      if (!href || /^(?:#|javascript:|mailto:|tel:)/i.test(href)) continue;
      if (/[?&](?:action=|bookmark|share=)/i.test(href)) continue;
      let abs = href;
      let parsedUrl;
      try {
        parsedUrl = new URL(href, `${origin}/`);
        abs = parsedUrl.toString();
      } catch {
        continue;
      }
      // Same site only (ignore social/other providers).
      if (parsedUrl.origin !== origin) continue;

      const path = parsedUrl.pathname;
      if (strict && !isSameSeries(path)) continue;

      // The details page itself is never an episode.
      if (path.replace(/\/+$/, "").toLowerCase() === pathname.replace(/\/+$/, "").toLowerCase()) {
        continue;
      }

      const label = stripTags(match[2]).replace(/\s+/g, " ").trim();
      const number = detectEpisodeNumber(path, parsedUrl.search, label);
      if (!Number.isFinite(number) || !number || number <= 0) continue;
      if (seenNums.has(number)) continue;

      seenNums.add(number);
      found.push({ number, url: abs, title: label });
    }
    return found;
  };

  // ── The site's OWN episode list wins ──────────────────────────────────────
  //
  // Themesia pages carry the full episode list in `.eplister` (or `#episodelist`),
  // with the real title and the real URL of every episode. That list is
  // authoritative: AnimeXin renames shows, so episode 40 of "Primeval Overlord"
  // really lives at `/ancient-god-sovereign-episode-40-.../` while episodes 1-6
  // live at `/primeval-overlord-episode-6/`. Matching links against the details
  // slug alone therefore lost most of the list (a 40-episode show looked like it
  // had 7), and the URLs that were kept were guesses.
  const episodesFromList = () => {
    const out = [];
    const seen = new Set();
    for (const blockRe of [
      /<div[^>]*class=["'][^"']*\beplister\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
      /<div[^>]*id=["']episodelist["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/i,
      /<ul[^>]*class=["'][^"']*\bclstyle\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i,
    ]) {
      const block = source.match(blockRe);
      if (!block) continue;
      const linkRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,400}?)<\/a>/gi;
      let m;
      while ((m = linkRe.exec(block[1])) !== null) {
        let abs = "";
        try {
          abs = new URL(m[1], `${origin}/`).toString();
        } catch {
          continue;
        }
        if (new URL(abs).origin !== origin) continue;
        const path = new URL(abs).pathname;
        const label = stripTags(m[2]).replace(/\s+/g, " ").trim();
        const number = detectEpisodeNumber(path, new URL(abs).search, label);
        if (!Number.isFinite(number) || !number || number <= 0) continue;
        if (seen.has(number)) continue;
        seen.add(number);
        out.push({ number, url: abs, title: label || `Episode ${number}` });
      }
      if (out.length) break;
    }
    return out;
  };

  // Strict pass: only links that clearly belong to THIS series.
  // Lenient fallback: pages that use bare /episode-12/ slugs.
  let episodes = collect(true);
  if (episodes.length === 0) episodes = collect(false);

  // Merge in whatever the explicit episode list found — it has the real URLs,
  // including every renamed episode the slug match tossed out.
  const fromList = episodesFromList();
  if (fromList.length) {
    const byNumber = new Map(episodes.map((ep) => [ep.number, ep]));
    for (const ep of fromList) {
      const existing = byNumber.get(ep.number);
      if (!existing) byNumber.set(ep.number, ep);
      else if (existing.constructed) byNumber.set(ep.number, ep);
    }
    episodes = [...byNumber.values()];
  }

  episodes.sort((a, b) => a.number - b.number);
  return { pageTitle, episodes };
}

const SERIES_FETCH_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function fetchSeriesHtml(url, timeoutMs = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": SERIES_FETCH_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: "https://www.google.com/",
      },
      cache: "no-store",
    });
    if (!res.ok) return "";
    return await res.text();
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches one AnimeXin series/details page and returns its episode list.
 * Tries the site directly, then the alternate mirror hosts, then two web relays.
 */
/** Markdown reader output -> anchors, so the normal HTML parser can read it. */
function markdownLinksToAnchors(text = "") {
  return String(text || "").replace(
    /\[([^\]\n]{0,180})\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2">$1</a>'
  );
}

/** Every way we can fetch an AnimeXin page (site, mirrors, public relays). */
const SERIES_RELAYS = [
  (url) => url,
  (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  (url) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
  (url) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
  (url) => `https://api.cors.lol/?url=${encodeURIComponent(url)}`,
  (url) => `https://api.allorigins.win/get?url=${encodeURIComponent(url)}`,
  (url) => `https://thingproxy.freeboard.io/fetch/${url}`,
  // Text reader fallback: works from any IP, returns links as markdown (converted below).
  (url) => `https://r.jina.ai/${url}`,
];

function unwrapRelayJson(text = "") {
  const raw = String(text || "").trim();
  if (!raw.startsWith("{")) return raw;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.contents === "string") return parsed.contents;
    if (typeof parsed?.data === "string") return parsed.data;
  } catch {
    // not JSON
  }
  return raw;
}

/**
 * Fetches one page trying the site, the alternate mirror hosts and every relay.
 * Returns { html, via } — or { html: "", via: "" } when nothing worked.
 */
async function fetchSeriesHtmlAny(rawUrl) {
  let pathAndSearch = "/";
  try {
    const parsed = new URL(rawUrl);
    pathAndSearch = `${parsed.pathname}${parsed.search}`;
  } catch {}

  const accept = (text) => {
    const html = unwrapRelayJson(text);
    if (!html || html.length < 300) return "";
    if (isChallengeHtml(html) && !/eplister|episode-|entry-title/i.test(html)) return "";
    // Reader output is markdown — turn its links into anchors for the parser.
    return /^<\s*(?:!doctype|html)/i.test(html.trim()) ? html : markdownLinksToAnchors(html);
  };

  // 1. The admin's proxy pool first: dedicated HTTP proxies bypass IP blocks.
  try {
    const pool = await getDmPool().catch(() => null);
    const onlineProxies = (pool?.proxies || [])
      .filter((p) => p.status === "online" && p.url)
      .slice(0, 5);
    for (const proxy of onlineProxies) {
      const res = await fetchViaProxy(proxy.url, rawUrl, {
        headers: {
          "User-Agent": SERIES_FETCH_UA,
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
          Referer: "https://www.google.com/",
        },
      });
      if (res && res.ok) {
        const html = accept(await res.text());
        if (html) return { html, via: `proxy (${new URL(proxy.url).hostname})` };
      }
    }
  } catch {
    // pool unavailable -> continue with the public relays
  }

  // 2. Direct + mirror hosts + public relays + text reader.
  const targets = [
    { url: rawUrl, via: "direct" },
    ...SERIES_RELAYS.slice(1).map((build) => ({ url: build(rawUrl), via: "relay" })),
    ...ANIMEXIN_ALT_HOSTS.map((host) => ({
      url: `https://${host}${pathAndSearch}`,
      via: host,
    })),
  ];

  for (const target of targets) {
    // eslint-disable-next-line no-await-in-loop
    const html = accept(await fetchSeriesHtml(target.url, 9000));
    if (html) return { html, via: target.via };
  }
  return { html: "", via: "" };
}

/**
 * Reads one AnimeXin series/details page and its paginated pages.
 * Returns every episode link it can see (may be empty when the site renders the
 * list with JavaScript — the caller then builds the URLs from the slug).
 */
export async function scrapeAnimexinSeriesPage(rawUrl, { extraPages = 2 } = {}) {
  const clean = String(rawUrl || "").trim();
  if (!clean) throw new Error("Paste the AnimeXin series (details) page URL.");

  let targetUrl = clean;
  if (!/^https?:\/\//i.test(clean)) targetUrl = `https://${clean}`;
  try {
    const u = new URL(targetUrl);
    if (!u.pathname.endsWith("/")) {
      u.pathname = `${u.pathname}/`;
      targetUrl = u.toString();
    }
  } catch {
    throw new Error("That does not look like a valid URL.");
  }

  const first = await fetchSeriesHtmlAny(targetUrl);
  const merged = new Map();
  let pageTitle = "";
  let via = first.via;

  if (first.html) {
    const parsed = parseAnimexinSeriesHtml(first.html, targetUrl);
    pageTitle = parsed.pageTitle;
    parsed.episodes.forEach((ep) => merged.set(ep.number, ep));
  }

  for (let page = 2; page <= 1 + extraPages; page += 1) {
    const pageUrl = `${targetUrl.replace(/\/+$/, "")}/page/${page}/`;
    // eslint-disable-next-line no-await-in-loop
    const next = await fetchSeriesHtmlAny(pageUrl);
    if (!next.html) break;
    const parsed = parseAnimexinSeriesHtml(next.html, targetUrl);
    if (!parsed.episodes.length) break;
    let added = 0;
    parsed.episodes.forEach((ep) => {
      if (!merged.has(ep.number)) {
        merged.set(ep.number, ep);
        added += 1;
      }
    });
    if (!added) break;
  }

  const episodes = [...merged.values()].sort((a, b) => a.number - b.number);
  return {
    pageTitle: pageTitle || deriveSeriesNameFromUrl(targetUrl),
    episodes,
    url: targetUrl,
    via: via || "none",
  };
}

/** "https://animexin.dev/wan-jie-du-zun-ten-thousand-worlds/" -> "Wan Jie Du Zun Ten Thousand Worlds" */
function deriveSeriesNameFromUrl(rawUrl = "") {
  const slug = seriesSlugFromUrl(rawUrl);
  if (!slug) return "";
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => (w.length > 2 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
}

/* ----------------------------------------------------------------------------/* ----------------------------------------------------------------------------
 * Episode URLs built from the series slug (works even when the episode list is
 * lazy-loaded and never appears in the HTML).
 * -------------------------------------------------------------------------- */

/** "https://animexin.dev/wan-jie-du-zun-ten-thousand-worlds/" -> "wan-jie-du-zun-ten-thousand-worlds" */
export function seriesSlugFromUrl(rawUrl = "") {
  try {
    const u = new URL(String(rawUrl || ""));
    const parts = u.pathname.split("/").filter(Boolean);
    let idx = parts.length - 1;
    // A paginated URL ends in /page/2/ (or /2/) — walk back to the real slug.
    while (idx >= 0 && (/^page$/i.test(parts[idx]) || /^\d+$/.test(parts[idx]))) idx -= 1;
    return (parts[idx] || "").toLowerCase();
  } catch {
    return "";
  }
}

/** Every URL shape AnimeXin uses for one episode of a series. */
export function buildEpisodeUrlCandidates(rawUrl = "", number) {
  const n = Number(number);
  if (!Number.isFinite(n) || n <= 0) return [];
  let origin = "https://animexin.dev";
  try {
    origin = new URL(String(rawUrl)).origin;
  } catch {}
  const slug = seriesSlugFromUrl(rawUrl);
  if (!slug) return [];
  return [
    `${origin}/${slug}-episode-${n}/`,
    `${origin}/${slug}-episode-${n}-subtitle-indonesia/`,
  ];
}

/**
 * Confirms an episode URL really is an episode of that series by fetching it and
 * looking for a player/embed on the page.
 */
export async function probeEpisodeUrl(url) {
  const html = await fetchSeriesHtml(url, 9000);
  if (!html || html.length < 250) return null;
  if (/404\s*not\s*found|page\s+not\s+found/i.test(html) && !/mirror|embed/i.test(html)) {
    return null;
  }
  const hasPlayer =
    /<select[^>]*class=["'][^"']*mirror/i.test(html) ||
    /(?:dailymotion\.com|ok\.ru|odysee\.com|rumble\.com)/i.test(html) ||
    /wp-content\/uploads\/.*\.(?:jpg|webp)/i.test(html);
  if (!hasPlayer) return null;
  return html;
}

/**
 * Builds the URL for every requested episode number from the series slug.
 * No network here: each candidate is verified later by the real episode scan
 * (which already races the site, the mirror hosts and every relay).
 */
export function resolveEpisodeUrlsByNumber(rawUrl, numbers = []) {
  const found = [];
  const missing = [];
  for (const number of numbers) {
    const candidates = buildEpisodeUrlCandidates(rawUrl, number);
    if (!candidates.length) {
      missing.push(Number(number));
      continue;
    }
    found.push({
      number: Number(number),
      url: candidates[0],
      altUrls: candidates.slice(1),
      title: `Episode ${number}`,
      constructed: true,
    });
  }
  return { found, missing };
}
