/**
 * CUSTOM SOURCE READER — the fallback for sites no free API knows.
 *
 * When AniList / MAL / Kitsu / Shikimori / Bangumi all come back empty (very
 * common for brand-new donghua and for streaming-only releases), the title,
 * artwork and description still exist — on the source page itself. This module
 * reads them from there.
 *
 * It accepts either
 *   • the page's HTML  (fetched by the server, or pasted by the admin), or
 *   • the page's plain text / markdown (what a text reader returns),
 *
 * because streaming sites render with JavaScript and often refuse a bare
 * server-side request. Anything the page does not actually print stays empty —
 * this never invents a poster, a blurb, a rating or an episode count.
 */

const SITE_SUFFIX =
  /\s*[-–—|]\s*(?:watch\s+online(?:\s+on\s+[^|]+)?|wetv|iqiyi|youku|bilibili|viki|crunchyroll|anime4i|animexin|.*?\bsub\b.*)$/i;

/** Which reader a URL belongs to. */
export function detectSourceKind(rawUrl = "") {
  let host = "";
  try {
    host = new URL(String(rawUrl)).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return { kind: "unknown", host: "", label: "" };
  }
  if (/anime4i\./.test(host)) return { kind: "anime4i", host, label: "Anime4i" };
  if (/animexin\./.test(host)) return { kind: "animexin", host, label: "AnimeXin" };
  if (/(?:^|\.)wetv\.vip$/.test(host)) return { kind: "wetv", host, label: "WeTV" };
  if (/(?:^|\.)iq\.com$|iqiyi\./.test(host)) return { kind: "iqiyi", host, label: "iQIYI" };
  if (/youku\./.test(host)) return { kind: "youku", host, label: "Youku" };
  if (/bilibili\./.test(host)) return { kind: "bilibili", host, label: "Bilibili" };
  if (/viki\./.test(host)) return { kind: "viki", host, label: "Viki" };
  return { kind: "generic", host, label: host };
}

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
  return decodeEntities(String(str).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const isHtml = (src = "") => /<\s*(?:!doctype|html|head|body|div|meta|a\b)/i.test(String(src).slice(0, 4000));

function metaTag(src, key) {
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${key}["'][^>]+content=["']([^"']*)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name|itemprop)=["']${key}["']`, "i"),
  ];
  for (const re of patterns) {
    const m = src.match(re);
    if (m && m[1].trim()) return decodeEntities(m[1].trim());
  }
  return "";
}

