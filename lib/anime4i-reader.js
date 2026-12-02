/**
 * ANIME4I READER — a source reader that is **completely separate** from the
 * AnimeXin scraper.
 *
 * Nothing in `lib/animexin-scraper.js` or `app/api/admin/batch-animexin` is
 * touched by this file: AnimeXin keeps working exactly as it does today (its
 * single-episode scrape is proven working and must stay that way). For Anime4i we
 * read the site's own, public structure instead of guessing URLs.
 *
 * What Anime4i actually publishes (verified against the live site)
 * -----------------------------------------------------------------
 *   Details page : https://anime4i.com/anime/i-am-the-fated-villain
 *   Watch pages  : …/i-am-the-fated-villain-episode-1-10-english-subtitles
 *                  …/i-am-the-fated-villain-episode-11-20-english-subtitles
 *                  …/i-am-the-fated-villain-episode-21-30-english-subtitles
 *                  …/i-am-the-fated-villain-episode-31-english-subtitles   (singles)
 *                  …/i-am-the-fated-villain-episode-43-english-subtitles
 *
 * So "Episode 1-10" is ONE page holding ten episodes' players. That block is a
 * single import: it is never expanded into the ten episodes 1…10, because those
 * pages do not exist here.
 *
 * The theme is Themesia ("ts_config"), which is also a WordPress site, so the
 * site's own REST API lists exactly the posts that exist:
 *   GET /wp-json/wp/v2/categories?slug=<series-slug>  -> category id
 *   GET /wp-json/wp/v2/posts?categories=<id>          -> the real episode posts
 *
 * That API is the primary index here: it needs no JavaScript, cannot be confused
 * by ads, and returns the truth (including which entries are blocks).
 */

import { detectPageUnit, deriveSeriesName, parseSeriesTotals, unitLabel } from "./scrape-units.js";
import { fetchSourcePage, readSourceMetadata } from "./source-reader.js";

/** Hosts this reader accepts. */
const ANIME4I_HOSTS = /^(?:[\w-]+\.)*anime4i\.(?:com|net|org|vip|xyz|top|site)$/i;

export function isAnime4iUrl(rawUrl = "") {
  try {
    return ANIME4I_HOSTS.test(new URL(String(rawUrl)).hostname);
  } catch {
    return false;
  }
}

/**
 * Works out both URLs a user might paste:
 *   • `seriesUrl` — the details page that lists every episode
 *   • `seriesSlug` — `i-am-the-fated-villain`, without the episode part
 *
 * Accepts a details page, an episode/block page, or a bare slug.
 */
export function resolveAnime4iSeries(rawUrl = "") {
  const clean = String(rawUrl || "").trim();
  if (!clean) return null;

  let url;
  try {
    url = new URL(/^https?:/i.test(clean) ? clean : `https://anime4i.com/${clean.replace(/^\/+/, "")}`);
  } catch {
    return null;
  }

  // Series slug lives in `/anime/<slug>`; an episode URL carries it in its own
  // path once the episode marker and trailing words are removed.
  const animeMatch = url.pathname.match(/\/anime\/([^/]+)/i);
  let seriesSlug = animeMatch ? animeMatch[1] : "";

  if (!seriesSlug) {
    const last = url.pathname.split("/").filter(Boolean).pop() || "";
    seriesSlug = last
      .toLowerCase()
      .replace(/-(?:episodes?|eps?)(?:-\d.*)?$/, "")
      .replace(/-(?:english|sub|subtitles?).*$/, "")
      .trim();
  }

  if (!seriesSlug) return null;

  return {
    seriesSlug,
    seriesUrl: `${url.origin}/anime/${seriesSlug}`,
    origin: url.origin,
    inputUrl: url.toString(),
    isEpisodeUrl: !animeMatch,
  };
}

