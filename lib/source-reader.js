/**
 * SOURCE READER — reads *any* donghua/anime source page, not only AnimeXin.
 *
 * Why this exists
 * ---------------
 * The mass batch used to (a) only understand AnimeXin's `<a href>` list, (b) build
 * episode URLs by guessing `{slug}-episode-{n}/`, and (c) expand a range into
 * every integer in it. On sites that publish BLOCKS (anime4i's "Episode 1-10"
 * page) or on streaming sites with a private API (WeTV), all three assumptions
 * break, while a single-episode scrape still works — because that only needs the
 * player list on the page the admin pasted.
 *
 * This module supplies the two missing pieces:
 *   1. `readSourceIndex()` — every unit (block or single) the series page really
 *      links to, from the HTML list *or* from the site's WordPress REST API
 *      (both anime4i and AnimeXin are WordPress + Themesia, and the API returns
 *      exactly the posts that exist — no guessing).
 *   2. `readSourceMetadata()` — title / alt titles / cover / banner / synopsis /
 *      genres / year / status / studio / episode totals straight from the page,
 *      used as the fallback when AniList / MAL / Kitsu / Shikimori / Bangumi have
 *      nothing for a title.
 */

import { detectPageUnit, deriveSeriesName, parseSeriesTotals, seriesBaseSlug } from "./scrape-units.js";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const FETCH_TIMEOUT_MS = 12000;

function decodeEntities(str = "") {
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
  return decodeEntities(String(str).replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** Removes site chrome so a description never carries a site's own boilerplate. */
function cleanText(str = "") {
  return stripTags(str)
    .replace(/\b(watch|stream|download)\b[^.]{0,80}\bonline\b[^.]*\./gi, "")
    .replace(/\bdont forget to\b[^.]*\./gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function timedFetch(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      cache: "no-store",
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        ...headers,
      },
    });
    const text = await res.text().catch(() => "");
    return { ok: res.ok, status: res.status, text };
  } catch {
    return { ok: false, status: 0, text: "" };
  } finally {
    clearTimeout(timer);
  }
}

