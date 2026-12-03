/**
 * GENERIC PAGE READER — player links from ANY page, not only AnimeXin.
 *
 * The batch multi-post and the mass batch used to understand one site's markup.
 * The admin's rule is that a pasted link may be from any site, so this module
 * does the part that is site-independent:
 *
 *   1. Fetch the page (direct, then the relays / proxy pool the site already uses).
 *   2. Find the players it really contains: Dailymotion, Ok.ru, Odysee, Rumble,
 *      YouTube, Vimeo, Mega, Google Drive, Streamtape/Dood, and any <iframe>
 *      that points at a video host.
 *   3. Read the episode number and the series title the page states.
 *
 * Anything the page does not print stays empty. No player, no title and no
 * episode number is ever invented.
 */

import { fetchSourcePage } from "./source-reader.js";
import { canonicalServerName } from "./server-names.js";

const VIDEO_HOST =
  /(?:dailymotion\.com|dai\.ly|ok\.ru|odnoklassniki\.ru|odysee\.com|rumble\.com|youtube\.com|youtu\.be|vimeo\.com|mega\.nz|drive\.google\.com|streamtape\.com|dood\.|doodstream|filemoon|streamwish|vidsrc)/i;

const EMBED_RE = /<iframe\b[^>]*(?:src|data-src|data-lazy-src)=["']([^"']+)["'][^>]*>/gi;
const SOURCE_RE = /<(?:source|video)\b[^>]*(?:src|data-src)=["']([^"']+\.(?:m3u8|mp4)(?:\?[^"']*)?)["']/gi;
const LINK_RE = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,300}?)<\/a>/gi;
const MIRROR_OPTION_RE = /<option\b[^>]*value=["']([^"']+)["'][^>]*>([\s\S]{0,120}?)<\/option>/gi;

function decode(str = "") {
  return String(str)
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}

