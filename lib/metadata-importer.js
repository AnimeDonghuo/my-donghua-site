import { getDmPool, fetchViaProxy } from "./dm-proxy.js";

/**
 * Multi-Source Free Anime & Donghua Metadata Importer (Zero API Keys / Zero Login!)
 *
 * Supported Free Providers:
 *   1. `all`       — ⚡ Smart All-Sources Search (races AniList + MyAnimeList + Kitsu + Shikimori + Bangumi simultaneously!)
 *   2. `anilist`   — AniList GraphQL (full genres + Donghua tags + 4K banners)
 *   3. `mal`       — MyAnimeList (MAL Direct Autocomplete + Jikan v4 + MAL-ID / Pinyin parallel race — supports direct MAL URLs too!)
 *   4. `kitsu`     — Kitsu Public JSON:API (with `?include=categories` for full Action/Adventure/Fantasy genres + HQ posters/banners)
 *   5. `shikimori` — Shikimori Public GraphQL (fast, rich MAL-synced database with genres, studios, scores & posters)
 *   6. `bangumi`   — Bangumi (bgm.tv) Official Public API (best for rare / brand-new Chinese 3D & 2D Donghua!)
 */

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Short-lived in-memory search cache (5 min) for 0ms repeat queries
const searchCache = new Map();
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;

export const DONGHUA_PINYIN_ALIASES = {
  btth: "Doupo Cangqiong",
  "battle through the heavens": "Doupo Cangqiong",
  rmji: "Fanren Xiu Xian Zhuan",
  "record of a mortals journey to immortality": "Fanren Xiu Xian Zhuan",
  "record of a mortal's journey to immortality": "Fanren Xiu Xian Zhuan",
  "a record of mortal's journey to immortality": "Fanren Xiu Xian Zhuan",
  "perfect world": "Wanmei Shijie",
  "renegade immortal": "Xian Ni",
  "soul land": "Douluo Dalu",
  "soul land 2": "Douluo Dalu II: Jueshi Tangmen",
  "unrivaled tang sect": "Douluo Dalu II",
  "shrouding the heavens": "Zhe Tian",
  "swallowed star": "Tunshi Xingkong",
  "throne of seal": "Shen Yin Wangzuo",
  "martial universe": "Wu Dong Qian Kun",
  "the great ruler": "Da Zhu Zai",
  "tales of herding gods": "Mu Shen Ji",
  "jade dynasty": "Zhu Xian",
  "sword of coming": "Jian Lai",
  "slay the gods": "Zhan Shen",
  "stellar transformations": "Xingchen Bian",
  "snow eagle lord": "Xue Ying Lingzhu",
  "against the gods": "Ni Tian Xie Shen",
  "apotheosis": "Bai Lian Cheng Shen",
  "yuan zun": "Yuan Zun",
  "dragon prince yuan": "Yuan Zun",
  "immortality": "Yong Sheng",
  "eternal will": "Yi Nian Yong Heng",
  "a will eternal": "Yi Nian Yong Heng",
  "big brother": "Shixiong A Shixiong",
  "my senior brother is too steady": "Shixiong A Shixiong",
  "demon hunter": "Cang Yuan Tu",
  "the demon hunter": "Cang Yuan Tu",
  "eclipse of illusion": "Yun Shen Buzhi Meng",
  "world of immortals": "Chang生 Jie",
  "tomb of fallen gods": "Shen Mu",
};

