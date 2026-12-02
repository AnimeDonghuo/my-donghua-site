/**
 * EPISODE "UNITS" — what a source site really publishes.
 *
 * Not every site publishes one page per episode. Some publish BLOCKS:
 *
 *   https://anime4i.com/i-am-the-fated-villain-episode-1-10-english-subtitles
 *   https://anime4i.com/i-am-the-fated-villain-episode-21-30-english-subtitles
 *
 * …and then continue with single episodes (31, 32, 33 … 43). On that site
 * "Episode 1-10" is ONE watch page holding ten episodes' players. Turning it
 * into ten episodes (1, 2, 3 … 10) would invent nine pages that do not exist and
 * point them all at the same block URL.
 *
 * So the mass batch works with UNITS, not with a `for (n = from; n <= to)` loop:
 *   • kind "block"  -> start/end are the block edges (1-10); ONE post is created
 *   • kind "single" -> start === end (43); one post, as before
 *
 * Everything here is pure (no network), so it is easy to test.
 */

/** "Episode 1-10", "Ep. 1 – 10", "E1~10", "episode-1-10" -> 1, 10 */
const RANGE_RE =
  /\b(?:episodes?|eps?|e)[\s._-]*(\d{1,4})\s*(?:-|–|—|~|to)\s*(?:episodes?|eps?|e)?[\s._-]*(\d{1,4})\b/i;

/** "Episode 43", "Ep.43", "episode-43" -> 43 */
const SINGLE_RE = /\b(?:episodes?|eps?|e)[\s._-]*(\d{1,4})\b/i;

/** A bare "43" chip / data attribute value. */
const BARE_NUMBER_RE = /^(\d{1,4})$/;

/** "1-10" written on its own (episode-list chip text, "All Episodes 1-10"). */
const BARE_RANGE_RE = /^(\d{1,4})\s*(?:-|–|—|~)\s*(\d{1,4})$/;

/**
 * Words that mean "this slug is not part of the series name".
 * Used when a page title is missing and the series name has to come from the URL.
 */
const NOISE_WORDS = new Set([
  "episode",
  "episodes",
  "ep",
  "eps",
  "english",
  "sub",
  "subs",
  "subtitle",
  "subtitles",
  "indonesia",
  "indonesian",
  "indo",
  "hardsub",
  "softsub",
  "watch",
  "online",
  "full",
  "movie",
]);

/** "i-am-the-fated-villain-episode-1-10-english-subtitles" -> "i-am-the-fated-villain" */
export function seriesBaseSlug(rawSlugOrUrl = "") {
  let slug = String(rawSlugOrUrl || "").trim();
  if (!slug) return "";
  if (/^https?:\/\//i.test(slug)) {
    try {
      const parts = new URL(slug).pathname.split("/").filter(Boolean);
      slug = parts.length ? parts[parts.length - 1] : "";
    } catch {
      return "";
    }
  }
  slug = slug.toLowerCase();
  // Cut everything from the first "-episode-…" / "-ep-…" marker onwards.
  const cut = slug.search(/-(?:episodes?|eps?)(?:-|$)/);
  if (cut > 0) return slug.slice(0, cut);
  return slug;
}