/** Public readers / CORS relays, used only when the site refuses a direct hit. */
const RELAYS = [
  (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  (url) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
  (url) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
  (url) => `https://api.cors.lol/?url=${encodeURIComponent(url)}`,
];

/**
 * Fetches a page (HTML or the WordPress API JSON) directly first, then through
 * the relays. Returns `{ text, via }` — `text` is "" when every route failed.
 */
export async function fetchSourcePage(url, { json = false } = {}) {
  const accept = json ? { Accept: "application/json" } : {};
  const direct = await timedFetch(url, accept);
  if (direct.ok && direct.text.trim().length > 40) return { text: direct.text, via: "direct" };

  for (const build of RELAYS) {
    // eslint-disable-next-line no-await-in-loop
    const relayed = await timedFetch(build(url), accept);
    if (relayed.ok && relayed.text.trim().length > 40) {
      return { text: relayed.text, via: "relay" };
    }
  }
  return { text: direct.text || "", via: direct.text ? "direct (partial)" : "" };
}

function safeJson(text = "") {
  const raw = String(text || "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

/* ============================================================================
 * 1. SERIES INDEX — what does the series page actually publish?
 * ========================================================================== */

/**
 * Every unit (block or single) linked from a series/details page.
 *
 * A link only counts when it carries an episode marker ("-episode-43-",
 * "episode-1-10", "ep-7") and belongs to the same series slug, so menus,
 * other shows and bookmarks are never picked up.
 */
export function parseSeriesIndex(html = "", pageUrl = "") {
  const source = String(html || "");
  let origin = "";
  try {
    origin = new URL(pageUrl).origin;
  } catch {}

  const pageBase = seriesBaseSlug(pageUrl);
  const units = [];
  const seen = new Set();

  const consider = (href, label) => {
    if (!href || /^(?:#|javascript:|mailto:|tel:)/i.test(href)) return;
    let abs;
    let parsed;
    try {
      parsed = new URL(href, origin ? `${origin}/` : pageUrl || undefined);
      abs = parsed.toString();
    } catch {
      return;
    }
    if (!/^https?:/i.test(abs)) return;
    if (origin && parsed.origin !== origin) return;
    if (/[?&](?:action=|bookmark|share=|replytocom)/i.test(abs)) return;

    // The series/details page itself is never an episode.
    const path = parsed.pathname.replace(/\/+$/, "").toLowerCase();
    const pagePath = (() => {
      try {
        return new URL(pageUrl).pathname.replace(/\/+$/, "").toLowerCase();
      } catch {
        return "";
      }
    })();
    if (path && pagePath && path === pagePath) return;

    const fromLabel = detectPageUnit({ title: label });
    const fromPath = detectPageUnit({ slug: path.split("/").pop() || "" });
    const unit = fromLabel || fromPath;
    if (!unit) return;

    // Same series only — the base slug of the link must match the page's.
    const linkBase = seriesBaseSlug(abs);
    if (pageBase && linkBase && linkBase !== pageBase) return;

    const key = `${unit.start}-${unit.end}`;
    if (seen.has(key)) return;
    seen.add(key);
    units.push({ ...unit, url: abs });
  };

  // a) Every anchor: this covers Themesia episode tables, `<div class="eplister">`
  //    lists and plain WordPress post lists alike.
  const anchorRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,400}?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(source)) !== null) {
    consider(m[1], stripTags(m[2]));
  }

  // b) Attributes some themes put on episode chips without an anchor.
  const chipRe = /<[a-z]+\b[^>]*\bdata-(?:num|ep|episode|eps)=["']([^"']+)["'][^>]*>/gi;
  while ((m = chipRe.exec(source)) !== null) {
    const raw = decodeEntities(m[1]).trim();
    const unit = detectPageUnit({ title: raw });
    if (!unit) continue;
    const key = `${unit.start}-${unit.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // No URL of its own: reuse the page the admin gave us as the block's page.
    units.push({ ...unit, url: pageUrl });
  }

  // Newest first, like the site shows them.
  units.sort((a, b) => b.start - a.start || b.end - a.end);
  return units;
}

/**
 * Finds the WordPress category that belongs to this series, so the REST API can
 * list the real posts. Both anime4i and AnimeXin are WordPress + Themesia, where
 * every series is a category named after its slug.
 */
async function resolveWpCategory(origin, baseSlug) {
  if (!origin || !baseSlug) return null;
  const slugGuess = baseSlug.replace(/^anime-/, "");
  for (const slug of [baseSlug, slugGuess]) {
    // eslint-disable-next-line no-await-in-loop
    const { text } = await fetchSourcePage(
      `${origin}/wp-json/wp/v2/categories?slug=${encodeURIComponent(slug)}&_fields=id,slug,name`,
      { json: true }
    );
    const list = safeJson(text);
    if (Array.isArray(list) && list[0]?.id) return list[0];
  }
  return null;
}

/**
 * The posts that really exist for a series, read from its WordPress REST API.
 *
 * This is the reliable path on themesia sites: posts are JS-rendered on the
 * page sometimes, but the API always returns the truth — including which
 * episodes are BLOCKS ("episode-1-10").
 */
export async function discoverViaWordPressApi(pageUrl) {
  let origin = "";
  try {
    origin = new URL(pageUrl).origin;
  } catch {
    return { units: [], via: "" };
  }
  const baseSlug = seriesBaseSlug(pageUrl);
  if (!baseSlug) return { units: [], via: "" };

  const category = await resolveWpCategory(origin, baseSlug);
  const fields = "_fields=slug,link,title";
  const urls = [];
  if (category?.id) {
    urls.push(`${origin}/wp-json/wp/v2/posts?categories=${category.id}&per_page=100&${fields}`);
  }
  // Also a search restricted to the series words, in case there is no category.
  const words = baseSlug.split("-").filter((w) => w.length > 2).slice(0, 5).join(" ");
  if (words) {
    urls.push(`${origin}/wp-json/wp/v2/posts?search=${encodeURIComponent(words)}&per_page=100&${fields}`);
  }

  for (const apiUrl of urls) {
    // eslint-disable-next-line no-await-in-loop
    const { text, via } = await fetchSourcePage(apiUrl, { json: true });
    const rows = safeJson(text);
    if (!Array.isArray(rows) || !rows.length) continue;
    const units = [];
    const seen = new Set();
    for (const row of rows) {
      const link = String(row?.link || "");
      const slug = String(row?.slug || "");
      const title = stripTags(row?.title?.rendered || "");
      if (!link || seriesBaseSlug(link) !== baseSlug) continue;
      const unit = detectPageUnit({ title, slug, url: link });
      if (!unit) continue;
      const key = `${unit.start}-${unit.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      units.push({ ...unit, url: link, title });
    }
    if (units.length) {
      units.sort((a, b) => b.start - a.start || b.end - a.end);
      return { units, via: `wp-json (${via})`, category: category?.name || "" };
    }
  }
  return { units: [], via: "" };
}

/**
 * Full index read: the page HTML first (works everywhere), then the WordPress
 * API (works when the list is rendered by JavaScript).
 */
export async function readSourceIndex(pageUrl, html = "") {
  let pageHtml = String(html || "");
  let via = "html";
  let finalUrl = pageUrl;
  if (!pageHtml) {
    const fetched = await fetchSourcePage(pageUrl);
    pageHtml = fetched.text;
    via = fetched.via || "html";
  }

  let units = parseSeriesIndex(pageHtml, finalUrl);
  const totals = parseSeriesTotals(pageHtml);

  if (!units.length) {
    const wp = await discoverViaWordPressApi(pageUrl);
    if (wp.units.length) {
      units = wp.units;
      via = wp.via;
    }
  }

  return {
    url: finalUrl,
    html: pageHtml,
    units,
    totals,
    via,
    seriesName: deriveSeriesName(extractTitle(pageHtml), pageUrl),
  };
}

/* ============================================================================
 * 2. ONE WATCH PAGE -> its unit (block or single) + its player list
 * ========================================================================== */

function extractTitle(html = "") {
  const h1 =
    html.match(/<h1[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]{0,300}?)<\/h1>/i) ||
    html.match(/<h1\b[^>]*>([\s\S]{0,300}?)<\/h1>/i);
  if (h1) return stripTags(h1[1]);
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  if (og) return decodeEntities(og[1]);
  const title = html.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i);
  return title ? stripTags(title[1]) : "";
}