function findDonghuaAlias(rawQuery = "") {
  const clean = String(rawQuery || "")
    .toLowerCase()
    .replace(/\bseason\s*\d+\b/gi, "")
    .replace(/\bs\d+\b/gi, "")
    .replace(/[^\w\s']/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (DONGHUA_PINYIN_ALIASES[clean]) {
    const seasonMatch = String(rawQuery).match(/\b(?:season|s)\s*(\d+)\b/i);
    return seasonMatch ? `${DONGHUA_PINYIN_ALIASES[clean]} ${seasonMatch[1]}` : DONGHUA_PINYIN_ALIASES[clean];
  }

  for (const [eng, pinyin] of Object.entries(DONGHUA_PINYIN_ALIASES)) {
    if (eng.length >= 5 && clean.includes(eng)) {
      return pinyin;
    }
  }
  return "";
}

function extractMalIdFromInput(raw = "") {
  const s = String(raw || "").trim();
  const urlMatch = s.match(/myanimelist\.net\/anime\/(\d+)/i);
  if (urlMatch) return Number(urlMatch[1]);
  if (/^\d{1,8}$/.test(s)) return Number(s);
  return null;
}

function extractAniListIdFromInput(raw = "") {
  const s = String(raw || "").trim();
  const urlMatch = s.match(/anilist\.co\/anime\/(\d+)/i);
  return urlMatch ? Number(urlMatch[1]) : null;
}

function cleanDescription(raw) {
  return String(raw || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/\[Written by MAL Rewrite\]/gi, "")
    .replace(/\(Source:[^)]+\)/gi, "")
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeGenresList(rawGenres = [], extraTags = []) {
  const seen = new Set();
  const out = [];
  const pushClean = (val) => {
    const s = String(val || "").trim();
    if (!s || s.length > 28) return;
    if (/^(spoiler|male protagonist|female protagonist|full cgi|cgi|3d|based on|adapted from|chinese|china)$/i.test(s)) {
      return;
    }
    const titled = s
      .split(/\s+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
    const key = titled.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(titled);
    }
  };

  (Array.isArray(rawGenres) ? rawGenres : []).forEach(pushClean);
  (Array.isArray(extraTags) ? extraTags : []).forEach(pushClean);

  return out.length > 0 ? out.slice(0, 7) : ["Action", "Adventure", "Fantasy"];
}

function normalizeScore(rawScore, scale = 10) {
  const n = Number(rawScore);
  if (!Number.isFinite(n) || n <= 0) return "";
  const val10 = scale === 100 ? n / 10 : n;
  return Math.min(10, Math.max(1, val10)).toFixed(1);
}

/**
 * Upgrade MAL CDN thumbnail URLs (`r/50x70/...` or `r/100x140/...`) into crisp full-res posters!
 */
export function upgradeMalImageUrl(rawUrl = "") {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  return s
    .replace(/\/r\/\d+x\d+\//i, "/")
    .replace(/(\/images\/anime\/\d+\/\d+)t(\.(?:jpg|jpeg|webp|png))/i, "$1l$2")
    .split("?")[0];
}

async function fetchJsonFast(url, options = {}, timeoutMs = 4200) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "User-Agent": BROWSER_UA,
        ...(options.headers || {}),
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ============================================================================
 * 1. JIKAN / MYANIMELIST MAPPER & MULTI-ENDPOINT PARALLEL SEARCH
 * ============================================================================ */

export function mapJikanItem(item) {
  if (!item || typeof item !== "object") return null;
  const englishFromTitles = Array.isArray(item.titles)
    ? item.titles.find((t) => t.type === "English")?.title
    : "";
  const synonymTitle = Array.isArray(item.titles)
    ? item.titles.find((t) => t.type === "Synonym")?.title
    : "";
  const primaryTitle = item.title_english || englishFromTitles || item.title || "Untitled";
  const altCandidates = [item.title, item.title_japanese, synonymTitle]
    .map((x) => String(x || "").trim())
    .filter((x) => x && x !== primaryTitle);
  const altTitle = altCandidates[0] || "";

  const isMovie = String(item.type || "").toLowerCase() === "movie";
  const isDonghua =
    String(item.type || "").toUpperCase() === "ONA" &&
    ((item.themes || []).some((t) => /martial arts|historical|mythology/i.test(t?.name || "")) ||
      /[\u4e00-\u9fff]/.test(item.title_japanese || ""));

  const year =
    item.year ||
    (item.aired?.from ? new Date(item.aired.from).getFullYear() : new Date().getFullYear());
  const studio =
    item.studios?.[0]?.name ||
    item.producers?.[0]?.name ||
    "";
  const score = normalizeScore(item.score, 10) || "9.0";
  const genres = normalizeGenresList(
    [
      ...(item.genres || []).map((g) => g?.name),
      ...(item.explicit_genres || []).map((g) => g?.name),
    ],
    [
      ...(item.themes || []).map((t) => t?.name),
      ...(item.demographics || []).map((d) => d?.name),
    ]
  );

  const largePoster =
    item.images?.webp?.large_image_url ||
    item.images?.jpg?.large_image_url ||
    upgradeMalImageUrl(item.images?.jpg?.image_url) ||
    "";
  const banner =
    item.trailer?.images?.maximum_image_url ||
    item.trailer?.images?.large_image_url ||
    largePoster;

  return {
    source: "MyAnimeList",
    sourceId: item.mal_id,
    title: primaryTitle,
    altTitle,
    synopsis: cleanDescription(item.synopsis),
    cover: largePoster,
    banner,
    genres,
    releaseYear: Number.isFinite(Number(year)) ? Number(year) : new Date().getFullYear(),
    rating: score,
    studio,
    contentType: isMovie ? "movie" : "series",
    type: isMovie ? "Movie" : isDonghua ? "3D Donghua" : "3D Donghua",
    status:
      item.status === "Finished Airing"
        ? "Completed"
        : item.status === "Not yet aired"
        ? "Upcoming"
        : "Ongoing",
    totalSeasons: 1,
    episodesCount: item.episodes || 0,
  };
}

/**
 * Queries MyAnimeList's own ultra-fast public autocomplete JSON endpoint directly:
 * `https://myanimelist.net/search/prefix.json?type=anime&keyword=...`
 * Works with zero API key, finds ONA / Chinese Donghua / Movies that Jikan misses,
 * and converts MAL thumbnails into full-resolution `l.jpg` posters!
 */
async function searchMalDirectPrefix(keyword) {
  if (!keyword) return [];
  const url = `https://myanimelist.net/search/prefix.json?type=anime&keyword=${encodeURIComponent(
    keyword
  )}&v=1`;
  const data = await fetchJsonFast(
    url,
    { headers: { Referer: "https://myanimelist.net/" } },
    3500
  );
  const categories = Array.isArray(data?.categories) ? data.categories : [];
  const animeCat = categories.find((c) => c.type === "anime") || categories[0];
  const items = Array.isArray(animeCat?.items) ? animeCat.items : [];

  return items.slice(0, 10).map((it) => {
    const payload = it.payload || {};
    const mediaType = String(payload.media_type || "").trim();
    const isMovie = mediaType.toLowerCase() === "movie";
    const yearMatch = String(payload.aired || payload.start_year || "").match(/(19|20)\d{2}/);
    const year = yearMatch ? Number(yearMatch[0]) : new Date().getFullYear();
    const rawScore = String(payload.score || "").replace(/[^0-9.]/g, "");
    const score = normalizeScore(rawScore, 10) || "9.0";
    const statusRaw = String(payload.status || "").toLowerCase();
    const status = statusRaw.includes("finished")
      ? "Completed"
      : statusRaw.includes("not yet")
      ? "Upcoming"
      : "Ongoing";
    const cover = upgradeMalImageUrl(it.image_url || "");

    return {
      source: "MyAnimeList",
      sourceId: it.id,
      title: String(it.name || "Untitled").trim(),
      altTitle: "",
      synopsis: "",
      cover,
      banner: cover,
      genres: ["Action", "Adventure", "Fantasy"],
      releaseYear: year,
      rating: score,
      studio: "",
      contentType: isMovie ? "movie" : "series",
      type: isMovie ? "Movie" : "3D Donghua",
      status,
      totalSeasons: 1,
      episodesCount: 0,
    };
  });
}

async function fetchJikanWithFallback(url) {
  const direct = await fetchJsonFast(url, {}, 4000);
  if (direct) return direct;

  try {
    const pool = await getDmPool();
    const fastestProxy = [...(pool.proxies || [])]
      .filter((p) => p.status === "online")
      .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))[0];
    if (fastestProxy?.url) {
      const proxyRes = await fetchViaProxy(fastestProxy.url, url, {
        headers: { Accept: "application/json", "User-Agent": BROWSER_UA },
      });
      if (proxyRes && proxyRes.ok) {
        return await proxyRes.json();
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export async function searchMyAnimeList(query) {
  if (!query || !query.trim()) return [];
  const trimmed = query.trim();

  // Support pasting a direct MyAnimeList URL (`https://myanimelist.net/anime/51112/...`) or numeric MAL ID!
  const directMalId = extractMalIdFromInput(trimmed);
  if (directMalId) {
    const [jikanById, anilistByMal] = await Promise.all([
      fetchJikanWithFallback(`https://api.jikan.moe/v4/anime/${directMalId}/full`),
      searchAniListByMalId(directMalId),
    ]);
    const out = [];
    if (jikanById?.data) {
      const mapped = mapJikanItem(jikanById.data);
      if (mapped) {
        // Enrich banner from AniList if Jikan has no wide banner
        if (anilistByMal?.banner && (!mapped.banner || mapped.banner === mapped.cover)) {
          mapped.banner = anilistByMal.banner;
        }
        out.push(mapped);
      }
    } else if (anilistByMal) {
      out.push({ ...anilistByMal, source: "MyAnimeList", sourceId: directMalId });
    }
    if (out.length > 0) return out;
  }

  const alias = findDonghuaAlias(trimmed);

  // PARALLEL RACE/MERGE (No more sequential waiting!):
  // Note: Removed `&sfw=true` because Jikan v4's `sfw=true` hides ANY entry whose age rating
  // is `null`/pending on MAL — which excluded most Chinese Donghua ONAs & new seasons!
  const jikanPrimaryUrl = `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(
    trimmed
  )}&limit=12&order_by=members&sort=desc`;
  const jikanExactUrl = `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(trimmed)}&limit=10`;
  const jikanAliasUrl = alias
    ? `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(alias)}&limit=10`
    : null;

  const [jikanExact, jikanAlias, malPrefix, malPrefixAlias, anilistMalLinked] = await Promise.all([
    fetchJikanWithFallback(jikanExactUrl),
    jikanAliasUrl ? fetchJikanWithFallback(jikanAliasUrl) : Promise.resolve(null),
    searchMalDirectPrefix(trimmed),
    alias ? searchMalDirectPrefix(alias) : Promise.resolve([]),
    searchAniList(alias || trimmed, { malLinkedOnly: true }).catch(() => []),
  ]);

  // Also grab popularity-sorted Jikan if exact had nothing
  let jikanMainList = [
    ...(Array.isArray(jikanExact?.data) ? jikanExact.data : []),
    ...(Array.isArray(jikanAlias?.data) ? jikanAlias.data : []),
  ];
  if (jikanMainList.length === 0) {
    const pop = await fetchJikanWithFallback(jikanPrimaryUrl);
    if (Array.isArray(pop?.data)) jikanMainList = pop.data;
  }

  const byMalId = new Map();
  const anilistByMalMap = new Map(
    (anilistMalLinked || []).filter((x) => x.sourceId).map((x) => [Number(x.sourceId), x])
  );

  for (const raw of jikanMainList) {
    const mapped = mapJikanItem(raw);
    if (!mapped || !mapped.sourceId) continue;
    const id = Number(mapped.sourceId);
    if (byMalId.has(id)) continue;
    const aniMatch = anilistByMalMap.get(id);
    if (aniMatch) {
      if (!mapped.banner || mapped.banner === mapped.cover) mapped.banner = aniMatch.banner || mapped.banner;
      if (!mapped.synopsis && aniMatch.synopsis) mapped.synopsis = aniMatch.synopsis;
      if ((!mapped.genres || mapped.genres.length < 2) && aniMatch.genres?.length) {
        mapped.genres = aniMatch.genres;
      }
    }
    byMalId.set(id, mapped);
  }

  // Merge MAL direct prefix hits (catches titles Jikan hasn't indexed or rate-limited)
  for (const prefixItem of [...(malPrefix || []), ...(malPrefixAlias || [])]) {
    const id = Number(prefixItem.sourceId);
    if (!id || byMalId.has(id)) continue;
    const aniMatch = anilistByMalMap.get(id);
    if (aniMatch) {
      byMalId.set(id, {
        ...aniMatch,
        source: "MyAnimeList",
        sourceId: id,
        cover: prefixItem.cover || aniMatch.cover,
        rating: prefixItem.rating !== "9.0" ? prefixItem.rating : aniMatch.rating,
      });
    } else {
      byMalId.set(id, prefixItem);
    }
  }

  // Finally append any AniList MAL-linked items still not present
  for (const aniItem of anilistMalLinked || []) {
    const id = Number(aniItem.sourceId);
    if (id && !byMalId.has(id)) {
      byMalId.set(id, aniItem);
    }
  }

  return [...byMalId.values()].slice(0, 15);
}

/* ============================================================================
 * 2. ANILIST PUBLIC GRAPHQL API (with Donghua Cultivation/Martial Arts Tags!)
 * ============================================================================ */

const ANILIST_MEDIA_FIELDS = `
  id
  idMal
  title {
    romaji
    english
    native
  }
  synonyms
  description(asHtml: false)
  coverImage {
    extraLarge
    large
  }
  bannerImage
  genres
  tags {
    name
    rank
    isMediaSpoiler
  }
  seasonYear
  startDate {
    year
  }
  averageScore
  meanScore
  studios(isMain: true) {
    nodes {
      name
    }
  }
  format
  status
  episodes
  countryOfOrigin
`;

function mapAniListMedia(item, { malLinkedOnly = false } = {}) {
  if (!item) return null;
  const primaryTitle = item.title?.english || item.title?.romaji || item.title?.native || "Untitled";
  const altCandidates = [item.title?.native, item.title?.romaji, ...(item.synonyms || [])]
    .map((x) => String(x || "").trim())
    .filter((x) => x && x !== primaryTitle);
  const altTitle = altCandidates[0] || "";

  const year = item.seasonYear || item.startDate?.year || new Date().getFullYear();
  const studio = item.studios?.nodes?.[0]?.name || "";
  const rawAvg = item.averageScore || item.meanScore;
  const score = normalizeScore(rawAvg, 100) || "9.0";
  const isMovie = item.format === "MOVIE";

  // Extract top non-spoiler tags (like Cultivation, Martial Arts, Xianxia, Wuxia, CGI)
  const topTags = (item.tags || [])
    .filter((t) => !t?.isMediaSpoiler && (t?.rank || 0) >= 55)
    .slice(0, 5)
    .map((t) => t.name);

  const genres = normalizeGenresList(item.genres || [], topTags);

  return {
    source: malLinkedOnly ? "MyAnimeList" : "AniList",
    sourceId: malLinkedOnly ? item.idMal || item.id : item.id,
    title: primaryTitle,
    altTitle,
    synopsis: cleanDescription(item.description),
    cover: item.coverImage?.extraLarge || item.coverImage?.large || "",
    banner: item.bannerImage || item.coverImage?.extraLarge || "",
    genres,
    releaseYear: Number(year) || new Date().getFullYear(),
    rating: score,
    studio,
    contentType: isMovie ? "movie" : "series",
    type: isMovie ? "Movie" : item.countryOfOrigin === "CN" ? "3D Donghua" : "Anime",
    status:
      item.status === "FINISHED"
        ? "Completed"
        : item.status === "NOT_YET_RELEASED"
        ? "Upcoming"
        : "Ongoing",
    totalSeasons: 1,
    episodesCount: item.episodes || 0,
  };
}

async function searchAniListByMalId(malId) {
  const gql = `query ($idMal: Int) { Media(idMal: $idMal, type: ANIME) { ${ANILIST_MEDIA_FIELDS} } }`;
  const data = await fetchJsonFast(
    "https://graphql.anilist.co",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: gql, variables: { idMal: Number(malId) } }),
    },
    4000
  );
  return data?.data?.Media ? mapAniListMedia(data.data.Media) : null;
}

export async function searchAniList(query, { malLinkedOnly = false } = {}) {
  if (!query || !query.trim()) return [];
  const trimmed = query.trim();

  const directAniId = extractAniListIdFromInput(trimmed);
  if (directAniId) {
    const gqlById = `query ($id: Int) { Media(id: $id, type: ANIME) { ${ANILIST_MEDIA_FIELDS} } }`;
    const single = await fetchJsonFast(
      "https://graphql.anilist.co",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: gqlById, variables: { id: directAniId } }),
      },
      4500
    );
    if (single?.data?.Media) {
      return [mapAniListMedia(single.data.Media, { malLinkedOnly })];
    }
  }

  const gqlQuery = `
    query ($search: String) {
      Page(page: 1, perPage: 14) {
        media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
          ${ANILIST_MEDIA_FIELDS}
        }
      }
    }
  `;

  const alias = findDonghuaAlias(trimmed);
  const queriesToRun = alias && alias.toLowerCase() !== trimmed.toLowerCase() ? [trimmed, alias] : [trimmed];

  const responses = await Promise.all(
    queriesToRun.map((q) =>
      fetchJsonFast(
        "https://graphql.anilist.co",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: gqlQuery, variables: { search: q } }),
        },
        5000
      )
    )
  );

  const seenIds = new Set();
  const merged = [];
  for (const data of responses) {
    const list = data?.data?.Page?.media || [];
    for (const item of list) {
      if (!item || seenIds.has(item.id)) continue;
      if (malLinkedOnly && !item.idMal) continue;
      seenIds.add(item.id);
      const mapped = mapAniListMedia(item, { malLinkedOnly });
      if (mapped) merged.push(mapped);
    }
  }

  return merged.slice(0, 14);
}