/** "i-am-the-fated-villain" -> "I Am the Fated Villain" */
export function titleFromSlug(rawSlug = "") {
  const slug = seriesBaseSlug(rawSlug);
  if (!slug) return "";
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => (w.length > 2 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ")
    .trim();
}

/**
 * Removes the episode part and site branding from a page title, so
 * "I Am the Fated Villain Episode 43 English Subtitles | Anime4i" becomes
 * "I Am the Fated Villain".
 */
export function deriveSeriesName(rawTitle = "", urlOrSlug = "") {
  let t = String(rawTitle || "")
    // "Title | Site Name" / "Title - Site" -> keep the first part
    .split(/\s*[|•]\s*/)[0]
    .replace(/\s*[|•]\s*$/, "")
    .trim();

  t = t
    // Site suffix: "- Anime4i", "- AnimeXin", …
    .replace(/\s*[-–—]\s*(?:anime|donghua|watch|a4i)[\w.-]*\s*$/i, "")
    // "Episode 43", "Episode 1-10", "Ep 7" and whatever follows it
    .replace(
      /\b(?:episodes?|eps?)\b\.?[\s._-]*\d{1,4}(?:\s*(?:-|–|—|~|to)\s*\d{1,4})?.*$/i,
      ""
    )
    // Language / quality noise that often trails the title
    .replace(
      /\b(?:english\s+sub(?:titles?)?|sub(?:titles?)?\s+indonesia|sub\s*indo|hardsub|softsub|multi\s*sub)\b.*$/i,
      ""
    )
    .replace(/[\s\-–—:,]+$/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (t) return t;
  return titleFromSlug(urlOrSlug);
}

/**
 * Reads the unit a page/row represents.
 *
 * Accepts `{ title, slug, url }` (all optional). Returns `null` when no episode
 * marker is present at all.
 *
 *   detectPageUnit({ title: "… Episode 1-10 English Subtitles" })
 *     -> { kind:"block", start:1, end:10, label:"Episode 1-10", isBlock:true }
 *   detectPageUnit({ title: "… Episode 43 English Subtitles" })
 *     -> { kind:"single", start:43, end:43, label:"Episode 43", isBlock:false }
 */
export function detectPageUnit(input = {}) {
  const candidates = [];
  if (input.title) candidates.push({ text: String(input.title), weight: 3 });
  if (input.label) candidates.push({ text: String(input.label), weight: 3 });
  if (input.slug) candidates.push({ text: String(input.slug), weight: 2 });
  if (input.url) candidates.push({ text: String(input.url), weight: 1 });

  for (const candidate of candidates) {
    const text = candidate.text.replace(/&amp;/g, "&");

    // 1. A written range such as "Episode 1-10".
    const range = text.match(RANGE_RE);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0 && b >= a) {
        return {
          kind: "block",
          start: a,
          end: b,
          label: a === b ? `Episode ${a}` : `Episode ${a}-${b}`,
          isBlock: a !== b,
        };
      }
    }

    // 2. A single episode.
    const single = text.match(SINGLE_RE);
    if (single) {
      const n = Number(single[1]);
      if (Number.isFinite(n) && n > 0) {
        return { kind: "single", start: n, end: n, label: `Episode ${n}`, isBlock: false };
      }
    }

    // 3. A bare "1-10" (episode-list chip) — only trusted for short labels so a
    //    year like "2026" is never mistaken for an episode.
    const bareRange = text.trim().match(BARE_RANGE_RE);
    if (bareRange) {
      const a = Number(bareRange[1]);
      const b = Number(bareRange[2]);
      if (a > 0 && b >= a && b - a <= 200) {
        return {
          kind: a === b ? "single" : "block",
          start: a,
          end: b,
          label: a === b ? `Episode ${a}` : `Episode ${a}-${b}`,
          isBlock: a !== b,
        };
      }
    }

    // 4. A bare "43".
    const bare = text.trim().match(BARE_NUMBER_RE);
    if (bare) {
      const n = Number(bare[1]);
      if (n > 0) return { kind: "single", start: n, end: n, label: `Episode ${n}`, isBlock: false };
    }
  }

  return null;
}

/** The name a post of this unit gets, e.g. "Episode 1-10" or "Episode 43". */
export function unitLabel(unit = {}) {
  if (!unit) return "";
  if (unit.label) return String(unit.label);
  const start = Number(unit.start ?? unit.number);
  const end = Number(unit.end ?? start);
  if (!Number.isFinite(start) || start <= 0) return "";
  if (Number.isFinite(end) && end > start) return `Episode ${start}-${end}`;
  return `Episode ${start}`;
}