/**
 * The unit a single watch page stands for. Reads the page's own episode chip /
 * heading first ("You are watching … Episode 1-10"), then the URL slug.
 */
export function parseWatchPageUnit(html = "", pageUrl = "") {
  const source = String(html || "");

  const heading =
    source.match(/You are (?:watching|going to watch)\s*([\s\S]{0,200}?)If the current server/i) ||
    source.match(/<h1\b[^>]*>([\s\S]{0,200}?)<\/h1>/i);
  if (heading) {
    const unit = detectPageUnit({ title: stripTags(heading[1]) });
    if (unit) return unit;
  }

  const fromUrl = detectPageUnit({ slug: seriesBaseSlug(pageUrl) || pageUrl, url: pageUrl });
  if (fromUrl) return fromUrl;

  return detectPageUnit({ title: extractTitle(source) });
}

/* ============================================================================
 * 3. METADATA STRAIGHT FROM THE PAGE (the fallback when every API is empty)
 * ========================================================================== */

const GENRE_NOISE = new Set([
  "home",
  "anime",
  "donghua",
  "genres",
  "genre",
  "all",
  "movies",
  "series",
  "ongoing",
  "completed",
]);

/** Reads `<b>Status:</b> Ongoing` style info blocks (Themesia's `.spe`/`.infox`). */
function readInfoField(html = "", label = "") {
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<b[^>]*>\\s*${esc}\\s*:?\\s*</b>\\s*([\\s\\S]{0,200}?)</(?:span|div|li|p|td)>`, "i"),
    new RegExp(`<strong[^>]*>\\s*${esc}\\s*:?\\s*</strong>\\s*([\\s\\S]{0,200}?)</(?:span|div|li|p|td)>`, "i"),
    new RegExp(`${esc}\\s*:?\\s*</?[^>]*>\\s*([^<]{1,80})`, "i"),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m) {
      const value = stripTags(m[1]).replace(/^[:\-\s]+/, "").trim();
      if (value && value.length <= 120) return value;
    }
  }
  return "";
}

function metaContent(html = "", key = "") {
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']*)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${key}["']`, "i"),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1].trim()) return decodeEntities(m[1].trim());
  }
  return "";
}