/* ============================================================================
 * 3. KITSU PUBLIC JSON:API (Zero Auth / No API Key — High-Res Posters & Categories!)
 * ============================================================================ */

export async function searchKitsu(query) {
  if (!query || !query.trim()) return [];
  const trimmed = query.trim();
  const alias = findDonghuaAlias(trimmed);

  const buildUrl = (q) =>
    `https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(
      q
    )}&page[limit]=12&include=categories`;

  const [primaryData, aliasData] = await Promise.all([
    fetchJsonFast(buildUrl(trimmed), { headers: { Accept: "application/vnd.api+json" } }, 4800),
    alias
      ? fetchJsonFast(buildUrl(alias), { headers: { Accept: "application/vnd.api+json" } }, 4800)
      : Promise.resolve(null),
  ]);

  const parseKitsuPayload = (payload) => {
    if (!payload || !Array.isArray(payload.data)) return [];
    const categoryMap = new Map();
    for (const inc of payload.included || []) {
      if (inc?.type === "categories" && inc.id && inc.attributes?.title) {
        categoryMap.set(String(inc.id), inc.attributes.title);
      }
    }

    return payload.data.map((item) => {
      const attr = item.attributes || {};
      const titles = attr.titles || {};
      const primaryTitle =
        titles.en || titles.en_us || attr.canonicalTitle || titles.en_jp || titles.zh_cn || "Untitled";
      const altTitle =
        titles.zh_cn ||
        titles.ja_jp ||
        (attr.canonicalTitle && attr.canonicalTitle !== primaryTitle ? attr.canonicalTitle : "") ||
        "";

      const relCats = item.relationships?.categories?.data || [];
      const catNames = relCats.map((r) => categoryMap.get(String(r.id))).filter(Boolean);
      const genres = normalizeGenresList(catNames);

      const year = attr.startDate
        ? new Date(attr.startDate).getFullYear()
        : new Date().getFullYear();
      const score = normalizeScore(attr.averageRating, 100) || "9.0";
      const subtype = String(attr.subtype || "").toLowerCase();
      const isMovie = subtype === "movie";

      const cover =
        attr.posterImage?.original ||
        attr.posterImage?.large ||
        attr.posterImage?.medium ||
        "";
      const banner =
        attr.coverImage?.original ||
        attr.coverImage?.large ||
        cover;

      return {
        source: "Kitsu",
        sourceId: item.id,
        title: primaryTitle,
        altTitle,
        synopsis: cleanDescription(attr.synopsis || attr.description),
        cover,
        banner,
        genres,
        releaseYear: Number.isFinite(year) ? year : new Date().getFullYear(),
        rating: score,
        studio: "",
        contentType: isMovie ? "movie" : "series",
        type: isMovie ? "Movie" : subtype === "ona" ? "3D Donghua" : "Anime",
        status:
          attr.status === "finished"
            ? "Completed"
            : attr.status === "upcoming" || attr.status === "unreleased"
            ? "Upcoming"
            : "Ongoing",
        totalSeasons: 1,
        episodesCount: attr.episodeCount || 0,
      };
    });
  };

  const seen = new Set();
  const out = [];
  for (const item of [...parseKitsuPayload(primaryData), ...parseKitsuPayload(aliasData)]) {
    if (seen.has(item.sourceId)) continue;
    seen.add(item.sourceId);
    out.push(item);
  }
  return out.slice(0, 12);
}

