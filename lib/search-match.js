/**
 * Smart search & live-autocomplete matcher for Donghua Series and Movies.
 *
 * Handles:
 * - Case-insensitive substring matching on title, altTitle, slug, and genres
 * - Multi-word token matching (e.g. "battle two emperor" matches
 *   "BTTH: Battle of Two Emperors")
 * - Automatic word-initials matching ("btth" <-> "Battle Through the Heavens")
 * - Common Donghua abbreviation aliases so typing either the short form or the
 *   full English/Chinese title finds every related series and movie
 */

const ALIAS_GROUPS = [
  ["btth", "battle through the heavens", "doupo cangqiong", "fights break sphere"],
  ["rmji", "record of a mortal's journey to immortality", "fanren xiu xian zhuan"],
  ["pw", "perfect world", "wanmei shijie"],
  ["ri", "renegade immortal", "xian ni"],
  ["sl", "soul land", "douluo dalu"],
  ["sth", "shrouding the heavens", "zhe tian"],
  ["ss", "swallowed star", "tunshi xingkong"],
  ["tgr", "the great ruler", "da zhu zai"],
  ["mu", "martial universe", "wu dong qian kun"],
  ["todg", "tales of demons and gods", "yao shen ji"],
  ["tos", "throne of seal", "shen yin wangzuo"],
  ["ks", "the king's avatar", "quan zhi gao shou"],
];

const STOP_WORDS = new Set(["a", "an", "the", "of", "to", "in", "on", "and", "season", "movie"]);

function normalizeText(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function computeInitials(normTitle) {
  const words = normTitle.split(" ").filter(Boolean);
  if (words.length < 2) return [];
  const allInitials = words.map((w) => w[0]).join("");
  const coreWords = words.filter((w) => !STOP_WORDS.has(w));
  const coreInitials = coreWords.length >= 2 ? coreWords.map((w) => w[0]).join("") : "";
  return [allInitials, coreInitials].filter((x) => x.length >= 2);
}

function expandAliases(normText) {
  const extras = [];
  for (const group of ALIAS_GROUPS) {
    const hit = group.some((phrase) => {
      const re = new RegExp(`(^|\\s)${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`);
      return re.test(normText);
    });
    if (hit) extras.push(...group);
  }
  return extras;
}

/**
 * Scores a single catalog item against a normalized query (> 0 means match).
 */
export function scoreCatalogItem(item, rawQuery) {
  const normQ = normalizeText(rawQuery);
  if (!normQ) return 1;

  const normTitle = normalizeText(item.title);
  const normAlt = normalizeText(item.altTitle);
  const normSlug = normalizeText(String(item.slug || "").replace(/-/g, " "));
  const normGenres = (item.genres || []).map(normalizeText).join(" ");

  const initials = computeInitials(normTitle);
  const itemAliases = [
    ...expandAliases(normTitle),
    ...expandAliases(normAlt),
  ];

  const searchable = [
    normTitle,
    normAlt,
    normSlug,
    normGenres,
    ...initials,
    ...itemAliases,
  ]
    .filter(Boolean)
    .join(" ");

  // Also expand query aliases (e.g. user types "battle through the heavens" and
  // movie is titled "BTTH: Battle of Two Emperors", or vice versa)
  const queryVariants = [normQ, ...expandAliases(normQ)];

  let best = 0;

  for (const qv of queryVariants) {
    if (!qv) continue;
    const isDirect = qv === normQ;
    const bonus = isDirect ? 25 : 0;
    if (normTitle === qv) best = Math.max(best, 120 + bonus);
    else if (normTitle.startsWith(qv)) best = Math.max(best, 100 + bonus);
    else if (normTitle.includes(qv)) best = Math.max(best, 85 + bonus);
    else if (normAlt && normAlt.includes(qv)) best = Math.max(best, 75 + bonus);
    else if (initials.some((ini) => ini === qv || ini.startsWith(qv))) best = Math.max(best, 80 + bonus);
    else if (searchable.includes(qv)) best = Math.max(best, 65 + bonus);
  }

  // Multi-word token matching (supports partial last word while user is still typing,
  // e.g. "btth battle of two empero")
  const tokens = normQ.split(" ").filter(Boolean);
  if (tokens.length > 0) {
    const allTokensMatch = tokens.every((tok) => {
      if (searchable.includes(tok)) return true;
      const expanded = expandAliases(tok);
      return expanded.some((alias) => searchable.includes(alias));
    });
    if (allTokensMatch) {
      const titleTokenHits = tokens.filter((t) => normTitle.includes(t)).length;
      best = Math.max(best, 50 + titleTokenHits * 8);
    } else if (tokens.length >= 2) {
      // If user typed e.g. "battle through the heavens" and item is "BTTH Battle of Two Emperors",
      // check if expanded query shares significant tokens or franchise alias
      const qAliases = expandAliases(normQ);
      if (qAliases.length > 0 && qAliases.some((a) => normTitle.includes(a) || initials.includes(a))) {
        best = Math.max(best, 60);
      }
    }
  }

  return best;
}

/**
 * Filters and ranks catalog items for a search query.
 */
export function matchCatalogItems(items, rawQuery) {
  const list = Array.isArray(items) ? items : [];
  const q = String(rawQuery || "").trim();
  if (!q) return list;

  return list
    .map((item) => ({ item, score: scoreCatalogItem(item, q) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}
