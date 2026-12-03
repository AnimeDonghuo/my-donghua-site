import Link from "next/link";
import {
  getSeriesCatalog,
  getLatestEpisodes,
  getAllMovies,
  getNewestEpisodeOfSeries,
  getSeriesTotalViews,
} from "@/data/catalog";
import { matchCatalogItems } from "@/lib/search-match";
import { getPublicSiteConfig } from "@/lib/site-config";
import { buildPageMetadata } from "@/lib/seo";
import FeaturedCarousel from "@/components/FeaturedCarousel";
import LiveReleaseBadge from "@/components/LiveReleaseBadge";

export const dynamic = "force-dynamic";

/**
 * Google-optimized home metadata. Filtered/search views get `noindex` so Google
 * only ever ranks the canonical homepage instead of thousands of `?q=` duplicates.
 */
export async function generateMetadata({ searchParams }) {
  const params = await searchParams;
  const hasFilter = Boolean(params?.q || params?.status || params?.genre || params?.year);
  const site = await getPublicSiteConfig();
  const currentYear = new Date().getFullYear();

  const base = await buildPageMetadata({
    title: `Watch Chinese Donghua Online Free in 4K HD — ${site.siteName} ${currentYear}`,
    description:
      site.description ||
      `Stream and download the latest Chinese 3D & 2D Donghua anime with English subtitles in 4K Ultra HD on ${site.siteName}. New episodes added daily.`,
    path: "/",
    images: ["/icon.svg"],
    keywords: [
      "watch donghua online",
      "donghua english sub",
      "chinese anime 4K",
      `donghua ${currentYear}`,
      "battle through the heavens",
      "perfect world donghua",
      "donghua download",
    ],
    noIndex: hasFilter,
  });

  return {
    ...base,
    title: {
      absolute: `Watch Chinese Donghua Online Free in 4K HD — ${site.siteName} ${currentYear}`,
    },
  };
}

