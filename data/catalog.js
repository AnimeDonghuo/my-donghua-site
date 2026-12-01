import { connectDB } from "../lib/db.js";
import { toPublicSeries, toPublicCatalog } from "../lib/public-data.js";
import Series from "../models/Series.js";

export const SERIES_CATALOG = [
  {
    slug: "battle-through-the-heavens-season-5",
    title: "Battle Through the Heavens Season 5",
    altTitle: "Doupo Cangqiong: Nian Fan",
    cover: "https://images.unsplash.com/photo-1578632767115-351597cf2477?w=600&q=80",
    banner: "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=1400&q=80",
    status: "Ongoing",
    contentType: "series",
    type: "3D Donghua",
    releaseYear: 2026,
    studio: "Motion Magic",
    genres: ["Action", "Cultivation", "Fantasy", "Martial Arts"],
    rating: "9.8",
    featured: true,
    subtitle: "English",
    quality: "4K",
    totalSeasons: 5,
    synopsis:
      "Xiao Yan continues his relentless ascent across the Dou Qi continent, battling through the Jia Nan Academy to awaken higher realm Heavenly Flames and protect his clan from ancient adversaries.",
    episodes: [
      {
        number: 105,
        season: 5,
        title: "The Heavenly Flame Climax",
        releasedAt: "Today",
        subtitle: "English",
        quality: "4K",
        servers: [
          { name: "Server 1 (Fast HD)", embedUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ" },
          { name: "Server 2 (StreamVIP)", embedUrl: "https://player.vimeo.com/video/76979871" },
        ],
        downloadServers: [
          {
            name: "Telegram Channel",
            url: "https://t.me/AnimeDonghuo",
            quality: "4K",
            type: "telegram",
            format: "MKV",
            size: "1.2 GB",
          },
          {
            name: "Direct Fast Download [1080p]",
            url: "https://t.me/AnimeDonghuo",
            quality: "1080p",
            type: "direct",
            format: "MP4",
            size: "650 MB",
          },
          {
            name: "Direct Download [720p]",
            url: "https://t.me/AnimeDonghuo",
            quality: "720p",
            type: "direct",
            format: "MP4",
            size: "350 MB",
          },
        ],
      },
      {
        number: 104,
        season: 5,
        title: "Tribulation of the Fallen Heart Flame",
        releasedAt: "1 week ago",
        subtitle: "English",
        quality: "4K",
        servers: [
          { name: "Server 1 (Fast HD)", embedUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ" },
        ],
        downloadServers: [
          {
            name: "Telegram Channel",
            url: "https://t.me/AnimeDonghuo",
            quality: "4K",
            type: "telegram",
            format: "MKV",
            size: "1.1 GB",
          },
        ],
      },
    ],
  },
  {
    slug: "perfect-world",
    title: "Perfect World",
    altTitle: "Wanmei Shijie",
    cover: "https://images.unsplash.com/photo-1534447677768-be436bb09401?w=600&q=80",
    banner: "https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=1400&q=80",
    status: "Ongoing",
    contentType: "series",
    type: "3D Donghua",
    releaseYear: 2026,
    studio: "Foch Film",
    genres: ["Action", "Adventure", "Cultivation", "Supernatural"],
    rating: "9.6",
    featured: false,
    subtitle: "English",
    quality: "4K",
    totalSeasons: 1,
    synopsis:
      "Born into a unique world where supreme beings and deities clash, a born supreme child is betrayed and stripped of his heavenly bone, yet rises with unparalleled determination to master primal dao.",
    episodes: [
      {
        number: 168,
        season: 1,
        title: "Clash of Sovereign Bloodlines",
        releasedAt: "2 days ago",
        subtitle: "English",
        quality: "4K",
        servers: [
          { name: "Server 1 (Fast HD)", embedUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ" },
        ],
        downloadServers: [
          {
            name: "Telegram Channel [4K]",
            url: "https://t.me/AnimeDonghuo",
            quality: "4K",
            type: "telegram",
            format: "MKV",
            size: "1.4 GB",
          },
        ],
      },
    ],
  },
  {
    slug: "renegade-immortal",
    title: "Renegade Immortal",
    altTitle: "Xian Ni",
    cover: "https://images.unsplash.com/photo-1563089145-599997674d42?w=600&q=80",
    banner: "https://images.unsplash.com/photo-1515630278258-407f66498911?w=1400&q=80",
    status: "Ongoing",
    contentType: "series",
    type: "3D Donghua",
    releaseYear: 2025,
    studio: "Build Dream",
    genres: ["Action", "Dark Fantasy", "Cultivation"],
    rating: "9.7",
    featured: false,
    subtitle: "English",
    quality: "4K",
    totalSeasons: 1,
    synopsis:
      "Wang Lin is a sensible boy who joins a cultivation sect to bring honor to his family, only to realize the brutal law of the jungle where strength dictates survival and mercy spells doom.",
    episodes: [
      {
        number: 56,
        season: 1,
        title: "Domain of Slaughter",
        releasedAt: "3 days ago",
        subtitle: "English",
        quality: "4K",
        servers: [
          { name: "Server 1 (Fast HD)", embedUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ" },
        ],
        downloadServers: [
          {
            name: "Telegram Link",
            url: "https://t.me/AnimeDonghuo",
            quality: "4K",
            type: "telegram",
            format: "MKV",
          },
        ],
      },
    ],
  },
  {
    slug: "shrouding-the-heavens-the-origin-movie",
    title: "Shrouding the Heavens: The Origin",
    altTitle: "Zhe Tian Movie",
    cover: "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=600&q=80",
    banner: "https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=1400&q=80",
    status: "Completed",
    contentType: "movie",
    type: "Movie",
    releaseYear: 2025,
    studio: "Sparkly Key",
    genres: ["Fantasy", "Action", "Cultivation", "Sci-Fi"],
    rating: "9.3",
    featured: false,
    subtitle: "English",
    quality: "4K",
    synopsis:
      "A cinematic feature film uncovering the bronze dragon coffin mystery traversing the cosmos to the ancient Big Dipper constellation.",
    streamingServers: [
      { name: "Movie Server 1 (4K Ultra)", embedUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ" },
      { name: "Movie Server 2 (1080p)", embedUrl: "https://player.vimeo.com/video/76979871" },
    ],
    downloadServers: [
      {
        name: "Telegram 4K Movie File",
        url: "https://t.me/AnimeDonghuo",
        quality: "4K",
        type: "telegram",
        format: "MKV",
        size: "3.2 GB",
      },
      {
        name: "Direct Download 1080p",
        url: "https://t.me/AnimeDonghuo",
        quality: "1080p",
        type: "direct",
        format: "MP4",
        size: "1.8 GB",
      },
    ],
    episodes: [],
  },
];

const CATALOG_FRESH_TTL_MS = 60 * 1000; // 60s instant serve
const CATALOG_STALE_MAX_MS = 10 * 60 * 1000; // up to 10m stale-while-revalidate

// Exclude nested episode servers/downloadServers when fetching the browse catalog
// so MongoDB transfers lightweight documents instead of every episode's server arrays.
const BROWSE_PROJECTION = {
  "episodes.servers": 0,
  "episodes.downloadServers": 0,
  "episodes.synopsis": 0,
  streamingServers: 0,
  downloadServers: 0,
};

let catalogCache = { data: null, timestamp: 0, refreshing: null };
const slugCache = new Map(); // slug -> { data, timestamp, refreshing }

export function invalidateCatalogCache() {
  catalogCache = { data: null, timestamp: 0, refreshing: null };
  slugCache.clear();
}

/**
 * Updates cached view counts in-place in memory so both Watch/Series pages and
 * Homepage "Top Ranked Donghua" reflect real-time views immediately without
 * needing extra MongoDB queries or shifting `updatedAt`!
 */
export function applyViewIncrementToCache(slug, episodeNumber, seriesViews, episodeViews) {
  if (!slug) return;
  const targetSlug = String(slug).toLowerCase();
  const epNum = Number(episodeNumber || 0);

  if (catalogCache.data && Array.isArray(catalogCache.data)) {
    for (const item of catalogCache.data) {
      if (item.slug === targetSlug) {
        if (typeof seriesViews === "number") item.views = seriesViews;
        if (epNum && Array.isArray(item.episodes) && typeof episodeViews === "number") {
          const ep = item.episodes.find((e) => Number(e.number) === epNum);
          if (ep) ep.views = episodeViews;
        }
        break;
      }
    }
  }

  const slugEntry = slugCache.get(targetSlug);
  if (slugEntry?.data) {
    if (typeof seriesViews === "number") slugEntry.data.views = seriesViews;
    if (epNum && Array.isArray(slugEntry.data.episodes) && typeof episodeViews === "number") {
      const ep = slugEntry.data.episodes.find((e) => Number(e.number) === epNum);
      if (ep) ep.views = episodeViews;
    }
  }
}

/**
 * Computes total real views of a series or movie (max of series-level `views`
 * and sum of all per-episode `views`).
 */
export function getSeriesTotalViews(item) {
  const docViews = Number(item?.views || 0);
  const epsSum = Array.isArray(item?.episodes)
    ? item.episodes.reduce((acc, ep) => acc + Number(ep?.views || 0), 0)
    : 0;
  return Math.max(docViews, epsSum);
}

async function fetchCatalogFromDB(filter = {}) {
  const conn = await connectDB();
  if (!conn) return null;
  const query = { published: { $ne: false }, ...filter };
  const docs = await Series.find(query, BROWSE_PROJECTION)
    .sort({ updatedAt: -1, createdAt: -1, _id: -1 })
    .lean();
  // Strip MongoDB internals (`_id`, `__v`, telegram bookkeeping, moderation flags)
  // and project a strict public DTO so nothing sensitive is ever serialized
  // into the React Server Component payload sent to the browser.
  const cleaned = toPublicCatalog(docs || []);
  // Ensure strict Newest -> Oldest ordering across series & movies even when
  // an episode was added directly or `updatedAt` ties
  cleaned.sort((a, b) => {
    const tDiff = getSeriesLatestTime(b) - getSeriesLatestTime(a);
    if (tDiff !== 0) return tDiff;
    return Number(b.releaseYear || 0) - Number(a.releaseYear || 0);
  });
  return cleaned;
}

export async function getSeriesCatalog(filter = {}) {
  const now = Date.now();
  const hasFilter = Object.keys(filter).length > 0;

  if (!hasFilter && catalogCache.data) {
    const age = now - catalogCache.timestamp;
    if (age < CATALOG_FRESH_TTL_MS) {
      return catalogCache.data;
    }
    // Stale-While-Revalidate: serve cached catalog in 0ms while refreshing in background
    if (age < CATALOG_STALE_MAX_MS) {
      if (!catalogCache.refreshing) {
        catalogCache.refreshing = fetchCatalogFromDB()
          .then((fresh) => {
            if (fresh) {
              catalogCache.data = fresh;
              catalogCache.timestamp = Date.now();
            }
          })
          .catch((e) => console.error("Background catalog refresh error:", e.message))
          .finally(() => {
            catalogCache.refreshing = null;
          });
      }
      return catalogCache.data;
    }
  }

  try {
    if (!hasFilter && catalogCache.refreshing) {
      await catalogCache.refreshing;
      if (catalogCache.data) return catalogCache.data;
    }

    const cleaned = await fetchCatalogFromDB(filter);
    if (cleaned !== null) {
      if (!hasFilter) {
        catalogCache = { data: cleaned, timestamp: Date.now(), refreshing: null };
      }
      return cleaned;
    }
  } catch (e) {
    console.error("MongoDB catalog read error:", e.message);
    if (!hasFilter && catalogCache.data) return catalogCache.data;
  }
  return toPublicCatalog(SERIES_CATALOG);
}

async function fetchSeriesBySlugFromDB(slug) {
  const conn = await connectDB();
  if (!conn) return undefined; // undefined = no DB configured
  const doc = await Series.findOne({ slug, published: { $ne: false } }).lean();
  if (!doc) return null;
  return toPublicSeries(doc);
}

export async function getSeriesBySlug(slug) {
  if (!slug) return null;
  const now = Date.now();
  const cached = slugCache.get(slug);

  if (cached) {
    const age = now - cached.timestamp;
    if (age < CATALOG_FRESH_TTL_MS) {
      return cached.data;
    }
    if (age < CATALOG_STALE_MAX_MS) {
      if (!cached.refreshing) {
        cached.refreshing = fetchSeriesBySlugFromDB(slug)
          .then((fresh) => {
            if (fresh !== undefined) {
              slugCache.set(slug, { data: fresh, timestamp: Date.now(), refreshing: null });
            }
          })
          .catch(() => {})
          .finally(() => {
            const cur = slugCache.get(slug);
            if (cur) cur.refreshing = null;
          });
      }
      return cached.data;
    }
  }

  try {
    const result = await fetchSeriesBySlugFromDB(slug);
    if (result !== undefined) {
      // Bound slugCache size tightly (60 series max) so full episode arrays never bloat Koyeb Free Tier 512MB RAM
      if (slugCache.size >= 60) {
        const oldestKey = slugCache.keys().next().value;
        if (oldestKey) slugCache.delete(oldestKey);
      }
      slugCache.set(slug, { data: result, timestamp: Date.now(), refreshing: null });
      return result;
    }
  } catch (e) {
    console.error("MongoDB getSeriesBySlug error:", e.message);
    if (cached) return cached.data;
  }
  return toPublicSeries(SERIES_CATALOG.find((s) => s.slug === slug)) || null;
}

/**
 * Returns the numeric timestamp (ms) when a series got its most recent release:
 * - Max episode `addedAt` (if any episodes have timestamps)
 * - Otherwise `updatedAt` or `createdAt` on the series document
 */
export function getSeriesLatestTime(series, fallbackRankMs = 0) {
  let maxEpTime = 0;
  for (const ep of series?.episodes || []) {
    if (ep?.addedAt) {
      const t = new Date(ep.addedAt).getTime();
      if (Number.isFinite(t) && t > maxEpTime) maxEpTime = t;
    }
  }
  const docTime =
    series?.updatedAt || series?.createdAt
      ? new Date(series.updatedAt || series.createdAt).getTime()
      : 0;
  return Math.max(maxEpTime, Number.isFinite(docTime) ? docTime : 0, fallbackRankMs);
}

/**
 * Returns the highest/newest episode of a series regardless of how `series.episodes`
 * was stored in MongoDB (ascending `[1, 2, 3]` or descending `[105, 104]`).
 */
export function getNewestEpisodeOfSeries(series) {
  const eps = Array.isArray(series?.episodes) ? series.episodes : [];
  if (eps.length === 0) return null;
  return eps.reduce((best, cur) => {
    if (!best) return cur;
    const sDiff = Number(cur?.season || 1) - Number(best?.season || 1);
    if (sDiff !== 0) return sDiff > 0 ? cur : best;
    const nDiff = Number(cur?.number || 0) - Number(best?.number || 0);
    if (nDiff !== 0) return nDiff > 0 ? cur : best;
    const tCur = cur?.addedAt ? new Date(cur.addedAt).getTime() : 0;
    const tBest = best?.addedAt ? new Date(best.addedAt).getTime() : 0;
    return tCur >= tBest ? cur : best;
  }, null);
}

/**
 * Parses human-readable `releasedAt` hints when two episodes share a batch timestamp
 * (e.g. "Just now" / "Today" > "1 day ago" > "1 week ago"). Smaller = newer.
 */
function parseReleasedAtAgeRank(releasedAt) {
  const s = String(releasedAt || "").trim().toLowerCase();
  if (!s) return 999999;
  if (s === "just now" || s === "now" || s === "today" || s === "new") return 0;
  if (s === "yesterday") return 1440;
  const m = s.match(/(\d+)\s*(min|minute|hour|hr|day|week|month|year)/i);
  if (m) {
    const n = Number(m[1]) || 1;
    const unit = m[2].toLowerCase();
    if (unit.startsWith("min")) return n;
    if (unit.startsWith("h")) return n * 60;
    if (unit.startsWith("d")) return n * 1440;
    if (unit.startsWith("w")) return n * 10080;
    if (unit.startsWith("mo")) return n * 43200;
    if (unit.startsWith("y")) return n * 525600;
  }
  const parsedDate = Date.parse(releasedAt);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, Math.round((Date.now() - parsedDate) / 60000));
  }
  return 999999;
}

export async function getLatestEpisodes(providedCatalog = null) {
  const all = providedCatalog || (await getSeriesCatalog());
  const list = [];

  all.forEach((series, seriesIdx) => {
    if (series.contentType === "movie" || series.type === "Movie") return;
    const eps = Array.isArray(series.episodes) ? series.episodes : [];
    if (eps.length === 0) return;

    const fallbackSeriesTime = (all.length - seriesIdx) * 1_000_000_000;
    const seriesBaseTime =
      series.updatedAt || series.createdAt
        ? new Date(series.updatedAt || series.createdAt).getTime()
        : fallbackSeriesTime;

    // Detect if all episodes in this series accidentally got stamped with the exact
    // same `addedAt` (within 2 seconds of each other, e.g. from a bulk save/edit).
    // When that happens, higher episode numbers are always newer than lower ones.
    const rawTimes = eps
      .map((ep) => (ep?.addedAt ? new Date(ep.addedAt).getTime() : NaN))
      .filter((t) => Number.isFinite(t));
    const minT = rawTimes.length ? Math.min(...rawTimes) : 0;
    const maxT = rawTimes.length ? Math.max(...rawTimes) : 0;
    const allStampedTogether = eps.length > 1 && rawTimes.length === eps.length && maxT - minT <= 2000;

    // ---- Backfilled episodes never count as a "Latest Release" ----------------
    // If a LOWER-numbered episode was uploaded AFTER a higher-numbered one, the show
    // was already up to date without it: the admin is backfilling old episodes
    // (e.g. a mass batch of ep 21-40 on a show already at 505). Those must never
    // push the series back to the top of Latest Releases.
    const epKey = (ep) => `${Number(ep?.season || 1)}-${Number(ep?.number || 0)}`;
    const backfilled = new Set();
    if (eps.some((ep) => ep?.addedAt)) {
      // Oldest -> newest; episodes with no timestamp count as "just added" so they
      // can never hide a genuinely new episode.
      const timeOf = (ep) =>
        ep?.addedAt ? new Date(ep.addedAt).getTime() : Number.POSITIVE_INFINITY;
      const ascending = [...eps].sort((a, b) => {
        const ta = timeOf(a);
        const tb = timeOf(b);
        if (ta !== tb) return ta - tb;
        return Number(a?.number || 0) - Number(b?.number || 0);
      });
      let highestBefore = 0;
      let i = 0;
      while (i < ascending.length) {
        const stamp = timeOf(ascending[i]);
        let j = i;
        while (j < ascending.length && timeOf(ascending[j]) === stamp) j += 1;
        const group = ascending.slice(i, j);
        // Anything numbered BELOW a higher episode that already existed is a backfill.
        group.forEach((ep) => {
          if (Number(ep?.number || 0) < highestBefore) backfilled.add(epKey(ep));
        });
        group.forEach((ep) => {
          highestBefore = Math.max(highestBefore, Number(ep?.number || 0));
        });
        i = j;
      }
    }

    eps.forEach((ep) => {
      if (ep?.hiddenFromLatest === true) return;
      if (backfilled.has(epKey(ep))) return;
      const epOrderOffset = Number(ep.season || 1) * 100000 + Number(ep.number || 0);
      const explicitTime = ep?.addedAt ? new Date(ep.addedAt).getTime() : NaN;

      let sortTime;
      if (Number.isFinite(explicitTime) && !allStampedTogether) {
        // Real per-episode timestamp; add tiny sub-millisecond tie-breaker by ep number
        sortTime = explicitTime;
      } else if (Number.isFinite(explicitTime) && allStampedTogether) {
        // Bulk-saved together: keep the batch's base timestamp vs other series,
        // and order episodes inside the series strictly newest-number-first!
        sortTime = minT + epOrderOffset;
      } else {
        sortTime = seriesBaseTime + epOrderOffset;
      }

      list.push({
        seriesSlug: series.slug,
        seriesTitle: series.title,
        cover: series.cover,
        type: series.type,
        status: series.status,
        _seriesDate: series.updatedAt || series.createdAt || null,
        ...ep,
        _sortTime: sortTime,
        _ageRank: parseReleasedAtAgeRank(ep.releasedAt),
      });
    });
  });

  // Sort strictly NEWEST to OLDEST (New -> Old):
  // 1. Most recently added timestamp (`_sortTime` descending; bulk-saved episodes
  //    within ~2s of each other fall through to episode number / releasedAt!)
  // 2. Same series & close timestamp -> higher season & higher episode number first
  // 3. Explicit `releasedAt` freshness ("Today" before "1 week ago")
  list.sort((a, b) => {
    const timeDiff = b._sortTime - a._sortTime;
    // If timestamps differ by more than 2 seconds, trust the real upload timestamp
    if (Math.abs(timeDiff) > 2000) return timeDiff;

    // Within the same 2-second batch (e.g. series imported/saved at once):
    if (a.seriesSlug === b.seriesSlug) {
      const seasonDiff = Number(b.season || 1) - Number(a.season || 1);
      if (seasonDiff !== 0) return seasonDiff;
      const numDiff = Number(b.number || 0) - Number(a.number || 0);
      if (numDiff !== 0) return numDiff;
    }

    if (a._ageRank !== b._ageRank) return a._ageRank - b._ageRank;
    if (timeDiff !== 0) return timeDiff;

    const seasonDiff = Number(b.season || 1) - Number(a.season || 1);
    if (seasonDiff !== 0) return seasonDiff;
    return Number(b.number || 0) - Number(a.number || 0);
  });

  // ---- ONE CARD PER SERIES -------------------------------------------------
  // "Latest Episode Releases" must not be flooded by a single show: before this,
  // a mass/individual run put EP 7, EP 6, EP 5 … of the same donghua side by side
  // and pushed every other series off the page. Keep the HIGHEST episode number of
  // each series, ordered by that series' newest upload.
  const bestBySeries = new Map();
  const newestTimeBySeries = new Map();
  const epRank = (ep) => Number(ep.season || 1) * 100000 + Number(ep.number || 0);
  for (const item of list) {
    const key = item.seriesSlug;
    const previous = bestBySeries.get(key);
    if (!previous || epRank(item) > epRank(previous)) bestBySeries.set(key, item);
    const previousTime = newestTimeBySeries.get(key);
    if (previousTime === undefined || item._sortTime > previousTime) {
      newestTimeBySeries.set(key, item._sortTime);
    }
  }

  const perSeries = Array.from(bestBySeries.values()).sort((a, b) => {
    const timeDiff = newestTimeBySeries.get(b.seriesSlug) - newestTimeBySeries.get(a.seriesSlug);
    if (timeDiff !== 0) return timeDiff;
    return epRank(b) - epRank(a);
  });

  return perSeries.map(({ _sortTime, _ageRank, ...rest }) => rest);
}

export async function getAllMovies(providedCatalog = null) {
  const all = providedCatalog || (await getSeriesCatalog());
  return all.filter((item) => item.contentType === "movie" || item.type === "Movie");
}