/** The unit a single Anime4i watch page stands for ("Episode 1-10" / "Episode 43"). */
export function parseAnime4iWatchUnit(html = "", pageUrl = "") {
  const source = String(html || "");

  // The page says it out loud: "You are watching <title> If the current server…"
  const watching = source.match(
    /You are (?:watching|going to watch)\s*([\s\S]{0,220}?)(?:If the current server|\*\*|<)/i
  );
  if (watching) {
    const unit = detectPageUnit({ title: watching[1] });
    if (unit) return unit;
  }

  const h1 = source.match(/<h1[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]{0,220}?)<\/h1>/i);
  if (h1) {
    const unit = detectPageUnit({ title: h1[1].replace(/<[^>]+>/g, " ") });
    if (unit) return unit;
  }

  const fromSlug = detectPageUnit({
    slug: (() => {
      try {
        return new URL(pageUrl).pathname.split("/").filter(Boolean).pop() || "";
      } catch {
        return "";
      }
    })(),
  });
  if (fromSlug) return fromSlug;

  const title = source.match(/<title[^>]*>([\s\S]{0,220}?)<\/title>/i);
  return title ? detectPageUnit({ title: title[1].replace(/<[^>]+>/g, " ") }) : null;
}

/** Reads the episode list straight out of the details page markup. */
export function parseAnime4iEpisodesFromHtml(html = "", seriesUrl = "") {
  const source = String(html || "");
  const units = [];
  const seen = new Set();

  const push = (rawNum, href, label) => {
    const text = String(rawNum || label || "").replace(/<[^>]+>/g, " ").trim();
    const unit = detectPageUnit({ title: text }) || detectPageUnit({ slug: href || "" });
    if (!unit) return;
    const key = `${unit.start}-${unit.end}`;
    if (seen.has(key)) return;
    seen.add(key);
    units.push({ ...unit, url: href || seriesUrl, title: label || text });
  };

  // Themesia episode table: <li><a href="…-episode-43-…"><div class="epl-num">43</div>…
  const liRe = /<li\b[^>]*>([\s\S]{0,900}?)<\/li>/gi;
  let li;
  while ((li = liRe.exec(source)) !== null) {
    const block = li[1];
    const href = (block.match(/href=["']([^"']*episode[^"']*)["']/i) || [])[1];
    if (!href) continue;
    const num =
      (block.match(/class=["'][^"']*epl-num[^"']*["'][^>]*>([\s\S]{0,40}?)</i) || [])[1] ||
      (block.match(/class=["'][^"']*epl-title[^"']*["'][^>]*>([\s\S]{0,200}?)</i) || [])[1] ||
      "";
    const label = (block.match(/class=["'][^"']*epl-title[^"']*["'][^>]*>([\s\S]{0,200}?)</i) || [])[1] || "";
    push(num, href, label.replace(/<[^>]+>/g, " ").trim());
  }

  // Any other anchor that carries the episode marker.
  if (!units.length) {
    const aRe = /<a\b[^>]*href=["']([^"']+?)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi;
    let a;
    while ((a = aRe.exec(source)) !== null) {
      const href = a[1];
      if (!/episode/i.test(href)) continue;
      push("", href, a[2].replace(/<[^>]+>/g, " ").trim());
    }
  }

  units.sort((x, y) => x.start - y.start || x.end - y.end);
  return units;
}

/** `https://anime4i.com/anime/i-am-the-fated-villain` -> category id (or null). */
async function findSeriesCategory(origin, seriesSlug) {
  const { text } = await fetchSourcePage(
    `${origin}/wp-json/wp/v2/categories?slug=${encodeURIComponent(seriesSlug)}&_fields=id,slug,name,count`,
    { json: true }
  );
  try {
    const list = JSON.parse(text);
    if (Array.isArray(list) && list[0]?.id) return list[0];
  } catch {
    // no usable API + no JSON -> fall through to the HTML list
  }
  return null;
}

/**
 * Reads every unit the series really has.
 *
 * Order of truth:
 *   1. the WordPress REST API (exact posts, blocks included, no JS needed)
 *   2. the details page markup (`<ul class="eplister">`)
 *
 * Returns `{ units, metadata, totals, via }`. `units` is never expanded: a block
 * stays one entry called "Episode 1-10".
 */
export async function readAnime4iSeries(rawUrl, providedHtml = "") {
  const resolved = resolveAnime4iSeries(rawUrl);
  if (!resolved) {
    throw new Error("That does not look like an Anime4i link. It should look like https://anime4i.com/anime/<series-name>");
  }
  const { origin, seriesSlug, seriesUrl } = resolved;

  // --- the details page (also the metadata source) ---
  let html = String(providedHtml || "");
  let via = html ? "pasted html" : "";
  if (!html) {
    const fetched = await fetchSourcePage(seriesUrl);
    html = fetched.text;
    via = fetched.via || "";
  }

  const metadata = readSourceMetadata(html, seriesUrl);
  const totals = parseSeriesTotals(html);

  // When the admin pasted the page, nothing is fetched: the paste is the truth
  // and the answer is instant (no relay timeouts on a blocked host).
  if (providedHtml) {
    const units = parseAnime4iEpisodesFromHtml(html, seriesUrl).map((u) => ({
      ...u,
      url: /^https?:/i.test(u.url || "") ? u.url : new URL(u.url || "", `${origin}/`).toString(),
    }));
    units.sort((a, b) => a.start - b.start || a.end - b.end);
    return {
      ...resolved,
      units,
      metadata,
      totals,
      via: "pasted html",
      pageTitle: metadata.title || deriveSeriesName("", seriesUrl),
    };
  }

  // --- 1. REST API index ---
  let units = [];
  let apiVia = "";
  const category = await findSeriesCategory(origin, seriesSlug);
  if (category?.id) {
    const { text } = await fetchSourcePage(
      `${origin}/wp-json/wp/v2/posts?categories=${category.id}&per_page=100&_fields=slug,link,title`,
      { json: true }
    );
    try {
      const posts = JSON.parse(text);
      if (Array.isArray(posts)) {
        const seen = new Set();
        for (const post of posts) {
          const link = String(post?.link || "");
          if (!link) continue;
          const unit =
            detectPageUnit({ title: post?.title?.rendered || "" }) ||
            detectPageUnit({ slug: String(post?.slug || "") });
          if (!unit) continue;
          const key = `${unit.start}-${unit.end}`;
          if (seen.has(key)) continue;
          seen.add(key);
          units.push({
            ...unit,
            url: link,
            title: String(post?.title?.rendered || "").replace(/<[^>]+>/g, " ").trim(),
          });
        }
        if (units.length) apiVia = "wp-json";
      }
    } catch {
      // ignore: the HTML list below is the fallback
    }
  }

  // --- 2. details-page markup ---
  if (!units.length) {
    units = parseAnime4iEpisodesFromHtml(html, seriesUrl).map((u) => ({
      ...u,
      url: /^https?:/i.test(u.url || "") ? u.url : new URL(u.url || "", `${origin}/`).toString(),
    }));
    if (units.length) apiVia = apiVia || "page";
  }

  units.sort((a, b) => a.start - b.start || a.end - b.end);

  return {
    ...resolved,
    units,
    metadata,
    totals,
    via: [via, apiVia].filter(Boolean).join(" + ") || "none",
    pageTitle: metadata.title || deriveSeriesName("", seriesUrl),
  };
}

/**
 * Human summary used by the admin panel: how many real pages, how many episodes
 * those pages cover, and which ones are blocks.
 */
export function summarizeAnime4iUnits(units = []) {
  const blocks = units.filter((u) => u.isBlock);
  const covered = units.reduce((sum, u) => {
    const a = Number(u.start) || 0;
    const b = Number(u.end ?? u.start) || a;
    return sum + Math.max(0, b - a + 1);
  }, 0);
  return {
    pages: units.length,
    blocks: blocks.length,
    coveredEpisodes: covered,
    latest: units.length ? Math.max(...units.map((u) => Number(u.end ?? u.start) || 0)) : 0,
    first: units.length ? Math.min(...units.map((u) => Number(u.start) || 0)) : 0,
  };
}

/** "Episode 1-10" etc. — re-exported so callers do not need two imports. */
export { unitLabel };