/** "Episode 1-10" -> "1-10" (the honest label for a Telegram range post). */
export function unitRangeText(unit = {}) {
  const start = Number(unit?.start ?? unit?.number);
  const end = Number(unit?.end ?? start);
  if (!Number.isFinite(start) || start <= 0) return "";
  if (Number.isFinite(end) && end > start) return `${start}-${end}`;
  return `${start}`;
}

/**
 * Episode totals printed on the page ("Episodes: 60", "To EP 43", "1-10 / 43").
 * These are FACTS from the site — never inferred from the numbers we happen to
 * have scraped.
 */
export function parseSeriesTotals(html = "") {
  const src = String(html || "");
  const out = { totalEpisodes: null, releasedEpisodes: null, currentRange: "" };

  const total =
    src.match(/\bEpisodes?\s*:\s*<\/?[^>]*>?\s*(\d{1,4})\b/i) ||
    src.match(/\bEpisodes?\s*:\s*(\d{1,4})\b/i) ||
    src.match(/\b(\d{1,4})\s*EPs?\b/i);
  if (total) {
    const n = Number(total[1]);
    if (n > 0 && n < 5000) out.totalEpisodes = n;
  }

  const released =
    src.match(/\bTo\s*EP\s*(\d{1,4})\b/i) ||
    src.match(/\bUpdated?\s*to\s*(\d{1,4})\b/i) ||
    src.match(/(\d{1,4})\s*(?:-|–|~)\s*\d{1,4}\s*\/\s*(\d{1,4})\b/);
  if (released) {
    const n = Number(released[2] || released[1]);
    if (n > 0 && n < 5000) out.releasedEpisodes = n;
  }

  const current = src.match(/\b(\d{1,4}\s*(?:-|–|~)\s*\d{1,4})\s*\/\s*\d{1,4}\b/);
  if (current) out.currentRange = current[1].replace(/\s+/g, "");

  if (out.totalEpisodes === null && out.releasedEpisodes === null && !out.currentRange) return null;
  return out;
}

/**
 * Decides which site post number a unit gets, so a block never collides with an
 * episode number that already exists in the series.
 *
 *  • Re-imports land on the number they already use (matched by label), so
 *    running the same batch twice never creates a duplicate.
 *  • A block ("Episode 1-10") takes the first free number, because 1-10 are
 *    already taken by the ten real episodes that exist on other sites.
 *  • A single episode keeps its own number.
 *
 * `existing` = [{ number, title }] already stored for the series.
 */
export function planUnitNumbers(units = [], existing = []) {
  const used = new Set(
    (existing || []).map((ep) => Number(ep?.number)).filter((n) => Number.isFinite(n) && n > 0)
  );
  const byLabel = new Map();
  for (const ep of existing || []) {
    const label = unitLabel(detectPageUnit({ title: ep?.title }) || {});
    const key = label || String(ep?.title || "").trim().toLowerCase();
    if (key && !byLabel.has(key)) byLabel.set(key, Number(ep?.number));
  }

  const firstFree = () => {
    let n = 1;
    while (used.has(n)) n += 1;
    return n;
  };

  return (units || []).map((unit) => {
    const label = unitLabel(unit);
    const known = byLabel.get(label);
    if (Number.isFinite(known) && known > 0) {
      return { ...unit, label, number: known, reusedNumber: true };
    }
    let number;
    if (unit.isBlock) {
      // A group sits at its own first episode when that slot is free ("Episode
      // 1-10" -> #1, "Episode 11-20" -> #11), which reads naturally in the grid.
      // Only when a real single episode already owns that number does it move to
      // the next free slot, so a group can never hide a real episode.
      const start = Number(unit.start) || 0;
      number = start > 0 && !used.has(start) ? start : firstFree();
    } else {
      number = Number(unit.start) || 0;
      if (!number || used.has(number)) number = firstFree();
    }
    used.add(number);
    return { ...unit, label, number, reusedNumber: false };
  });
}