function stripTags(str = "") {
  return decode(String(str).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** `//host/x` and `/embed/1` -> absolute http(s) URLs. */
function absolute(raw, baseUrl) {
  const value = String(raw || "").trim();
  if (!value) return "";
  try {
    if (/^\/\//.test(value)) return `https:${value}`;
    const u = new URL(value, baseUrl || undefined);
    return /^https?:$/.test(u.protocol) ? u.toString() : "";
  } catch {
    return "";
  }
}

/** Does this host actually serve a video player? */
function isPlayerHost(url = "") {
  try {
    return VIDEO_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The episode number the page states — URL first ("episode-43", "ep-7", "?ep=7"),
 * then the visible heading ("Episode 43", "第43集"). Nothing is guessed from the
 * position of a link.
 */
export function readEpisodeNumber(html = "", pageUrl = "", { strict = false } = {}) {
  let path = "";
  let search = "";
  try {
    const u = new URL(pageUrl);
    path = u.pathname;
    search = u.search;
  } catch {
    path = String(pageUrl || "");
  }

  const explicit =
    path.match(/(?:episode|ep)[-_.]?(\d{1,4})(?=[-/_.]|$)/i) ||
    search.match(/[?&](?:ep|episode|eps)=(\d{1,4})\b/i);
  if (explicit) return Number(explicit[1]);

  // A bare number in the path is only trusted when the caller allows it. On a
  // listing page "/2026/01/show-name/" would otherwise become "episode 2026".
  if (!strict) {
    const bare = path.match(/[-/](\d{1,4})(?:[/-]|$)/);
    if (bare) return Number(bare[1]);
  }

  const text = stripTags(html).slice(0, 4000);
  const fromText =
    text.match(/\b(?:episode|ep\.?)\s*(\d{1,4})\b/i) ||
    text.match(/第\s*(\d{1,4})\s*集/) ||
    text.match(/\b(\d{1,4})\s*(?:话|話)/);
  return fromText ? Number(fromText[1]) : null;
}

/** The series title the page states (og:title, h1, <title>), cleaned of chrome. */
export function readSeriesTitle(html = "", pageUrl = "") {
  const pick = (re) => {
    const m = String(html || "").match(re);
    return m ? stripTags(m[1]) : "";
  };
  let title =
    pick(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    pick(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i) ||
    pick(/<h1\b[^>]*>([\s\S]{0,300}?)<\/h1>/i) ||
    pick(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i);

  title = title
    .replace(/\s*[-–|]\s*(?:watch|stream).*$/i, "")
    .replace(/\s*\|\s*[^|]{0,40}$/i, "")
    .replace(/\b(?:episode|ep\.?)\s*\d{1,4}(?:\s*(?:end|final))?.*$/i, "")
    .replace(/\b(?:subtitle\s+\w+|english\s+sub(?:bed)?|indo\s+sub|sub\s+indo)\b.*$/i, "")
    .replace(/第\s*\d{1,4}\s*集.*$/, "")
    .replace(/[\s\-–—:]+$/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!title) {
    try {
      const slug = new URL(pageUrl).pathname.split("/").filter(Boolean).pop() || "";
      title = slug
        .replace(/-?(?:episode|ep)-?\d{1,4}.*$/i, "")
        .replace(/[-_]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .trim();
    } catch {
      title = "";
    }
  }
  return title;
}

function serverNameFor(url, fallback = "") {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return fallback || "Server";
  }
  if (/dailymotion|dai\.ly/.test(host)) return "Dailymotion";
  if (/ok\.ru|odnoklassniki/.test(host)) return "Ok.ru";
  if (/odysee/.test(host)) return "Odysee";
  if (/rumble/.test(host)) return "Rumble";
  if (/youtu/.test(host)) return "YouTube";
  if (/vimeo/.test(host)) return "Vimeo";
  if (/mega\.nz/.test(host)) return "Mega";
  if (/drive\.google/.test(host)) return "Google Drive";
  if (/streamtape/.test(host)) return "Streamtape";
  if (/dood/.test(host)) return "Doodstream";
  if (/filemoon/.test(host)) return "Filemoon";
  if (/streamwish/.test(host)) return "StreamWish";
  return fallback || canonicalServerName(host, url) || host;
}

/**
 * Every player the page really embeds.
 *
 * Sources, in order of trust: `<option>` mirror lists (Themesia and friends),
 * `<iframe>`, `<video>/<source>`, then `<a href>` only when it points at a known
 * video host (a plain site link is never treated as a player).
 */
export function extractPlayersFromPage(html = "", pageUrl = "") {
  const source = String(html || "");
  const found = new Map();

  const add = (rawUrl, label = "", type = "embed") => {
    const url = absolute(rawUrl, pageUrl);
    if (!url || !/^https?:/i.test(url)) return;
    if (/\.(?:jpg|jpeg|png|webp|gif|svg|css|js)(?:\?|$)/i.test(url)) return;
    const key = url.replace(/\/+$/, "").toLowerCase();
    if (found.has(key)) return;
    found.set(key, { name: serverNameFor(url, stripTags(label)), embedUrl: url, type });
  };

  let m;
  // 1. Mirror dropdowns — the site's own player list.
  while ((m = MIRROR_OPTION_RE.exec(source)) !== null) {
    const value = m[1];
    if (!value || !/^https?:|^\/\//i.test(value)) continue;
    add(value, m[2]);
  }

  // 2. iframes / players.
  while ((m = EMBED_RE.exec(source)) !== null) {
    const url = absolute(m[1], pageUrl);
    if (!url) continue;
    if (isPlayerHost(url) || /\/embed|player|\/e\//i.test(url)) add(m[1]);
  }

  // 3. Direct video files.
  while ((m = SOURCE_RE.exec(source)) !== null) {
    add(m[1], "", "direct");
  }

  // 4. Links that really point at a video host.
  while ((m = LINK_RE.exec(source)) !== null) {
    const url = absolute(m[1], pageUrl);
    if (!url || !isPlayerHost(url)) continue;
    if (/facebook|twitter|x\.com|whatsapp|pinterest|telegram\.me\/share|reddit/i.test(url)) continue;
    add(m[1], m[2]);
  }

  return [...found.values()];
}

/**
 * Reads one page of any site: what it is, which episode, and its players.
 *
 * `html` may be supplied by the caller (pasted markup is authoritative); when it
 * is not, the page is fetched with the same routes the rest of the site uses.
 */
export function cleanLabel(html = "") {
  return stripTags(html);
}

export async function readAnySourcePage(rawUrl, { html = "" } = {}) {
  const url = String(rawUrl || "").trim();
  if (!url && !html) {
    return { ok: false, error: "A page URL or its HTML is required.", servers: [] };
  }

  let pageHtml = String(html || "").trim();
  let via = pageHtml ? "pasted" : "";

  if (!pageHtml && url) {
    try {
      const page = await fetchSourcePage(url);
      pageHtml = String(page?.text || "").trim();
      via = page?.via || "";
    } catch {
      pageHtml = "";
    }
  }

  if (!pageHtml || pageHtml.length < 60) {
    return {
      ok: false,
      error:
        "That page could not be opened from the server. Paste its HTML instead (view-source), or check the link.",
      servers: [],
      via,
    };
  }

  const servers = extractPlayersFromPage(pageHtml, url);
  const title = readSeriesTitle(pageHtml, url);
  const episodeNumber = readEpisodeNumber(pageHtml, url);

  return {
    ok: servers.length > 0,
    error: servers.length ? "" : "No player was found on that page.",
    url,
    via,
    title,
    episodeNumber,
    servers,
  };
}