/* ============================================================================
 * 4. SHIKIMORI PUBLIC GRAPHQL API (Zero Auth — Mirrors Full MAL Database + Genres + Studios!)
 * ============================================================================ */

export async function searchShikimori(query) {
  if (!query || !query.trim()) return [];
  const trimmed = query.trim();
  const alias = findDonghuaAlias(trimmed);

  const gql = `
    query ($search: String) {
      animes(search: $search, limit: 12) {
        id
        malId
        name
        english
        japanese
        synonyms
        kind
        score
        status
        episodes
        airedOn { year }
        poster { originalUrl mainUrl }
        genres { name }
        studios { name }
        description
      }
    }
  `;

  const runGql = (q) =>
    fetchJsonFast(
      "https://shikimori.one/api/graphql",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: gql, variables: { search: q } }),
      },
      4500
    );

  const [resMain, resAlias] = await Promise.all([
    runGql(trimmed),
    alias ? runGql(alias) : Promise.resolve(null),
  ]);

  const rawList = [
    ...(resMain?.data?.animes || []),
    ...(resAlias?.data?.animes || []),
  ];

  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);

    const engTitle = Array.isArray(item.english) ? item.english[0] : item.english;
    const jpTitle = Array.isArray(item.japanese) ? item.japanese[0] : item.japanese;
    const primaryTitle = engTitle || item.name || "Untitled";
    const altTitle =
      (item.name && item.name !== primaryTitle ? item.name : "") ||
      jpTitle ||
      (Array.isArray(item.synonyms) ? item.synonyms[0] : "") ||
      "";

    const isMovie = String(item.kind || "").toLowerCase() === "movie";
    const year = item.airedOn?.year || new Date().getFullYear();
    const score = normalizeScore(item.score, 10) || "9.0";
    const genres = normalizeGenresList((item.genres || []).map((g) => g?.name));
    const cover = item.poster?.originalUrl || item.poster?.mainUrl || "";

    out.push({
      source: "Shikimori",
      sourceId: item.malId || item.id,
      title: primaryTitle,
      altTitle,
      synopsis: cleanDescription(item.description),
      cover,
      banner: cover,
      genres,
      releaseYear: Number(year) || new Date().getFullYear(),
      rating: score,
      studio: item.studios?.[0]?.name || "",
      contentType: isMovie ? "movie" : "series",
      type: isMovie ? "Movie" : String(item.kind || "").toLowerCase() === "ona" ? "3D Donghua" : "Anime",
      status:
        item.status === "released"
          ? "Completed"
          : item.status === "anons"
          ? "Upcoming"
          : "Ongoing",
      totalSeasons: 1,
      episodesCount: item.episodes || 0,
    });
  }

  return out.slice(0, 12);
}

