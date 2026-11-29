import { connectDB } from "../lib/db.js";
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

async function fetchCatalogFromDB(filter = {}) {
  const conn = await connectDB();
  if (!conn) return null;
  const query = { published: { $ne: false }, ...filter };
  const docs = await Series.find(query, BROWSE_PROJECTION)
    .sort({ updatedAt: -1 })
    .lean();
  return (docs || []).map(({ _id, __v, ...x }) => x);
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
  return SERIES_CATALOG;
}

async function fetchSeriesBySlugFromDB(slug) {
  const conn = await connectDB();
  if (!conn) return undefined; // undefined = no DB configured
  const doc = await Series.findOne({ slug, published: { $ne: false } }).lean();
  if (!doc) return null;
  const { _id, __v, ...cleaned } = doc;
  return cleaned;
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
      // Bound slugCache size
      if (slugCache.size >= 200) {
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
  return SERIES_CATALOG.find((s) => s.slug === slug) || null;
}

export async function getLatestEpisodes(providedCatalog = null) {
  const all = providedCatalog || (await getSeriesCatalog());
  const list = [];
  all.forEach((series, seriesIdx) => {
    if (series.contentType === "movie" || series.type === "Movie") return;
    const seriesTime =
      series.updatedAt || series.createdAt
        ? new Date(series.updatedAt || series.createdAt).getTime()
        : (all.length - seriesIdx) * 1_000_000_000;

    (series.episodes || []).forEach((ep) => {
      const epOrderOffset = Number(ep.season || 1) * 100000 + Number(ep.number || 0);
      const sortTime = ep.addedAt
        ? new Date(ep.addedAt).getTime()
        : seriesTime + epOrderOffset;

      list.push({
        seriesSlug: series.slug,
        seriesTitle: series.title,
        cover: series.cover,
        type: series.type,
        status: series.status,
        ...ep,
        _sortTime: sortTime,
      });
    });
  });

  // Sort strictly NEWEST to OLDEST
  list.sort((a, b) => {
    if (b._sortTime !== a._sortTime) return b._sortTime - a._sortTime;
    const seasonDiff = Number(b.season || 1) - Number(a.season || 1);
    if (seasonDiff !== 0) return seasonDiff;
    return Number(b.number || 0) - Number(a.number || 0);
  });

  return list.map(({ _sortTime, ...rest }) => rest);
}

export async function getAllMovies(providedCatalog = null) {
  const all = providedCatalog || (await getSeriesCatalog());
  return all.filter((item) => item.contentType === "movie" || item.type === "Movie");
}
