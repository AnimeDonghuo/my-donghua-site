/**
 * Anime & Donghua metadata importer
 * Supports official / public APIs:
 * - AniList (GraphQL)
 * - Jikan (Unofficial MyAnimeList v4 public REST API)
 */

export async function searchAniList(query) {
  if (!query || !query.trim()) return [];

  const gqlQuery = `
    query ($search: String) {
      Page(page: 1, perPage: 10) {
        media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
          id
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

  try {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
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
    const list = data?.data?.Page?.media || [];

    return list.map((item) => {
      const primaryTitle = item.title.english || item.title.romaji || item.title.native;
      const altTitle = item.title.native || item.title.romaji || "";
      const year = item.seasonYear || item.startDate?.year || new Date().getFullYear();
      const studio = item.studios?.nodes?.[0]?.name || "";
      const score = item.averageScore ? (item.averageScore / 10).toFixed(1) : "9.0";
      const isMovie = item.format === "MOVIE";

      // Strip basic HTML tags from description if present
      const cleanSynopsis = (item.description || "")
        .replace(/<[^>]*>/g, "")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .trim();

      return {
        source: "AniList",
        sourceId: item.id,
        title: primaryTitle,
        altTitle: altTitle !== primaryTitle ? altTitle : "",
        synopsis: cleanSynopsis,
        cover: item.coverImage?.extraLarge || item.coverImage?.large || "",
        banner: item.bannerImage || item.coverImage?.extraLarge || "",
        genres: item.genres || ["Action", "Fantasy"],
        releaseYear: year,
        rating: score,
        studio,
        contentType: isMovie ? "movie" : "series",
        type: isMovie ? "Movie" : (item.countryOfOrigin === "CN" ? "3D Donghua" : "Anime"),
        status: item.status === "FINISHED" ? "Completed" : item.status === "NOT_YET_RELEASED" ? "Upcoming" : "Ongoing",
        episodesCount: item.episodes || 0,
      };
    });
  } catch (error) {
    console.error("AniList search failed:", error.message);
    throw error;
  }
}

export async function searchMyAnimeList(query) {
  if (!query || !query.trim()) return [];

  try {
    const url = `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(
      query.trim()
    )}&limit=10&sfw=true`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
      },
    });

    if (!res.ok) {
      throw new Error(`MyAnimeList API returned HTTP ${res.status}`);
    }

    const data = await res.json();
    const list = data?.data || [];

    return list.map((item) => {
      const primaryTitle = item.title_english || item.title;
      const altTitle = item.title_japanese || item.title || "";
      const isMovie = item.type === "Movie";
      const year = item.year || (item.aired?.from ? new Date(item.aired.from).getFullYear() : new Date().getFullYear());
      const studio = item.studios?.[0]?.name || "";
      const score = item.score ? String(item.score) : "9.0";

      return {
        source: "MyAnimeList",
        sourceId: item.mal_id,
        title: primaryTitle,
        altTitle: altTitle !== primaryTitle ? altTitle : "",
        synopsis: (item.synopsis || "").replace(/\[Written by MAL Rewrite\]/g, "").trim(),
        cover: item.images?.webp?.large_image_url || item.images?.jpg?.large_image_url || "",
        banner: item.images?.webp?.large_image_url || "",
        genres: (item.genres || []).map((g) => g.name),
        releaseYear: year,
        rating: score,
        studio,
        contentType: isMovie ? "movie" : "series",
        type: isMovie ? "Movie" : "Donghua",
        status: item.status === "Finished Airing" ? "Completed" : item.status === "Not yet aired" ? "Upcoming" : "Ongoing",
        episodesCount: item.episodes || 0,
      };
    });
  } catch (error) {
    console.error("MyAnimeList search failed:", error.message);
    throw error;
  }
}