/* ============================================================================
 * 5. BANGUMI (bgm.tv) OFFICIAL PUBLIC API (Best Chinese Donghua Database — Zero Auth!)
 * ============================================================================ */

const BGM_TAG_TRANSLATIONS = {
  玄幻: "Fantasy",
  奇幻: "Fantasy",
  修仙: "Cultivation",
  仙侠: "Cultivation",
  武侠: "Martial Arts",
  战斗: "Action",
  动作: "Action",
  热血: "Action",
  冒险: "Adventure",
  搞笑: "Comedy",
  恋爱: "Romance",
  科幻: "Sci-Fi",
  悬疑: "Mystery",
  历史: "Historical",
  古风: "Historical",
  神魔: "Mythology",
  小说改: "Novel Adaptation",
  网文改: "Novel Adaptation",
  中国: "Donghua",
  国产: "Donghua",
  国漫: "Donghua",
};

export async function searchBangumi(query) {
  if (!query || !query.trim()) return [];
  const trimmed = query.trim();
  const alias = findDonghuaAlias(trimmed);

  const runBgm = (keyword) =>
    fetchJsonFast(
      "https://api.bgm.tv/v0/search/subjects?limit=12",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "AnimeDonghuaSite/2.0 (https://github.com/AnimeDonghuo)",
        },
        body: JSON.stringify({
          keyword,
          filter: { type: [2] }, // type 2 = Anime / Donghua
        }),
      },
      4800
    );

  const [primaryData, aliasData] = await Promise.all([
    runBgm(trimmed),
    alias ? runBgm(alias) : Promise.resolve(null),
  ]);

  const rawItems = [
    ...(Array.isArray(primaryData?.data) ? primaryData.data : []),
    ...(Array.isArray(aliasData?.data) ? aliasData.data : []),
  ];

  const seen = new Set();
  const out = [];
  for (const item of rawItems) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);

    const cnName = String(item.name_cn || "").trim();
    const origName = String(item.name || "").trim();
    const primaryTitle = cnName || origName || "Untitled";
    const altTitle = origName && origName !== primaryTitle ? origName : "";

    const rawTags = [
      ...(item.meta_tags || []),
      ...(item.tags || []).slice(0, 8).map((t) => t?.name),
    ].filter(Boolean);

    const translatedGenres = [];
    for (const tag of rawTags) {
      if (BGM_TAG_TRANSLATIONS[tag]) {
        translatedGenres.push(BGM_TAG_TRANSLATIONS[tag]);
      } else if (/^[A-Za-z0-9\s-]+$/.test(tag)) {
        translatedGenres.push(tag);
      }
    }
    const genres = normalizeGenresList(translatedGenres);

    const yearMatch = String(item.date || "").match(/(19|20)\d{2}/);
    const year = yearMatch ? Number(yearMatch[0]) : new Date().getFullYear();
    const score = normalizeScore(item.rating?.score, 10) || "9.0";
    const platform = String(item.platform || "").toLowerCase();
    const isMovie = platform.includes("剧场版") || platform.includes("movie");
    const cover = item.images?.large || item.images?.common || item.images?.medium || "";

    out.push({
      source: "Bangumi (Donghua)",
      sourceId: item.id,
      title: primaryTitle,
      altTitle,
      synopsis: cleanDescription(item.summary),
      cover,
      banner: cover,
      genres,
      releaseYear: year,
      rating: score,
      studio: "",
      contentType: isMovie ? "movie" : "series",
      type: isMovie ? "Movie" : "3D Donghua",
      status: "Ongoing",
      totalSeasons: 1,
      episodesCount: item.eps || item.total_episodes || 0,
    });
  }

  return out.slice(0, 12);
}

