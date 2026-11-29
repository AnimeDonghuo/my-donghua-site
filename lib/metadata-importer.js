import { getDmPool, fetchViaProxy } from "./dm-proxy.js";

/**
 * Anime & Donghua metadata importer
 * Supports official / public APIs:
 * - AniList (GraphQL)
 * - MyAnimeList via Jikan v4 REST API (with browser UA, proxy-pool fallback,
 *   Donghua pinyin alias retry, and AniList `idMal` fallback when Jikan/Cloudflare
 *   rate-limits or blocks cloud datacenter IPs)
 */

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const MAL_DONGHUA_ALIASES = {
  btth: "Doupo Cangqiong",
  "battle through the heavens": "Doupo Cangqiong",
  rmji: "Fanren Xiu Xian Zhuan",
  "record of a mortals journey to immortality": "Fanren Xiu Xian Zhuan",
  "record of a mortal's journey to immortality": "Fanren Xiu Xian Zhuan",
  "perfect world": "Wanmei Shijie",
  "renegade immortal": "Xian Ni",
  "soul land": "Douluo Dalu",
  "shrouding the heavens": "Zhe Tian",
  "swallowed star": "Tunshi Xingkong",
  "throne of seal": "Shen Yin Wangzuo",
  "martial universe": "Wu Dong Qian Kun",
  "the great ruler": "Da Zhu Zai",
};

function cleanDescription(raw) {
  return String(raw || "")
    .replace(/<[^>]*>/g, "")
    .replace(/\[Written by MAL Rewrite\]/gi, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

export function mapJikanItem(item) {
  const englishFromTitles = Array.isArray(item.titles)
    ? item.titles.find((t) => t.type === "English")?.title
    : "";
  const primaryTitle = item.title_english || englishFromTitles || item.title || "Untitled";
  const altTitle = item.title_japanese || (item.title !== primaryTitle ? item.title : "") || "";
  const isMovie = item.type === "Movie";
  const year =
    item.year ||
    (item.aired?.from ? new Date(item.aired.from).getFullYear() : new Date().getFullYear());
  const studio = item.studios?.[0]?.name || "";
  const score = item.score ? Number(item.score).toFixed(1) : "9.0";
  const genres = [
    ...(item.genres || []).map((g) => g.name),
    ...(item.themes || []).map((g) => g.name),
  ].filter(Boolean);

  return {
    source: "MyAnimeList",
    sourceId: item.mal_id,
    title: primaryTitle,
    altTitle: altTitle !== primaryTitle ? altTitle : "",
    synopsis: cleanDescription(item.synopsis),
    cover:
      item.images?.webp?.large_image_url ||
      item.images?.jpg?.large_image_url ||
      item.images?.jpg?.image_url ||
      "",
    banner:
      item.trailer?.images?.maximum_image_url ||
      item.images?.webp?.large_image_url ||
      item.images?.jpg?.large_image_url ||
      "",
    genres: genres.length > 0 ? genres.slice(0, 6) : ["Action", "Fantasy"],
    releaseYear: year,
    rating: score,
    studio,
    contentType: isMovie ? "movie" : "series",
    type: isMovie ? "Movie" : "3D Donghua",
    status:
      item.status === "Finished Airing"
        ? "Completed"
        : item.status === "Not yet aired"
        ? "Upcoming"
        : "Ongoing",
    episodesCount: item.episodes || 0,
  };
}

export async function searchAniList(query, { malLinkedOnly = false } = {}) {
  if (!query || !query.trim()) return [];

  const gqlQuery = `
    query ($search: String) {
      Page(page: 1, perPage: 12) {
        media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
          id
          idMal
          title {
            romaji
            english
            native
          }
          description(asHtml: false)
          coverImage {
            extraLarge
            large
          }
          bannerImage
          genres
          seasonYear
          startDate {
            year
          }
          averageScore
          studios(isMain: true) {
            nodes {
              name
            }
          }
          format
          status
          episodes
          countryOfOrigin
        }
      }
    }
  `;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": BROWSER_UA,
      },
      body: JSON.stringify({
        query: gqlQuery,
        variables: { search: query.trim() },
      }),
    });

    if (!res.ok) {
      throw new Error(`AniList returned HTTP ${res.status}`);
    }

    const data = await res.json();
    let list = data?.data?.Page?.media || [];
    if (malLinkedOnly) {
      const withMal = list.filter((x) => x.idMal);
      if (withMal.length > 0) list = withMal;
    }

    return list.slice(0, 10).map((item) => {
      const primaryTitle = item.title.english || item.title.romaji || item.title.native;
      const altTitle = item.title.native || item.title.romaji || "";
      const year = item.seasonYear || item.startDate?.year || new Date().getFullYear();
      const studio = item.studios?.nodes?.[0]?.name || "";
      const score = item.averageScore ? (item.averageScore / 10).toFixed(1) : "9.0";
      const isMovie = item.format === "MOVIE";

      return {
        source: malLinkedOnly ? "MyAnimeList" : "AniList",
        sourceId: malLinkedOnly ? item.idMal || item.id : item.id,
        title: primaryTitle,
        altTitle: altTitle !== primaryTitle ? altTitle : "",
        synopsis: cleanDescription(item.description),
        cover: item.coverImage?.extraLarge || item.coverImage?.large || "",
        banner: item.bannerImage || item.coverImage?.extraLarge || "",
        genres: item.genres?.length ? item.genres : ["Action", "Fantasy"],
        releaseYear: year,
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
        episodesCount: item.episodes || 0,
      };
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJikanJson(url) {
  const headers = {
    Accept: "application/json",
    "User-Agent": BROWSER_UA,
  };

  // 1) Try direct fetch (with one quick retry on Jikan 429 rate-limit)
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    try {
      const res = await fetch(url, { headers, signal: controller.signal, cache: "no-store" });
      if (res.ok) {
        return await res.json();
      }
      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 900));
        continue;
      }
      break;
    } catch {
      break;
    } finally {
      clearTimeout(timer);
    }
  }

  // 2) Try fastest online proxy from pool (bypasses Koyeb shared-IP Cloudflare/rate-limit block)
  try {
    const pool = await getDmPool();
    const fastestProxy = [...(pool.proxies || [])]
      .filter((p) => p.status === "online")
      .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))[0];
    if (fastestProxy?.url) {
      const proxyRes = await fetchViaProxy(fastestProxy.url, url, { headers });
      if (proxyRes && proxyRes.ok) {
        return await proxyRes.json();
      }
    }
  } catch {
    // ignore proxy error and fall through to MAL-linked AniList backup
  }

  return null;
}