export default async function HomePage({ searchParams }) {
  const params = await searchParams;
  const rawQuery = (params?.q || "").trim();
  const query = rawQuery.toLowerCase();
  const statusFilter = params?.status || "";
  const genreFilter = params?.genre || "";
  const yearFilter = params?.year || "";

  // Fetch real data from MongoDB or catalog fallback + site branding in parallel
  const [allCatalog, siteConfig] = await Promise.all([
    getSeriesCatalog(),
    getPublicSiteConfig(),
  ]);
  const latestEpisodes = await getLatestEpisodes(allCatalog);
  const allMovies = await getAllMovies(allCatalog);

  // Distinct genres and years for filters
  const allGenres = Array.from(
    new Set(allCatalog.flatMap((s) => s.genres || []))
  ).filter(Boolean);

  // Distinct genres and auto-updating calendar years for filters:
  // Automatically includes the live current year (`new Date().getFullYear()` — so the
  // instant the calendar turns to 2027, 2028, 2029..., that year appears automatically
  // with zero code edits!) plus the previous 4 rolling years AND any years in the DB.
  const currentYear = new Date().getFullYear();
  const rollingYears = Array.from({ length: 5 }, (_, idx) => currentYear - idx);
  const catalogYears = allCatalog
    .map((s) => Number(s.releaseYear))
    .filter((y) => Number.isFinite(y) && y > 1990);
  const allYears = Array.from(new Set([...rollingYears, ...catalogYears])).sort(
    (a, b) => b - a
  );

  // Filter series based on user query/filters
  const queryMatched = rawQuery ? matchCatalogItems(allCatalog, rawQuery) : allCatalog;
  const filteredItems = queryMatched.filter((item) => {
    const matchStatus = !statusFilter || item.status === statusFilter;
    const matchGenre = !genreFilter || (item.genres && item.genres.includes(genreFilter));
    const matchYear = !yearFilter || String(item.releaseYear) === String(yearFilter);

    return matchStatus && matchGenre && matchYear;
  });

  // Build Featured Hero Carousel list:
  // - All items marked `featured` appear first.
  // - If fewer than 2 items are explicitly marked `featured`, fill up to 5 slides
  //   from the catalog so the auto-scrolling hero showcases multiple titles right away.
  // - Pass lightweight slide objects (not full multi-hundred-episode arrays) so
  //   React doesn't serialize huge JSON payloads into the page HTML!
  const explicitFeatured = allCatalog.filter((s) => s.featured);
  let rawFeatured = explicitFeatured;
  if (explicitFeatured.length < 2) {
    const seen = new Set(explicitFeatured.map((s) => s.slug));
    const fillers = allCatalog.filter((s) => !seen.has(s.slug));
    rawFeatured = [...explicitFeatured, ...fillers].slice(0, 5);
  }
  const featuredItems = rawFeatured.map((s) => {
    const isMov = s.contentType === "movie" || s.type === "Movie";
    const latestEp = !isMov ? getNewestEpisodeOfSeries(s) : null;
    return {
      slug: s.slug,
      title: s.title,
      altTitle: s.altTitle || "",
      banner: s.banner || "",
      cover: s.cover || "",
      rating: s.rating || "9.5",
      status: s.status || "",
      contentType: s.contentType || "series",
      type: s.type || "3D Donghua",
      synopsis: s.synopsis || "",
      latestEpisodeNumber: latestEp ? latestEp.number : null,
    };
  });

  // Specific content buckets
  const ongoingList = allCatalog.filter((s) => s.status === "Ongoing" && s.contentType !== "movie" && s.type !== "Movie");
  const completedList = allCatalog.filter((s) => s.status === "Completed");
  const upcomingList = allCatalog.filter((s) => s.status === "Upcoming");
  // Top Ranked Donghua: ranked in REAL TIME by actual viewer watch counts (`getSeriesTotalViews`),
  // with rating & episode count only as tie-breakers when two titles have identical views!
  const popularList = [...allCatalog]
    .sort((a, b) => {
      const viewsDiff = getSeriesTotalViews(b) - getSeriesTotalViews(a);
      if (viewsDiff !== 0) return viewsDiff;
      const ratingDiff = Number(b.rating || 0) - Number(a.rating || 0);
      if (ratingDiff !== 0) return ratingDiff;
      return (b.episodes?.length || 0) - (a.episodes?.length || 0);
    })
    .slice(0, 8);

  const hasFilter = Boolean(query || statusFilter || genreFilter || yearFilter);

  return (
    <div className="space-y-10">
      {/* 1. AUTO-SCROLLING FEATURED HERO CAROUSEL (Shown when no active search) */}
      {!hasFilter && featuredItems.length > 0 && (
        <FeaturedCarousel items={featuredItems} />
      )}

      {/* 2. GENRE & YEAR FILTER BAR */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-950 p-4 shadow-lg space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-orange-400">
            Filters &amp; Categories
          </span>
          {hasFilter && (
            <Link
              href="/"
              className="text-xs font-bold text-zinc-400 hover:text-white transition"
            >
              ✕ Clear All Filters
            </Link>
          )}
        </div>

        {/* Genres scrollable pills */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1 text-xs">
          <Link
            href="/"
            className={`whitespace-nowrap rounded-lg px-3 py-1.5 font-bold transition ${
              !genreFilter
                ? "bg-orange-600 text-white shadow-sm"
                : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            }`}
          >
            All Genres
          </Link>
          {["Action", "Cultivation", "Fantasy", "Martial Arts", "Sci-Fi", "Adventure", "Supernatural"].map((g) => (
            <Link
              key={g}
              href={`/?genre=${encodeURIComponent(g)}${statusFilter ? `&status=${statusFilter}` : ""}`}
              className={`whitespace-nowrap rounded-lg px-3 py-1.5 font-semibold transition ${
                genreFilter === g
                  ? "bg-orange-600 text-white shadow-sm"
                  : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
            >
              {g}
            </Link>
          ))}
        </div>

        {/* Status & Year sub-pills */}
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-zinc-800/60 text-[11px]">
          <span className="text-zinc-500 font-bold uppercase">Status:</span>
          {["", "Ongoing", "Completed", "Upcoming"].map((st) => (
            <Link
              key={st}
              href={`/?status=${st}${genreFilter ? `&genre=${genreFilter}` : ""}`}
              className={`rounded-md px-2 py-0.5 transition ${
                statusFilter === st
                  ? "bg-orange-600/20 text-orange-400 font-bold border border-orange-600/40"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              {st || "All"}
            </Link>
          ))}

          <span className="ml-3 text-zinc-500 font-bold uppercase">Year:</span>
          <Link
            href={`/${
              [
                statusFilter ? `status=${encodeURIComponent(statusFilter)}` : "",
                genreFilter ? `genre=${encodeURIComponent(genreFilter)}` : "",
              ]
                .filter(Boolean)
                .join("&")
                .replace(/^(.+)$/, "?$1")
            }`}
            className={`rounded-md px-2 py-0.5 transition ${
              !yearFilter
                ? "bg-orange-600/20 text-orange-400 font-bold border border-orange-600/40"
                : "text-zinc-400 hover:text-white"
            }`}
          >
            All
          </Link>
          {allYears.slice(0, 6).map((yr) => (
            <Link
              key={yr}
              href={`/?year=${yr}${statusFilter ? `&status=${encodeURIComponent(statusFilter)}` : ""}${
                genreFilter ? `&genre=${encodeURIComponent(genreFilter)}` : ""
              }`}
              className={`rounded-md px-2 py-0.5 transition ${
                yearFilter === String(yr)
                  ? "bg-orange-600/20 text-orange-400 font-bold border border-orange-600/40"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              {yr}
            </Link>
          ))}
        </div>
      </section>

      {/* 3. SEARCH OR FILTERED RESULTS VIEW */}
      {hasFilter ? (
        <section className="space-y-4">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
            <h2 className="text-lg font-black uppercase tracking-tight text-white">
              {query ? `Search Results: "${query}"` : "Filtered Donghua"}{" "}
              <span className="text-sm font-normal text-zinc-400">({filteredItems.length} found)</span>
            </h2>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {filteredItems.map((item) => (
              <ContentCard
                key={item.slug}
                item={item}
                hideEpisodeBadge={item.status === "Ongoing"}
              />
            ))}
          </div>

          {filteredItems.length === 0 && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-12 text-center text-zinc-400">
              <p className="text-base font-bold text-white mb-1">No Donghua found</p>
              <p className="text-xs">Try different search keywords or remove the genre filter.</p>
              <Link href="/" className="mt-4 inline-block rounded-lg bg-orange-600 px-4 py-2 text-xs font-bold text-white">
                View All Releases
              </Link>
            </div>
          )}
        </section>
      ) : (
        /* NORMAL BROWSE SECTIONS (Real database data) */
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-4">
          {/* Main 3-column feed */}
          <div className="space-y-12 lg:col-span-3">
            {/* A. LATEST RELEASES / RECENT EPISODES */}
            {latestEpisodes.length > 0 && (
              <section className="space-y-4">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-orange-600 text-xs font-black text-white">
                      ⚡
                    </span>
                    <h2 className="text-lg font-black uppercase tracking-tight text-white">
                      Latest Episode Releases
                    </h2>
                  </div>
                  <span className="text-xs text-zinc-500">Auto-updated</span>
                </div>

                <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4">
                  {latestEpisodes.slice(0, 8).map((ep) => (
                    <Link
                      key={`${ep.seriesSlug}-${ep.number}`}
                      href={`/watch/${ep.seriesSlug}/${ep.number}`}
                      className="group overflow-hidden rounded-2xl border border-zinc-800/80 bg-zinc-950 shadow-md transition duration-300 hover:border-orange-500/80 hover:-translate-y-1"
                    >
                      <div className="relative aspect-[3/4] overflow-hidden bg-zinc-900">
                        <img
                          src={ep.cover || "https://placehold.co/300x400/1a1a1a/orange?text=Poster"}
                          alt={ep.seriesTitle}
                          className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                          loading="lazy"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-transparent to-transparent opacity-60" />

                        <span className="absolute top-2 left-2 rounded-md bg-zinc-950/90 px-1.5 py-0.5 text-[10px] font-bold text-orange-400 border border-orange-500/30">
                          {ep.quality || "4K"}
                        </span>

                        <span className="absolute bottom-2 right-2 rounded-lg bg-gradient-to-r from-orange-600 to-red-600 px-2 py-0.5 text-xs font-black text-white shadow-md">
                          EP {ep.number}
                        </span>
                      </div>

                      <div className="p-3">
                        <h3 className="truncate text-xs sm:text-sm font-bold text-white group-hover:text-orange-400 transition" title={ep.seriesTitle}>
                          {ep.seriesTitle}
                        </h3>
                        <p className="mt-1 flex items-center justify-between text-[11px] text-zinc-400">
                          <span>{ep.subtitle || "English"} Sub</span>
                          {/* Pass only what the badge needs — never the full episode
                              object, whose `servers[].embedUrl` would be serialized
                              into the public RSC payload. */}
                          <LiveReleaseBadge
                            ep={{ releasedAt: ep.releasedAt, addedAt: ep.addedAt }}
                            seriesDate={ep._seriesDate}
                            fallback="Recent"
                          />
                        </p>
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            {/* B. ONGOING DONGHUA */}
            {ongoingList.length > 0 && (
              <section className="space-y-4">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-orange-600 text-xs font-black text-white">
                      🔥
                    </span>
                    <h2 className="text-lg font-black uppercase tracking-tight text-white">
                      Ongoing Donghua Series
                    </h2>
                  </div>
                  <Link href="/?status=Ongoing" className="text-xs font-bold text-orange-400 hover:underline">
                    View All →
                  </Link>
                </div>

                <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4">
                  {ongoingList.slice(0, 8).map((item) => (
                    <ContentCard key={item.slug} item={item} hideEpisodeBadge />
                  ))}
                </div>
              </section>
            )}

            {/* C. DONGHUA MOVIES */}
            {allMovies.length > 0 && (
              <section className="space-y-4">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-red-600 text-xs font-black text-white">
                      🎬
                    </span>
                    <h2 className="text-lg font-black uppercase tracking-tight text-white">
                      Featured Donghua Movies
                    </h2>
                  </div>
                  <Link href="/movies" className="text-xs font-bold text-orange-400 hover:underline">
                    All Movies →
                  </Link>
                </div>

                <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4">
                  {allMovies.slice(0, 4).map((item) => (
                    <ContentCard key={item.slug} item={item} />
                  ))}
                </div>
              </section>
            )}

            {/* D. COMPLETED DONGHUA */}
            {completedList.length > 0 && (
              <section className="space-y-4">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-blue-600 text-xs font-black text-white">
                      ✅
                    </span>
                    <h2 className="text-lg font-black uppercase tracking-tight text-white">
                      Completed Masterpieces
                    </h2>
                  </div>
                  <Link href="/?status=Completed" className="text-xs font-bold text-orange-400 hover:underline">
                    View All →
                  </Link>
                </div>

                <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4">
                  {completedList.slice(0, 4).map((item) => (
                    <ContentCard key={item.slug} item={item} />
                  ))}
                </div>
              </section>
            )}

            {/* E. UPCOMING DONGHUA */}
            {upcomingList.length > 0 && (
              <section className="space-y-4">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-purple-600 text-xs font-black text-white">
                      🔮
                    </span>
                    <h2 className="text-lg font-black uppercase tracking-tight text-white">
                      Upcoming Releases
                    </h2>
                  </div>
                  <Link href="/?status=Upcoming" className="text-xs font-bold text-orange-400 hover:underline">
                    View All →
                  </Link>
                </div>

                <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4">
                  {upcomingList.slice(0, 4).map((item) => (
                    <ContentCard key={item.slug} item={item} />
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* Sidebar / Popular Donghua */}
          <aside className="space-y-6">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-xl">
              <div className="flex items-center justify-between border-b border-zinc-800 pb-3 mb-4">
                <h3 className="text-xs font-black uppercase tracking-wider text-orange-400">
                  🏆 Top Ranked Donghua
                </h3>
                <span className="flex items-center gap-1 text-[10px] text-emerald-400 font-bold">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  MOST VIEWED
                </span>
              </div>

              <div className="space-y-3">
                {popularList.map((item, idx) => (
                  <Link
                    key={item.slug}
                    href={`/series/${item.slug}`}
                    className="group flex items-center gap-3 rounded-xl p-2 transition hover:bg-zinc-900"
                  >
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-xs font-black ${
                        idx === 0
                          ? "bg-amber-500 text-zinc-950 shadow"
                          : idx === 1
                          ? "bg-zinc-300 text-zinc-950"
                          : idx === 2
                          ? "bg-amber-700 text-white"
                          : "bg-zinc-800 text-zinc-400"
                      }`}
                    >
                      {idx + 1}
                    </span>

                    <img
                      src={item.cover || "https://placehold.co/80x110/1a1a1a/orange?text=Poster"}
                      alt={item.title}
                      className="h-14 w-10 shrink-0 rounded-lg object-cover bg-zinc-900 border border-zinc-800"
                      loading="lazy"
                    />

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-bold text-white group-hover:text-orange-400 transition">
                        {item.title}
                      </p>
                      <p className="text-[11px] text-zinc-400 mt-0.5">
                        ★ {item.rating || "9.0"} · {item.releaseYear || new Date().getFullYear()}
                      </p>
                      <p className="text-[10px] text-zinc-500">
                        {item.contentType === "movie" || item.type === "Movie"
                          ? "Movie"
                          : formatSubtitleBadge(item.subtitle)}
                      </p>
                    </div>
                  </Link>
                ))}
              </div>
            </div>

            {/* Telegram Community Card */}
            {(siteConfig.telegramChannelUrl || siteConfig.telegramBotUrl) && (
              <div className="rounded-2xl border border-blue-900/60 bg-gradient-to-br from-zinc-950 via-zinc-950 to-blue-950/40 p-5 shadow-xl space-y-3">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-600 text-sm font-bold text-white shadow-md shadow-blue-600/30">
                    ✈
                  </span>
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-white">
                      {siteConfig.resolvedTelegramCardTitle}
                    </h4>
                    <p className="text-[11px] text-blue-400 font-semibold">Instant Episode Alerts</p>
                  </div>
                </div>

                <p className="text-xs text-zinc-400 leading-relaxed">
                  Join our official channel to get release alerts, updates, and community discussions.
                </p>

                {siteConfig.telegramChannelUrl && (
                  <a
                    href={siteConfig.telegramChannelUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block text-center rounded-xl bg-blue-600 py-2.5 text-xs font-bold text-white shadow-lg shadow-blue-600/30 hover:bg-blue-500 transition"
                  >
                    Join Channel Now →
                  </a>
                )}

                {siteConfig.telegramBotUrl && (
                  <a
                    href={siteConfig.telegramBotUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block text-center rounded-xl border border-sky-700/60 bg-sky-950/40 py-2 text-xs font-bold text-sky-300 hover:bg-sky-900/40 transition"
                  >
                    🤖 Open Telegram Bot →
                  </a>
                )}
              </div>
            )}

            {/* Android APK Banner */}
            {siteConfig.apkDownloadUrl && (
              <div className="rounded-2xl border border-orange-950/80 bg-gradient-to-br from-zinc-950 via-zinc-950 to-orange-950/30 p-5 shadow-xl space-y-3">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-tr from-orange-600 to-red-600 text-sm font-bold text-white shadow-md shadow-orange-600/30">
                    📱
                  </span>
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-white">
                      Official Android App
                    </h4>
                    <p className="text-[11px] text-orange-400 font-semibold">TWA / Signed APK</p>
                  </div>
                </div>

                <p className="text-xs text-zinc-400 leading-relaxed">
                  Enjoy ad-free streaming, picture-in-picture mini player, and smooth mobile playback on your Android device.
                </p>

                <Link
                  href={siteConfig.apkDownloadUrl}
                  className="block text-center rounded-xl bg-orange-600 py-2.5 text-xs font-bold text-white shadow-lg shadow-orange-600/30 hover:bg-orange-500 transition"
                >
                  Download App →
                </Link>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

/**
 * Standard Reusable Content Card (Requirement 3)
 * Shows: Poster, Title, Release year, Ongoing/completed/upcoming status,
 * Episode count or latest episode, Rating, Content type.
 */
function formatSubtitleBadge(subtitle) {
  const raw = String(subtitle || "English").trim();
  const lower = raw.toLowerCase();
  if (!raw || lower === "english" || lower === "eng") return "Eng Sub";
  if (lower === "indonesian" || lower === "indo") return "Indo Sub";
  if (lower === "both" || lower.includes("&") || (lower.includes("eng") && lower.includes("indo"))) {
    return "Eng & Indo Sub";
  }
  return /\bsub\b/i.test(raw) ? raw : `${raw} Sub`;
}

function ContentCard({ item, hideEpisodeBadge = false }) {
  const isMovie = item.contentType === "movie" || item.type === "Movie";
  const epCount = (item.episodes || []).length;
  const subBadge = formatSubtitleBadge(item.subtitle);

  return (
    <Link
      href={`/series/${item.slug}`}
      className="group overflow-hidden rounded-2xl border border-zinc-800/80 bg-zinc-950 shadow-md transition duration-300 hover:border-orange-500/80 hover:-translate-y-1"
    >
      <div className="relative aspect-[3/4] overflow-hidden bg-zinc-900">
        <img
          src={item.cover || "https://placehold.co/300x400/1a1a1a/orange?text=Poster"}
          alt={item.title}
          className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
          loading="lazy"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-transparent to-transparent opacity-60" />

        {/* Rating badge */}
        <span className="absolute top-2 left-2 rounded-md bg-zinc-950/90 border border-zinc-700 px-1.5 py-0.5 text-[10px] font-bold text-amber-400">
          ★ {item.rating || "9.0"}
        </span>

        {/* Content type badge */}
        <span
          className={`absolute top-2 right-2 rounded-md px-1.5 py-0.5 text-[9px] font-bold uppercase shadow-sm ${
            isMovie ? "bg-red-600 text-white" : "bg-orange-600 text-white"
          }`}
        >
          {isMovie ? "Movie" : "3D"}
        </span>

        {/* Status badge */}
        <span className="absolute bottom-2 left-2 rounded-md bg-zinc-950/90 border border-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300">
          {item.status}
        </span>

        {/* Subtitle badge (e.g. "Eng Sub" / "Indo Sub" / "Eng & Indo Sub") instead of episode number on Ongoing cards */}
        {hideEpisodeBadge ? (
          <span className="absolute bottom-2 right-2 rounded-md bg-orange-600/90 px-1.5 py-0.5 text-[10px] font-bold text-white shadow-sm">
            {subBadge}
          </span>
        ) : isMovie && epCount > 1 ? (
          <span className="absolute bottom-2 right-2 rounded-md bg-orange-600/90 px-1.5 py-0.5 text-[10px] font-bold text-white">
            {epCount} Parts
          </span>
        ) : (
          !isMovie &&
          epCount > 0 && (
            <span className="absolute bottom-2 right-2 rounded-md bg-orange-600/90 px-1.5 py-0.5 text-[10px] font-bold text-white">
              {epCount} eps
            </span>
          )
        )}
      </div>

      <div className="p-3">
        <h3 className="truncate text-xs sm:text-sm font-bold text-white group-hover:text-orange-400 transition" title={item.title}>
          {item.title}
        </h3>
        <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-400">
          <span>{item.releaseYear || new Date().getFullYear()}</span>
          <span className="truncate max-w-[85px]">{(item.genres || []).slice(0, 1).join("")}</span>
        </div>
      </div>
    </Link>
  );
}