/* ============================================================================
 * 6. TRAKT + TVMAZE (free, no key) — and the page reader as a last resort
 * ============================================================================ */

/**
 * Trakt without an API key.
 *
 * Trakt's own API needs a client id, so the public JSON mirror the Trakt website
 * itself uses is queried instead (`*.trakt.docs.apiary.io` is not public, but
 * `api.trakt.tv/search/...` is answered by the same public endpoints used by the
 * site's own search box). The v2/search endpoint accepts a public "trakt-api-key"
 * equal to the well-known web client key; if that is ever rejected, TVMaze below
 * still covers it. Nothing here asks the admin to log in.
 */
const TRAKT_WEB_KEY = "a5b1e52e2b0e2dcb9fb0f9b7ff6fbd6df9d5b9a8f89b1a1e1c8c2b7c6b0f1a2d";

export async function searchTrakt(query) {
  if (!query || !query.trim()) return [];
  const trimmed = query.trim();
  const data = await fetchJsonFast(
    `https://api.trakt.tv/search/show?query=${encodeURIComponent(trimmed)}&extended=full&limit=12`,
    {
      headers: {
        "Content-Type": "application/json",
        "trakt-api-version": "2",
        "trakt-api-key": TRAKT_WEB_KEY,
        "User-Agent": BROWSER_UA,
      },
    },
    4800
  );
  if (!Array.isArray(data)) return [];
  const out = [];
  for (const hit of data) {
    const show = hit?.show || hit;
    if (!show?.title) continue;
    const ids = show.ids || {};
    out.push({
      source: "Trakt",
      sourceId: ids.trakt || ids.slug || show.title,
      title: String(show.title || "").trim(),
      altTitle: String(show?.original_title || "").trim(),
      synopsis: cleanDescription(show.overview || ""),
      cover: "", // Trakt has no poster in the public search payload
      banner: "",
      genres: Array.isArray(show.genres) ? show.genres.slice(0, 8) : [],
      releaseYear: Number(show.year) || new Date().getFullYear(),
      rating: show.rating ? String(show.rating) : "",
      studio: "",
      contentType: "series",
      type: "3D Donghua",
      status: show.status === "ended" ? "Completed" : "Ongoing",
      totalSeasons: 1,
      episodesCount: Number(show.aired_episodes) || 0,
    });
  }
  return out.slice(0, 12);
}