/** Longest `"description":"…"` string in the page's JSON blobs (streaming sites). */
function readJsonDescription(html = "") {
  const out = [];
  const re = /["'](?:description|brief|intro|synopsis)["']\s*:\s*"((?:[^"\\]|\\.){40,2000})"/gi;
  let m;
  while ((m = re.exec(html)) !== null) out.push(m[1]);
  if (!out.length) return "";
  const best = out
    .map((s) => {
      try {
        return JSON.parse(`"${s.replace(/\\"/g, '"').replace(/"/g, '\\"')}"`);
      } catch {
        return s;
      }
    })
    .sort((a, b) => b.length - a.length)[0];
  return cleanText(best);
}

/**
 * Title, alt titles, artwork, synopsis, genres, year, status, studio and episode
 * totals — read from the source page itself.
 *
 * Everything returned is a fact printed on the page. Empty fields stay empty:
 * this never invents a synopsis, a poster or a rating.
 */
export function readSourceMetadata(html = "", pageUrl = "") {
  const source = String(html || "");
  const totals = parseSeriesTotals(source) || {};

  const title = deriveSeriesName(extractTitle(source), pageUrl);

  // Alternative titles: Themesia prints them in `.alternative`.
  let altTitle = "";
  const altBlock =
    source.match(/<div[^>]*class=["'][^"']*alternative[^"']*["'][^>]*>([\s\S]{0,600}?)<\/div>/i) ||
    source.match(/<span[^>]*class=["'][^"']*alternative[^"']*["'][^>]*>([\s\S]{0,600}?)<\/span>/i);
  if (altBlock) altTitle = stripTags(altBlock[1]).replace(/^alternat(?:ive|e)\s*(?:titles?|names?)?\s*[:\-]?\s*/i, "");

  // Artwork: og:image first, then the page's own poster markup.
  let cover =
    metaContent(source, "og:image") ||
    metaContent(source, "twitter:image") ||
    (source.match(/<div[^>]*class=["'][^"']*(?:thumb|poster)[^"']*["'][^>]*>[\s\S]{0,300}?<img[^>]+src=["']([^"']+)["']/i) || [])[1] ||
    (source.match(/<img[^>]+itemprop=["']image["'][^>]+src=["']([^"']+)["']/i) || [])[1] ||
    "";
  cover = decodeEntities(String(cover || "").trim());

  let banner =
    metaContent(source, "og:image:secure_url") ||
    (source.match(/<div[^>]*class=["'][^"']*(?:banner|backdrop)[^"']*["'][^>]*>[\s\S]{0,300}?<img[^>]+src=["']([^"']+)["']/i) || [])[1] ||
    "";
  banner = decodeEntities(String(banner || "").trim());

  // Synopsis: Themesia's `.synp` / itemprop description, else the page's own
  // description JSON/ meta (streaming sites keep the real blurb in JSON).
  let synopsis = "";
  const synBlock =
    source.match(/<div[^>]*class=["'][^"']*(?:synp|synopsis|summary)[^"']*["'][^>]*>([\s\S]{0,3000}?)<\/div>/i) ||
    source.match(/<div[^>]*itemprop=["']description["'][^>]*>([\s\S]{0,3000}?)<\/div>/i) ||
    source.match(/<section[^>]*class=["'][^"']*synopsis[^"']*["'][^>]*>([\s\S]{0,3000}?)<\/section>/i);
  if (synBlock) synopsis = cleanText(synBlock[1]);
  if (!synopsis) synopsis = readJsonDescription(source);
  if (!synopsis) synopsis = cleanText(metaContent(source, "og:description") || "");
  // A generic "Watch X in full HD online for free" line is not a synopsis.
  if (/^(?:watch|stream|download)\b/i.test(synopsis) && synopsis.length < 160) synopsis = "";

  // Genres: links into /genres/ or /genre/, plus itemprop="genre".
  const genres = [];
  const genreRe =
    /<a\b[^>]*href=["'][^"']*\/genres?\/([^"']+)["'][^>]*>([\s\S]{0,80}?)<\/a>|<[a-z]+[^>]*itemprop=["']genre["'][^>]*>([\s\S]{0,80}?)<\/[a-z]+>/gi;
  let gm;
  while ((gm = genreRe.exec(source)) !== null) {
    const slug = (gm[1] || "").toLowerCase();
    const name = stripTags(gm[2] || gm[3] || "");
    if (!name || name.length > 40) continue;
    if (GENRE_NOISE.has(slug) || GENRE_NOISE.has(name.toLowerCase())) continue;
    if (!genres.some((g) => g.toLowerCase() === name.toLowerCase())) genres.push(name);
  }

  const statusRaw = readInfoField(source, "Status");
  const status = /completed|finished/i.test(statusRaw)
    ? "Completed"
    : /upcoming|not yet/i.test(statusRaw)
    ? "Upcoming"
    : /ongoing|airing|current/i.test(statusRaw)
    ? "Ongoing"
    : "";

  const studio = readInfoField(source, "Studio") || readInfoField(source, "Producers");
  const typeRaw = readInfoField(source, "Type");
  const releasedRaw = readInfoField(source, "Released") || readInfoField(source, "Aired");
  const yearMatch = releasedRaw.match(/\b(19|20)\d{2}\b/);
  const ratingRaw =
    readInfoField(source, "Rating") ||
    (source.match(/itemprop=["']ratingValue["'][^>]*content=["']([\d.]+)["']/i) || [])[1] ||
    "";
  const episodesRaw = readInfoField(source, "Episodes");
  const totalEpisodes = Number(totals.totalEpisodes) || Number(episodesRaw.replace(/[^\d]/g, "")) || null;
  const releasedEpisodes = Number(totals.releasedEpisodes) || null;

  return {
    source: (() => {
      try {
        return new URL(pageUrl).hostname.replace(/^www\./, "");
      } catch {
        return "";
      }
    })(),
    title,
    altTitle: altTitle.length <= 300 ? altTitle : "",
    cover,
    banner: banner || cover,
    synopsis,
    genres: genres.slice(0, 12),
    status,
    studio,
    releaseYear: yearMatch ? Number(yearMatch[0]) : null,
    rating: ratingRaw ? String(ratingRaw).slice(0, 8) : "",
    contentType: /movie|film/i.test(typeRaw) ? "movie" : "series",
    typeRaw,
    totalEpisodes,
    releasedEpisodes,
    currentRange: totals.currentRange || "",
  };
}

/**
 * Reads a page once and returns everything the admin UI needs about it:
 * the unit it holds, its metadata and its player list (the caller scrapes the
 * players with the existing parser so single-episode and mass paths agree).
 */
export async function readSourcePage(url, html = "") {
  let pageHtml = String(html || "");
  let via = "html";
  if (!pageHtml) {
    const fetched = await fetchSourcePage(url);
    pageHtml = fetched.text;
    via = fetched.via || "";
  }
  return {
    url,
    html: pageHtml,
    via,
    unit: parseWatchPageUnit(pageHtml, url),
    metadata: readSourceMetadata(pageHtml, url),
  };
}