export async function searchMyAnimeList(query) {
  if (!query || !query.trim()) return [];
  const trimmed = query.trim();
  const alias = MAL_DONGHUA_ALIASES[trimmed.toLowerCase()];

  // 1) Query Jikan v4
  const jikanUrl = `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(trimmed)}&limit=10&sfw=true`;
  let data = await fetchJikanJson(jikanUrl);
  let list = Array.isArray(data?.data) ? data.data : null;

  // If query is an abbreviation/English Donghua title that returned 0/few hits on MAL, also check pinyin title
  if (alias && (!list || list.length === 0)) {
    const aliasUrl = `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(alias)}&limit=10&sfw=true`;
    const aliasData = await fetchJikanJson(aliasUrl);
    if (Array.isArray(aliasData?.data) && aliasData.data.length > 0) {
      list = aliasData.data;
    }
  }

  if (Array.isArray(list) && list.length > 0) {
    return list.map(mapJikanItem);
  }

  // 2) Seamless fallback: if Jikan is rate-limiting/blocking cloud IPs or MAL upstream is 503,
  //    resolve MAL-indexed titles via AniList's `idMal` graph so MyAnimeList search never fails.
  try {
    const fallback = await searchAniList(alias || trimmed, { malLinkedOnly: true });
    if (fallback.length > 0) return fallback;
    if (alias) return await searchAniList(trimmed, { malLinkedOnly: true });
  } catch (e) {
    console.error("MyAnimeList fallback search failed:", e.message);
    if (list === null) {
      throw new Error("MyAnimeList (Jikan) is temporarily unavailable. Please try again in a moment.");
    }
  }

  return [];
}