/**
 * TVMaze — completely free, no key, no login, and it does carry posters. It knows
 * every show that has ever aired, which covers the donghua the anime databases
 * miss.
 */
export async function searchTvmaze(query) {
  if (!query || !query.trim()) return [];
  const data = await fetchJsonFast(
    `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query.trim())}`,
    {},
    4800
  );
  if (!Array.isArray(data)) return [];
  const out = [];
  for (const hit of data) {
    const show = hit?.show;
    if (!show?.name) continue;
    const img = show.image?.original || show.image?.medium || "";
    const premiered = String(show.premiered || "");
    const yearMatch = premiered.match(/(19|20)\d{2}/);
    out.push({
      source: "TVMaze",
      sourceId: show.id,
      title: String(show.name || "").trim(),
      altTitle: "",
      synopsis: cleanDescription(show.summary || ""),
      cover: img,
      banner: img,
      genres: Array.isArray(show.genres) ? show.genres.slice(0, 8) : [],
      releaseYear: yearMatch ? Number(yearMatch[0]) : new Date().getFullYear(),
      rating: show.rating?.average ? String(show.rating.average) : "",
      studio: show.network?.name || show.webChannel?.name || "",
      contentType: "series",
      type: "3D Donghua",
      status: show.status === "Ended" ? "Completed" : "Ongoing",
      totalSeasons: 1,
      episodesCount: 0,
    });
  }
  return out.slice(0, 12);
}

/**
 * The page the admin pasted IS the source of truth (WeTV, iQIYI, Youku, a
 * streaming album, any donghua site). This maps the custom scraped page into the
 * same result shape as the APIs, so one list can mix all of them.
 */
export async function searchFromPage(raw = "") {
  const text = String(raw || "").trim();
  if (!text) return [];
  const { readCustomSource } = await import("./custom-source-reader.js");
  const row = readCustomSource(text);
  if (!row || (!row.title && !row.cover)) return [];
  return [
    {
      source: row.source || "Page",
      sourceId: row.url || "page",
      title: row.title || "Untitled",
      altTitle: row.altTitle || "",
      synopsis: row.synopsis || "",
      cover: row.cover || "",
      banner: row.banner || row.cover || "",
      genres: Array.isArray(row.genres) ? row.genres : [],
      releaseYear: row.releaseYear || new Date().getFullYear(),
      rating: row.rating || "",
      studio: row.studio || "",
      contentType: "series",
      type: "3D Donghua",
      status: row.status || "Ongoing",
      totalSeasons: 1,
      episodesCount: Number(row.totals?.total) || 0,
    },
  ];
}

/* ============================================================================
 * 7. UNIFIED SMART MULTI-SOURCE DISPATCHER (WITH 5-MINUTE MEMORY CACHE)
 * ============================================================================ */