/** Longest real description held in the page's JSON blobs (streaming sites). */
function jsonDescription(src) {
  const re = /["'](?:description|brief|intro|introduction|synopsis|summary)["']\s*:\s*"((?:[^"\\]|\\.){40,4000})"/gi;
  const found = [];
  let m;
  while ((m = re.exec(src)) !== null) found.push(m[1]);
  if (!found.length) return "";
  const best = found.sort((a, b) => b.length - a.length)[0];
  return stripTags(best.replace(/\\n/g, " ").replace(/\\"/g, '"')).replace(/\s+/g, " ").trim();
}

/** Normalises reader markdown so the same regexes work on both inputs. */
function asPlain(src = "") {
  return String(src)
    .replace(/!\[[^\]]*\]\(([^)]+)\)/g, " ") // images
    .replace(/\[([^\]]*)\]\(([^)]+)\)/g, "$1") // links -> their text
    .replace(/^[#>*\-\s]+/gm, "")
    .replace(/\*\*/g, "")
    .replace(/\\/g, "")
    .trim();
}

/** Text between two markers (works on HTML and on markdown). */
function between(plain, startRe, endRe) {
  const s = plain.search(startRe);
  if (s < 0) return "";
  const from = plain.slice(s).replace(startRe, "");
  const e = endRe ? from.search(endRe) : -1;
  return (e >= 0 ? from.slice(0, e) : from).trim();
}

/**
 * Reads a source page into the same shape the rest of the app uses.
 *
 * Returns
 *   { provider, title, altTitle, cover, banner, synopsis, genres,
 *     releaseYear, rating, status, totals, units, via }
 *
 * `units` are the episodes/plays the page links to. For a streaming site that
 * is one unit per episode; for a source that groups them the unit keeps its
 * range. An empty list is honest — the page simply did not list any.
 */
export function readCustomSource(raw = "", pageUrl = "") {
  const src = String(raw || "");
  if (!src.trim()) return null;

  const html = isHtml(src);
  const plain = html ? stripTags(src) : asPlain(src);

  // ---- title -------------------------------------------------------------
  let title = "";
  if (html) {
    const og = metaTag(src, "og:title") || metaTag(src, "twitter:title");
    const h1 = src.match(/<h1\b[^>]*>([\s\S]{0,300}?)<\/h1>/i);
    title = stripTags(og || (h1 ? h1[1] : "")) || stripTags((src.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i) || [])[1] || "");
  }
  if (!title) {
    // Reader text starts with "Title: …" or a "# Heading".
    const t = plain.match(/^\s*Title:\s*(.+)$/im);
    title = t ? t[1].trim() : (plain.match(/^\s*(.+)$/m) || [])[1] || "";
  }
  title = decodeEntities(String(title))
    .replace(SITE_SUFFIX, "")
    .replace(/\s*[-–—|]\s*$/, "")
    .trim();

  // ---- artwork -----------------------------------------------------------
  let cover = "";
  if (html) {
    cover =
      metaTag(src, "og:image") ||
      metaTag(src, "og:image:secure_url") ||
      metaTag(src, "twitter:image") ||
      "";
  }
  if (!cover) {
    // The album cover is the biggest image that is not an episode thumbnail.
    const imgs = [...src.matchAll(/https?:\/\/[^\s"'<>)\\]*?(?:vcover|cover|poster|thumb)[^\s"'<>)\\]*/gi)]
      .map((m) => decodeEntities(m[0]).replace(/[.,;]+$/, ""))
      .filter((u) => !/\/(?:w|u|x|d|v|j|g|s|h|i|k|p|m|o)[0-9a-z]{8,}_hz\.jpg/i.test(u));
    cover = imgs[0] || "";
  }
  cover = String(cover || "").trim();

  let banner = html ? metaTag(src, "og:image:secure_url") || "" : "";
  banner = String(banner || "").trim() || cover;

  // ---- synopsis ----------------------------------------------------------
  let synopsis = "";
  if (html) {
    const block =
      src.match(/<(?:div|section|p)[^>]*(?:class|id)=["'][^"']*(?:synopsis|summary|description|intro)[^"']*["'][^>]*>([\s\S]{0,4000}?)<\/(?:div|section|p)>/i) ||
      src.match(/<div[^>]*itemprop=["']description["'][^>]*>([\s\S]{0,4000}?)<\/div>/i);
    if (block) synopsis = stripTags(block[1]);
  }
  if (!synopsis) synopsis = jsonDescription(html ? src : src);
  if (!synopsis) {
    synopsis = between(
      plain,
      /\b(?:introduction|synopsis|description|summary)\s*:?\s*/i,
      /\b(?:playlist|episodes?|cast|genres?|share|comments?|play)\b/i
    );
  }
  if (!synopsis && html) synopsis = stripTags(metaTag(src, "og:description"));
  synopsis = String(synopsis || "")
    .replace(/\s+/g, " ")
    .replace(/^(?:watch|stream|download)\b[^.]{0,120}\bonline\b[^.]*\.\s*/i, "")
    .replace(/\s+(?:Play|Share|Playlist|VIP|Comment|Comments)\s*$/i, "")
    .trim();
  if (synopsis && /^(?:watch|stream|download)\b/i.test(synopsis) && synopsis.length < 160) synopsis = "";

  // ---- alternative titles -------------------------------------------------
  let altTitle = "";
  if (html) {
    const alt = src.match(/<(?:div|span|p)[^>]*class=["'][^"']*(?:alternative|alt-title|other-name)[^"']*["'][^>]*>([\s\S]{0,600}?)<\/(?:div|span|p)>/i);
    if (alt) altTitle = stripTags(alt[1]);
  }
  if (!altTitle) {
    altTitle = between(plain, /\b(?:alternative\s+titles?|also\s+known\s+as|alt\.?\s*titles?)\s*:?\s*/i, /\n\s*\n|\b(?:status|studio|released|episodes?)\b/i);
  }
  altTitle = String(altTitle || "").replace(/\s+/g, " ").trim().slice(0, 300);

  // ---- genres ------------------------------------------------------------
  const genres = [];
  const pushGenre = (name) => {
    const clean = String(name || "").replace(/\s+/g, " ").trim();
    if (!clean || clean.length > 30) return;
    if (["home", "anime", "donghua", "genres", "genre", "all", "movies", "series"].includes(clean.toLowerCase())) return;
    if (!genres.some((g) => g.toLowerCase() === clean.toLowerCase())) genres.push(clean);
  };
  if (html) {
    for (const m of src.matchAll(/<a\b[^>]*href=["'][^"']*\/(?:genres?|tags?)\/[^"']*["'][^>]*>([\s\S]{0,60}?)<\/a>/gi)) {
      pushGenre(stripTags(m[1]));
    }
  }
  for (const m of src.matchAll(/\[([^\]]{2,30})\]\([^)]*\/(?:genres?|tags?)\/[^)]*\)/gi)) {
    pushGenre(m[1]);
  }

  // ---- year / rating / totals -------------------------------------------
  // Streaming pages print these as a compact run: "7.8 2026 Updated to 43 EP All 60 EPs"
  // Streaming pages glue these together: "7.82026Updated to43EPAll 60 EPs", so
  // the year is either on its own or right after a one-decimal rating.
  const yearMatch =
    plain.match(/(?:^|[^\d])((?:19|20)\d{2})(?=[^\d]|$)/) ||
    plain.replace(/\s+/g, "").match(/\d\.\d((?:19|20)\d{2})/);
  let releaseYear = yearMatch ? Number(yearMatch[1]) : null;
  if (!releaseYear && html) {
    const r = stripTags((src.match(/<b[^>]*>\s*Released\s*:?\s*<\/b>([\s\S]{0,120}?)</i) || [])[1] || "");
    const y = r.match(/\b(19|20)\d{2}\b/);
    if (y) releaseYear = Number(y[0]);
  }

  let rating = "";
  if (html) rating = src.match(/itemprop=["']ratingValue["'][^>]*content=["']([\d.]+)["']/i)?.[1] || "";
  if (!rating) {
    // "7.82026Updated to 43" -> 7.8 immediately before the year.
    const m = plain.replace(/\s+/g, "").match(/(\d\.\d)((?:19|20)\d{2})/);
    if (m) rating = m[1];
  }

  // Same numbers, written several ways by different sites (and glued together by
  // text readers): "To EP 43", "to43EP", "Updated to 43 EP", "All 60 EPs".
  const compact = plain.replace(/[|]/g, " ");
  const toEp =
    compact.match(/\bTo\s*EP\.?\s*(\d{1,4})\b/i) ||
    compact.match(/to\s*(\d{1,4})\s*EP\b/i) ||
    compact.match(/\bUpdated\s*to\s*(?:EP\.?\s*)?(\d{1,4})\b/i);
  const allEps =
    compact.match(/(?:All|Total)\s*(\d{1,4})\s*EPs?\b/i) ||
    compact.match(/\bEpisodes?\s*:\s*(\d{1,4})\b/i) ||
    compact.match(/\bof\s*(\d{1,4})\s*EPs?\b/i);
  const current = compact.match(/(\d{1,4}\s*(?:-|–|~)\s*\d{1,4})\s*\/\s*(\d{1,4})\b/);
  const totals = {
    totalEpisodes: allEps ? Number(allEps[1]) : null,
    releasedEpisodes: toEp ? Number(toEp[1]) : current ? Number(current[2]) : null,
    currentRange: current ? current[1].replace(/\s+/g, "") : "",
  };

  // ---- episode links -----------------------------------------------------
  const units = [];
  const seen = new Set();
  const addUnit = (rawNum, url, label) => {
    const text = String(rawNum || label || "");
    const m =
      text.match(/\bEP\.?\s*0*(\d{1,4})\b/i) ||
      text.match(/\bepisodes?\s*(\d{1,4})(?:\s*[-–~]\s*(\d{1,4}))?/i) ||
      text.match(/\b0*(\d{1,4})\b/);
    if (!m) return;
    const start = Number(m[1]);
    const end = m[2] ? Number(m[2]) : start;
    if (!Number.isFinite(start) || start <= 0) return;
    const key = `${start}-${end}`;
    if (seen.has(key)) return;
    seen.add(key);
    units.push({
      kind: end > start ? "block" : "single",
      start,
      end,
      isBlock: end > start,
      label: end > start ? `Episode ${start}-${end}` : `Episode ${start}`,
      url: url || pageUrl,
      title: String(label || "").trim(),
    });
  };

  // HTML anchors and markdown links are read the same way: label + URL.
  const links = [];
  if (html) {
    for (const m of src.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,220}?)<\/a>/gi)) {
      links.push({ url: decodeEntities(m[1]), label: stripTags(m[2]) });
    }
  }
  // Reader output: "[EP01: The Heavenly Fate Villain](https://…/play/…)"
  for (const m of src.matchAll(/\[([^\]\n]{1,160})\]\((https?:\/\/[^\s)]+)\)/g)) {
    links.push({ url: m[2], label: m[1] });
  }

  for (const link of links) {
    const label = String(link.label || "");
    const href = String(link.url || "");
    const isPlayPage = /\/(?:play|watch|episode|ep|video)\//i.test(href);
    const hasEpInLabel = /\bEP\.?\s*0*\d{1,4}\b/i.test(label);
    const epInPlayUrl = href.match(/[-_](?:EP|ep)(\d{1,4})(?=$|[^0-9])/);
    if (epInPlayUrl && !hasEpInLabel) {
      addUnit(`EP${epInPlayUrl[1]}`, href, label);
      continue;
    }
    if (isPlayPage || hasEpInLabel) addUnit(label || href, href, label);
  }
  units.sort((a, b) => a.start - b.start || a.end - b.end);

  const source = (() => {
    try {
      return new URL(pageUrl).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  })();

  return {
    source,
    provider: detectSourceKind(pageUrl).label || source,
    title: title || "",
    altTitle,
    cover,
    banner,
    synopsis,
    genres: genres.slice(0, 12),
    releaseYear,
    rating: rating ? String(rating).slice(0, 8) : "",
    status: /completed|finished|ended/i.test(plain)
      ? "Completed"
      : /upcoming|coming soon/i.test(plain)
      ? "Upcoming"
      : /ongoing|airing|updated/i.test(plain)
      ? "Ongoing"
      : "",
    totals,
    units,
    via: html ? "html" : "text",
  };
}
