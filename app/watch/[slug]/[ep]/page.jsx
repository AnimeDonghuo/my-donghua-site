import Link from "next/link";
import { notFound } from "next/navigation";
import { getSeriesBySlug, getSeriesCatalog } from "@/data/catalog";
import { resolveServerList } from "@/lib/player-resolver";
import { getPublicSiteConfig } from "@/lib/site-config";
import VideoPlayer from "@/components/VideoPlayer";
import DownloadPanel from "@/components/DownloadPanel";
import EpisodeEngagement, { EpisodeStatsBar } from "@/components/EpisodeEngagement";
import LiveReleaseBadge from "@/components/LiveReleaseBadge";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }) {
  const { slug, ep } = await params;
  const [series, siteConfig] = await Promise.all([
    getSeriesBySlug(slug),
    getPublicSiteConfig(),
  ]);
  const siteName = siteConfig.siteName || "Anime Donghuo";
  if (!series) return { title: `Episode Not Found — ${siteName}` };
  const epNum = Number(ep);
  return {
    title: `Watch ${series.title} Episode ${epNum} 4K — ${siteName}`,
    description: `Stream or download ${series.title} Episode ${epNum} in 4K Ultra HD with English subtitles on ${siteName}.`,
  };
}

export default async function WatchPage({ params }) {
  const { slug, ep } = await params;
  const epNumber = Number(ep);
  // Fetch target series + cached browse catalog + site branding in parallel
  const [series, allCatalog, siteConfig] = await Promise.all([
    getSeriesBySlug(slug),
    getSeriesCatalog(),
    getPublicSiteConfig(),
  ]);
  if (!series) return notFound();

  const isMovie = series.contentType === "movie" || series.type === "Movie";

  // Locate the episode (or default to movie servers if movie)
  let episode = (series.episodes || []).find((e) => e.number === epNumber);

  // If it's a movie, prefer movie-level streamingServers with seamless fallback to
  // any episode that holds servers (e.g. if converted from a series/special like Ep 504)
  if (isMovie) {
    const epsWithServers = [...(series.episodes || [])]
      .reverse()
      .find((e) => Array.isArray(e?.servers) && e.servers.length > 0);
    const fallbackEp = episode || epsWithServers || series.episodes?.[series.episodes.length - 1] || null;
    const movieServers =
      series.streamingServers && series.streamingServers.length > 0
        ? series.streamingServers
        : fallbackEp?.servers || [];
    const movieDownloads =
      series.downloadServers && series.downloadServers.length > 0
        ? series.downloadServers
        : fallbackEp?.downloadServers || [];
    episode = {
      number: 1,
      season: 1,
      title: series.title,
      releasedAt: String(series.releaseYear || new Date().getFullYear()),
      subtitle: series.subtitle || fallbackEp?.subtitle || "English",
      quality: series.quality || fallbackEp?.quality || "4K",
      views: Number(series.views || 0),
      servers: movieServers,
      downloadServers: movieDownloads,
    };
  }

  if (!episode) return notFound();

  // Instant non-blocking normalization for WatchPage SSR:
  // - Non-Dailymotion hosts (YouTube, Vimeo, OK.ru, MP4, etc.) pass through untouched.
  // - Dailymotion links (both new & ALL already-uploaded DB links!) resolve in 0ms
  //   (`deadlineMs: 0` uses memory/DB cache or clean geo URL) because VideoPlayer
  //   automatically plays them via Proxy Direct HLS (`/api/player/dm-stream`),
  //   eliminating both SSR wait AND Dailymotion iframe "forbidden" errors!
  const playerServers = await resolveServerList(episode.servers, { deadlineMs: 0 });

  // Find previous and next episodes
  const sortedEpisodes = [...(series.episodes || [])].sort((a, b) => a.number - b.number);
  const currentIndex = sortedEpisodes.findIndex((e) => e.number === epNumber);
  const prevEp = currentIndex > 0 ? sortedEpisodes[currentIndex - 1] : null;
  const nextEp = currentIndex >= 0 && currentIndex < sortedEpisodes.length - 1 ? sortedEpisodes[currentIndex + 1] : null;

  // Related recommendations
  const related = allCatalog.filter((s) => s.slug !== series.slug).slice(0, 6);

  // Download servers: ONLY real download servers entered by admin (never inject fake 4K links!)
  const downloadServers =
    episode.downloadServers && episode.downloadServers.length > 0
      ? episode.downloadServers
      : Array.isArray(series.downloadServers)
      ? series.downloadServers
      : [];

  return (
    <div className="space-y-8">
      {/* Breadcrumb Navigation */}
      <nav className="flex flex-wrap items-center gap-2 text-xs font-semibold text-zinc-400">
        <Link href="/" className="hover:text-white transition">Home</Link>
        <span>/</span>
        <Link href={isMovie ? "/movies" : `/series/${series.slug}`} className="hover:text-white transition">
          {series.title}
        </Link>
        <span>/</span>
        <span className="text-orange-400 font-bold">
          {isMovie ? "Movie" : `Episode ${episode.number}`}
        </span>
      </nav>

      {/* Main Title & Episode Banner */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between border-b border-zinc-800/80 pb-3.5">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-black text-white sm:text-2xl break-words">
            {series.title} {isMovie ? "[Movie]" : `— Episode ${episode.number}`}
          </h1>
          {episode.title && episode.title !== `Episode ${episode.number}` && (
            <p className="text-xs font-semibold text-orange-400 mt-0.5">
              {episode.title}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs shrink-0">
          <EpisodeStatsBar
            slug={series.slug}
            episodeNumber={episode.number}
            initialViews={Number(episode.views || (isMovie ? series.views : 0) || 0)}
            initialSeriesViews={Number(series.views || 0)}
            isMovie={isMovie}
          />
          {!isMovie && (
            <span className="rounded-md bg-zinc-900 border border-zinc-700 px-2.5 py-1 text-zinc-400">
              🕒{" "}
              <LiveReleaseBadge
                ep={episode}
                seriesDate={series.updatedAt || series.createdAt}
                fallback="Recent"
              />
            </span>
          )}
          <span className="rounded-md bg-zinc-900 border border-zinc-700 px-2.5 py-1 text-orange-400 font-bold">
            {episode.quality || "4K Ultra HD"}
          </span>
          <span className="rounded-md bg-zinc-900 border border-zinc-700 px-2.5 py-1 text-zinc-300">
            Sub: {episode.subtitle || series.subtitle || "English"}
          </span>
        </div>
      </div>

      {/* 1. VIDEO PLAYER (Multi-server, interactive controls, share, report) */}
      <VideoPlayer
        servers={playerServers}
        title={series.title}
        episodeNumber={episode.number}
        slug={series.slug}
        siteName={siteConfig.siteName}
        nextEpUrl={nextEp ? `/watch/${series.slug}/${nextEp.number}` : null}
        prevEpUrl={prevEp ? `/watch/${series.slug}/${prevEp.number}` : null}
      />

      {/* 2. EPISODE NAVIGATION TOOLBAR */}
      <div className="flex items-center justify-between rounded-2xl border border-zinc-800 bg-zinc-950 p-4 shadow-lg">
        {prevEp ? (
          <Link
            href={`/watch/${series.slug}/${prevEp.number}`}
            className="flex items-center gap-2 rounded-xl bg-zinc-900 border border-zinc-800 px-4 py-2.5 text-xs font-bold text-zinc-200 hover:bg-zinc-800 transition"
          >
            <span>←</span>
            <span>Episode {prevEp.number}</span>
          </Link>
        ) : (
          <span className="rounded-xl bg-zinc-900/40 px-4 py-2.5 text-xs font-bold text-zinc-600 cursor-not-allowed">
            ← First Episode
          </span>
        )}

        <Link
          href={`/series/${series.slug}`}
          className="rounded-xl border border-orange-600/40 bg-orange-950/30 px-5 py-2.5 text-xs font-bold text-orange-400 hover:bg-orange-900/50 transition"
        >
          ☰ All Episodes
        </Link>

        {nextEp ? (
          <Link
            href={`/watch/${series.slug}/${nextEp.number}`}
            className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-orange-600 to-red-600 px-5 py-2.5 text-xs font-bold text-white shadow-lg shadow-orange-600/30 hover:from-orange-500 hover:to-red-500 transition"
          >
            <span>Episode {nextEp.number}</span>
            <span>→</span>
          </Link>
        ) : (
          <span className="rounded-xl bg-zinc-900/40 px-4 py-2.5 text-xs font-bold text-zinc-600 cursor-not-allowed">
            Latest Episode →
          </span>
        )}
      </div>

      {/* 3. PROMINENT DOWNLOAD PANEL (Only rendered when real download links exist) */}
      <DownloadPanel
        title={series.title}
        season={episode.season || series.totalSeasons || 1}
        episodeNumber={episode.number}
        subtitle={episode.subtitle || series.subtitle || "English"}
        downloadServers={downloadServers}
        contentType={isMovie ? "movie" : "series"}
        siteName={siteConfig.siteName}
        telegramChannelUrl={siteConfig.telegramChannelUrl}
        apkDownloadUrl={siteConfig.apkDownloadUrl}
      />

      {/* 4. EPISODE SELECTOR GRID (Newest -> Oldest for fast jumping to latest) */}
      {!isMovie && sortedEpisodes.length > 0 && (
        <section className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6 shadow-xl space-y-4">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
            <h2 className="text-sm font-bold uppercase tracking-wider text-orange-400">
              Episode Selector ({sortedEpisodes.length})
            </h2>
            <span className="text-xs text-zinc-500">Currently Watching: Ep {episode.number}</span>
          </div>

          <div className="flex flex-wrap gap-2">
            {[...sortedEpisodes].reverse().map((item) => {
              const isCurrent = item.number === epNumber;
              return (
                <Link
                  key={item.number}
                  href={`/watch/${series.slug}/${item.number}`}
                  className={`rounded-xl px-3.5 py-2 text-xs font-black transition ${
                    isCurrent
                      ? "bg-gradient-to-r from-orange-600 to-red-600 text-white shadow-lg shadow-orange-600/30"
                      : "border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-orange-500 hover:text-white"
                  }`}
                >
                  {item.number}
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* 5. SERIES SYNOPSIS & INFO */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6 shadow-xl space-y-3">
        <h3 className="text-sm font-bold uppercase tracking-wider text-orange-400">
          About {series.title}
        </h3>
        <p className="text-xs sm:text-sm leading-relaxed text-zinc-300">
          {series.synopsis}
        </p>
        <div className="flex flex-wrap gap-2 pt-2">
          {(series.genres || []).map((g) => (
            <span key={g} className="rounded-md bg-zinc-900 border border-zinc-800 px-2.5 py-1 text-[11px] text-zinc-400">
              {g}
            </span>
          ))}
        </div>
      </div>

      {/* 6. PUBLIC EPISODE COMMENTS (Admin-only Delete Moderation) */}
      <EpisodeEngagement
        slug={series.slug}
        seriesTitle={series.title}
        episodeNumber={episode.number}
        isMovie={isMovie}
      />

      {/* 7. RECOMMENDED DONGHUA */}
      {related.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
            <h2 className="text-base font-black uppercase tracking-tight text-white">
              More Popular Donghua
            </h2>
            <Link href="/" className="text-xs font-bold text-orange-400 hover:underline">
              View All Releases →
            </Link>
          </div>

          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-6">
            {related.map((item) => (
              <Link
                key={item.slug}
                href={`/series/${item.slug}`}
                className="group overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 transition hover:border-orange-500 shadow-md"
              >
                <div className="relative aspect-[3/4] overflow-hidden bg-zinc-900">
                  <img
                    src={item.cover}
                    alt={item.title}
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    loading="lazy"
                  />
                  <span className="absolute bottom-2 left-2 rounded bg-zinc-950/90 px-1.5 py-0.5 text-[10px] font-bold text-orange-400">
                    ★ {item.rating || "9.0"}
                  </span>
                </div>
                <div className="p-2.5">
                  <h3 className="truncate text-xs font-bold text-white group-hover:text-orange-400 transition">
                    {item.title}
                  </h3>
                  <p className="text-[10px] text-zinc-500 mt-0.5">{item.status}</p>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