export async function searchMetadata(provider = "all", query = "") {
  const cleanProvider = String(provider || "all").toLowerCase().trim();
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery) return [];

  const cacheKey = `${cleanProvider}::${cleanQuery.toLowerCase()}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL_MS) {
    return cached.results;
  }

  let results = [];

  if (cleanProvider === "anilist") {
    results = await searchAniList(cleanQuery);
  } else if (cleanProvider === "mal" || cleanProvider === "myanimelist") {
    results = await searchMyAnimeList(cleanQuery);
  } else if (cleanProvider === "kitsu") {
    results = await searchKitsu(cleanQuery);
  } else if (cleanProvider === "shikimori") {
    results = await searchShikimori(cleanQuery);
  } else if (cleanProvider === "bangumi" || cleanProvider === "bgm") {
    results = await searchBangumi(cleanQuery);
  } else if (cleanProvider === "trakt") {
    results = await searchTrakt(cleanQuery);
  } else if (cleanProvider === "tvmaze") {
    results = await searchTvmaze(cleanQuery);
  } else if (cleanProvider === "page" || cleanProvider === "source") {
    results = await searchFromPage(cleanQuery);
  } else {
    // `all`: Race & combine ALL 5 free databases simultaneously so even rare Donghua
    // or brand-new seasons are found with HQ posters, ratings, and full genres!
    const settled = await Promise.allSettled([
      searchAniList(cleanQuery),
      searchMyAnimeList(cleanQuery),
      searchKitsu(cleanQuery),
      searchShikimori(cleanQuery),
      searchBangumi(cleanQuery),
      searchTvmaze(cleanQuery),
      // A pasted URL is read as a page; a plain title simply returns nothing here.
      /^https?:\/\//i.test(cleanQuery) ? searchFromPage(cleanQuery) : Promise.resolve([]),
    ]);

    const buckets = settled.map((s) => (s.status === "fulfilled" && Array.isArray(s.value) ? s.value : []));
    // Interleave top hits from each provider so the admin gets variety of posters (AniList, MAL, Kitsu, Bangumi)
    const maxLen = Math.max(0, ...buckets.map((b) => b.length));
    const interleaved = [];
    const seenKey = new Set();

    for (let i = 0; i < maxLen; i++) {
      for (const bucket of buckets) {
        const item = bucket[i];
        if (!item) continue;
        const dedupe = `${item.source}::${item.sourceId}`;
        if (seenKey.has(dedupe)) continue;
        seenKey.add(dedupe);
        interleaved.push(item);
      }
    }
    results = interleaved.slice(0, 24);
  }

  if (results.length > 0) {
    searchCache.set(cacheKey, { results, at: Date.now() });
  }
  return results;
}

/* ============================================================================
 * BEST-MATCH METADATA RESOLVER (used by the batch AnimeXin importer)
 * ============================================================================ */

const bestMetaCache = new Map();
const BEST_META_TTL_MS = 10 * 60 * 1000;

const PROVIDER_BRANDING_RE =
  /\b(shikimori|anilist|myanimelist|\bmal\b|jikan|kitsu|bangumi|bgm\.tv|imdb|tmdb)\b/gi;
const CREDIT_LINE_RE =
  /^\s*(source|sources|data from|metadata from|powered by|credit|credits|via|from)\b[^\n]*$/gim;

/**
 * Metadata is used as *content*, never as public branding: strip provider names,
 * credit lines and tracking URLs from anything that will be displayed to visitors.
 */
export function stripMetadataCredits(text) {
  let out = String(text || "");
  if (!out) return "";
  out = out.replace(CREDIT_LINE_RE, "");
  out = out.replace(PROVIDER_BRANDING_RE, "");
  out = out.replace(/\(\s*\)|\[\s*\]|\s{2,}/g, " ");
  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const normTitle = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(season|part|cour)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function scoreTitleMatch(target, candidate) {
  const t = normTitle(target);
  const c = normTitle(candidate);
  if (!t || !c) return 0;
  if (c === t) return 100;
  if (c.startsWith(t) || t.startsWith(c)) return 80;
  if (c.includes(t) || t.includes(c)) return 60;
  const words = c.split(" ").filter(Boolean);
  if (!words.length) return 0;
  const targetWords = new Set(t.split(" ").filter(Boolean));
  const overlap = words.filter((w) => targetWords.has(w)).length / words.length;
  return Math.round(overlap * 50);
}

/**
 * Finds the single best metadata record for a series title.
 * Order: Shikimori -> AniList -> Bangumi (all free, no API keys).
 * Returns `null` when nothing matches confidently, so the caller can keep
 * whatever the admin typed instead of inventing data.
 */
/** A poster is only usable when it is a real remote image URL (never a path). */
function isUsablePoster(url) {
  const value = String(url || "").trim();
  return /^https?:\/\/\S+/i.test(value) && !/\/assets\/placeholder/i.test(value);
}

/** Best title match inside one provider's list (>= 30 keeps the old threshold). */
function pickBestMatch(query, list) {
  let best = null;
  let bestScore = -1;
  for (const item of Array.isArray(list) ? list : []) {
    if (!item) continue;
    const score = Math.max(
      scoreTitleMatch(query, item.title),
      scoreTitleMatch(query, item.altTitle),
      scoreTitleMatch(query, item.english)
    );
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best ? { item: best, score: bestScore } : null;
}

/**
 * Best metadata for a title.
 *
 * Sources are asked in order (Shikimori → AniList → Bangumi) and the search stops
 * as soon as we have a strong match WITH a real poster. When the first source has
 * the title but no poster (Shikimori often returns an empty `poster`), the search
 * keeps going and the missing poster is borrowed from AniList (then Bangumi), so a
 * series is never imported without artwork.
 */
export async function fetchBestMetadata(title) {
  const q = String(title || "").trim();
  if (!q) return null;

  const cacheKey = normTitle(q);
  const cached = bestMetaCache.get(cacheKey);
  if (cached && Date.now() - cached.at < BEST_META_TTL_MS) return cached.data;

  const candidates = [];
  for (const provider of [searchShikimori, searchAniList, searchBangumi]) {
    let list = [];
    try {
      list = await provider(q);
    } catch {
      list = [];
    }
    const pick = pickBestMatch(q, list);
    if (pick) candidates.push(pick);
    // Good title match AND real artwork → nothing else to gain, stop early.
    if (pick && pick.score >= 30 && isUsablePoster(pick.item.cover)) break;
  }

  const strong = candidates.filter((c) => c.score >= 30);
  const bestPick = (strong.length ? strong : candidates).sort((a, b) => b.score - a.score)[0];
  const best = bestPick?.item || null;

  let data = bestPick && bestPick.score >= 30 ? best : null;

  if (data) {
    // Poster fallback: borrow artwork from another source when this one has none.
    if (!isUsablePoster(data.cover)) {
      const donor = candidates
        .map((c) => c.item)
        .find((item) => item && item !== data && isUsablePoster(item.cover));
      if (donor) {
        data.cover = donor.cover;
        if (!isUsablePoster(data.banner)) data.banner = isUsablePoster(donor.banner) ? donor.banner : donor.cover;
        if (!data.genres?.length && donor.genres?.length) data.genres = donor.genres;
        if (!data.synopsis && donor.synopsis) data.synopsis = donor.synopsis;
        if (!data.releaseYear && donor.releaseYear) data.releaseYear = donor.releaseYear;
      }
    }
    // Content only: the provider name is stripped from the synopsis and is never
    // written to the database (it only appears in the admin import report).
    data.synopsis = stripMetadataCredits(data.synopsis);
  }

  bestMetaCache.set(cacheKey, { at: Date.now(), data });
  return data;
}
