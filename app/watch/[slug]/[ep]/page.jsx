import Link from "next/link";
import EpisodeSelectorChips from "@/components/EpisodeSelectorChips";
import { notFound } from "next/navigation";
import { getSeriesBySlug, getSeriesCatalog } from "@/data/catalog";
import { resolveServerList } from "@/lib/player-resolver";
import { getPublicSiteConfig } from "@/lib/site-config";
import { sealPayloadForClient } from "@/lib/payload-seal";
import { absoluteUrl, breadcrumbJsonLd, buildPageMetadata, getSiteOrigin } from "@/lib/seo";
import VideoPlayer from "@/components/VideoPlayer";
import DownloadPanel from "@/components/DownloadPanel";
import EpisodeEngagement, { EpisodeStatsBar } from "@/components/EpisodeEngagement";
import LiveReleaseBadge from "@/components/LiveReleaseBadge";

export const dynamic = "force-dynamic";

/**
 * Some sources (Anime4i) publish ONE page for a BLOCK of episodes — "Episode
 * 1-10". Such an entry keeps its real label, so the page never claims to be a
 * single episode that does not exist. Returns "" for a normal episode.
 */
function blockLabelOf(ep) {
  const m = String(ep?.title || "").trim().match(/^episodes?\s+(\d{1,4})\s*[-–~]\s*(\d{1,4})$/i);
  return m ? `Episode ${m[1]}-${m[2]}` : "";
}

export async function generateMetadata({ params }) {
  const { slug, ep } = await params;
  const [series, siteConfig] = await Promise.all([
    getSeriesBySlug(slug),
    getPublicSiteConfig(),
  ]);
  const siteName = siteConfig.siteName || "Anime Donghuo";
  if (!series) return { title: `Episode Not Found — ${siteName}`, robots: { index: false, follow: false } };

  const epNum = Number(ep) || 1;
  const isMovie = series.contentType === "movie" || series.type === "Movie";
  const isMultiPartMovie = isMovie && Array.isArray(series.episodes) && series.episodes.length > 1;
  const foundEp = Array.isArray(series.episodes)
    ? series.episodes.find((e) => Number(e.number) === epNum)
    : null;
  const blockLabel = blockLabelOf(foundEp);
  const epTitle =
    foundEp?.title && !/^(Episode|Part)\s+\d+$/i.test(foundEp.title) && !blockLabel
      ? foundEp.title
      : "";
  const quality = foundEp?.quality || series.quality || "4K";
  const subtitle = foundEp?.subtitle || series.subtitle || "English";
  const genres = Array.isArray(series.genres) ? series.genres : [];

  const label = isMovie
    ? isMultiPartMovie
      ? `Part ${epNum}`
      : "Full Movie"
    : blockLabel || `Episode ${epNum}`;

  const headline = `${series.title} ${label}${epTitle ? ` — ${epTitle}` : ""}`;

  return buildPageMetadata({
    title: `Watch ${headline} Online in ${quality} HD with ${subtitle} Sub | ${siteName}`,
    description: `Stream or download ${headline} in ${quality} Ultra HD with ${subtitle} subtitles free on ${siteName}. Multiple fast servers, no signup, mobile friendly.`,
    path: `/watch/${series.slug}/${epNum}`,
    type: "video.episode",
    images: [series.banner, series.cover].filter(Boolean),
    keywords: [
      series.title,
      series.altTitle,
      `${series.title} ${label}`,
      `${series.title} ${label} english sub`,
      `watch ${series.title} ${label} online`,
      ...genres,
    ].filter(Boolean),
  });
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
  const sortedEpisodes = [...(series.episodes || [])].sort(
    (a, b) => Number(a.number || 0) - Number(b.number || 0)
  );
  const isMultiPartMovie = isMovie && sortedEpisodes.length > 1;

  // Locate the episode or movie part
  let episode = sortedEpisodes.find((e) => Number(e.number) === epNumber);

  if (isMovie) {
    if (isMultiPartMovie) {
      // Multi-Part Movie (Part 1, Part 2, Part 3...):
      // Match requested part number (`/watch/<slug>/1`, `/watch/<slug>/2`, ...),
      // or gracefully fall back to Part 1 if someone opened `/watch/<slug>/1` before renumbering.
      const matchedPart = episode || (epNumber === 1 ? sortedEpisodes[0] : null);
      if (!matchedPart) return notFound();
      const partServers =
        Array.isArray(matchedPart.servers) && matchedPart.servers.length > 0
          ? matchedPart.servers
          : matchedPart.number === sortedEpisodes[0]?.number &&
            Array.isArray(series.streamingServers) &&
            series.streamingServers.length > 0
          ? series.streamingServers
          : [];
      const partDownloads =
        Array.isArray(matchedPart.downloadServers) && matchedPart.downloadServers.length > 0
          ? matchedPart.downloadServers
          : Array.isArray(series.downloadServers)
          ? series.downloadServers
          : [];
      episode = {
        ...matchedPart,
        number: Number(matchedPart.number || 1),
        season: 1,
        title: matchedPart.title || `Part ${matchedPart.number || 1}`,
        releasedAt: matchedPart.releasedAt || String(series.releaseYear || new Date().getFullYear()),
        subtitle: matchedPart.subtitle || series.subtitle || "English",
        quality: matchedPart.quality || series.quality || "4K",
        views: Number(matchedPart.views || series.views || 0),
        servers: partServers,
        downloadServers: partDownloads,
      };
    } else {
      // Single-Part Movie: prefer movie-level `streamingServers` with seamless fallback
      // to `episodes[0]` or any episode that holds servers (100% backward-compatible).
      const epsWithServers = [...sortedEpisodes]
        .reverse()
        .find((e) => Array.isArray(e?.servers) && e.servers.length > 0);
      const fallbackEp =
        episode || epsWithServers || sortedEpisodes[sortedEpisodes.length - 1] || null;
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
  }

  if (!episode) return notFound();

  // A grouped entry ("Episode 1-10") is labelled with its real range everywhere.
  const blockLabel = blockLabelOf(episode);

  // Instant non-blocking normalization for WatchPage SSR:
  // - Non-Dailymotion hosts (YouTube, Vimeo, OK.ru, MP4, etc.) pass through untouched.
  // - Dailymotion links (both new & ALL already-uploaded DB links!) resolve in 0ms
  //   (`deadlineMs: 0` uses memory/DB cache or clean geo URL) because VideoPlayer
  //   automatically plays them via Proxy Direct HLS (`/api/player/dm-stream`),
  //   eliminating both SSR wait AND Dailymotion iframe "forbidden" errors!
  const playerServers = await resolveServerList(episode.servers, { deadlineMs: 0 });

  // Find previous and next episodes (or movie parts when multi-part movie)
  const hasPartOrEpNav = !isMovie || isMultiPartMovie;
  const currentIndex = hasPartOrEpNav
    ? sortedEpisodes.findIndex((e) => Number(e.number) === Number(episode.number))
    : -1;
  const prevEp =
    hasPartOrEpNav && currentIndex > 0 ? sortedEpisodes[currentIndex - 1] : null;
  const nextEp =
    hasPartOrEpNav && currentIndex >= 0 && currentIndex < sortedEpisodes.length - 1
      ? sortedEpisodes[currentIndex + 1]
      : null;

  const unitLabel = isMovie ? "Part" : "Episode";
  const currentPartSubtitle =
    episode.title &&
    episode.title !== `Episode ${episode.number}` &&
    episode.title !== `Part ${episode.number}` &&
    episode.title !== series.title
      ? episode.title
      : "";

  // Related recommendations
  const related = allCatalog.filter((s) => s.slug !== series.slug).slice(0, 6);

  // Download servers: ONLY real download servers entered by admin (never inject fake 4K links!).
  // Empty placeholder rows are dropped and duplicate links are removed, so the
  // Download panel can never appear with nothing (or the same link twice) inside it.
  const dedupeDownloads = (list) => {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const url = String(item?.url || "").trim();
      if (!url) continue;
      const key = `${url.toLowerCase()}::${String(item?.quality || "")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  };

  const episodeDownloads = dedupeDownloads(episode.downloadServers);
  // STRICT: an episode only ever shows links that were added to THAT episode. The
  // series-level downloads belong to a movie, so a series episode never inherits
  // them (mass-batch episodes therefore show no Download panel until you add a
  // link yourself).
  const downloadServers =
    episodeDownloads.length > 0
      ? episodeDownloads
      : isMovie
      ? dedupeDownloads(series.downloadServers)
      : [];

  // Seal player & download server URLs so raw HTML / `view-source:` / JS-disabled scrapers
  // NEVER see plain-text embed or download URLs in the page source!
  const sealedServers = sealPayloadForClient(playerServers);
  const sealedDownloadServers =
    downloadServers.length > 0 ? sealPayloadForClient(downloadServers) : "";

  // ---- Schema.org VideoObject + TVEpisode + BreadcrumbList (Google video rich results) ----
  const origin = getSiteOrigin(siteConfig.siteUrl);
  const canonical = absoluteUrl(`/watch/${series.slug}/${episode.number}`, origin);
  const thumbnail = series.banner || series.cover || `${origin}/icon.svg`;
  const displayTitle = `${series.title} ${
    isMultiPartMovie ? `Part ${episode.number}` : isMovie ? "Full Movie" : `Episode ${episode.number}`
  }${currentPartSubtitle ? ` — ${currentPartSubtitle}` : ""}`;

  const videoJsonLd = {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: displayTitle,
    description: (
      episode.synopsis ||
      series.synopsis ||
      `Watch ${displayTitle} online in ${episode.quality || series.quality || "4K"} HD with ${
        episode.subtitle || "English"
      } subtitles on ${siteConfig.siteName}.`
    ).slice(0, 300),
    thumbnailUrl: [thumbnail],
    uploadDate: new Date(episode.addedAt || series.updatedAt || Date.now()).toISOString(),
    ...(series.updatedAt ? { dateModified: new Date(series.updatedAt).toISOString() } : {}),
    url: canonical,
    embedUrl: canonical,
    isFamilyFriendly: true,
    inLanguage: "en",
    ...(series.genres?.length ? { genre: series.genres } : {}),
    ...(Number(episode.views || series.views || 0) > 0
      ? { interactionStatistic: {
          "@type": "InteractionCounter",
          interactionType: { "@type": "WatchAction" },
          userInteractionCount: Number(episode.views || series.views || 0),
        } }
      : {}),
    publisher: {
      "@type": "Organization",
      name: siteConfig.siteName,
      url: origin,
      logo: { "@type": "ImageObject", url: `${origin}/icon.svg` },
    },
    ...(Number(series.rating) > 0
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: Number(series.rating),
            bestRating: 10,
            worstRating: 1,
            ratingCount: Math.max(12, Number(series.views || 0) || 40),
          },
        }
      : {}),
    partOfSeries: {
      "@type": isMovie ? "Movie" : "TVSeries",
      name: series.title,
      url: absoluteUrl(`/series/${series.slug}`, origin),
    },
    ...(isMovie
      ? {}
      : {
          "@type": "VideoObject",
          episodeNumber: Number(episode.number || 1),
          seasonNumber: Number(episode.season || 1),
        }),
  };

  const episodeJsonLd = isMovie
    ? null
    : {
        "@context": "https://schema.org",
        "@type": "TVEpisode",
        name: displayTitle,
        episodeNumber: Number(episode.number || 1),
        partOfSeason: { "@type": "TVSeason", seasonNumber: Number(episode.season || 1) },
        partOfSeries: {
          "@type": "TVSeries",
          name: series.title,
          url: absoluteUrl(`/series/${series.slug}`, origin),
        },
        url: canonical,
        ...(episode.synopsis ? { description: episode.synopsis } : {}),
        ...(episode.addedAt ? { datePublished: new Date(episode.addedAt).toISOString() } : {}),
      };

  const breadcrumbLd = breadcrumbJsonLd([
    { name: "Home", url: `${origin}/` },
    { name: isMovie ? "Movies" : "Series", url: `${origin}${isMovie ? "/movies" : "/"}` },
    { name: series.title, url: absoluteUrl(`/series/${series.slug}`, origin) },
    { name: isMultiPartMovie ? `Part ${episode.number}` : isMovie ? "Movie" : `Episode ${episode.number}`, url: canonical },
  ]);

  return (
    <div className="space-y-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(videoJsonLd).replace(/</g, "\\u003c") }}
      />
      {episodeJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(episodeJsonLd).replace(/</g, "\\u003c") }}
        />
      )}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbLd).replace(/</g, "\\u003c") }}
      />
      {/* Breadcrumb Navigation */}
      <nav className="flex flex-wrap items-center gap-2 text-xs font-semibold text-zinc-400">
        <Link href="/" className="hover:text-white transition">Home</Link>
        <span>/</span>
        {isMovie && (
          <>
            <Link href="/movies" className="hover:text-white transition">
              Movies
            </Link>
            <span>/</span>
          </>
        )}
        <Link href={`/series/${series.slug}`} className="hover:text-white transition">
          {series.title}
        </Link>
        <span>/</span>
        <span className="text-orange-400 font-bold">
          {isMultiPartMovie
            ? `Part ${episode.number} of ${sortedEpisodes.length}`
            : isMovie
            ? "Movie"
            : blockLabel || `Episode ${episode.number}`}
        </span>
      </nav>

      {/* Main Title & Episode Banner */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between border-b border-zinc-800/80 pb-3.5">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-black text-white sm:text-2xl break-words">
            {series.title}{" "}
            {isMultiPartMovie
              ? `— Part ${episode.number}`
              : isMovie
              ? "[Movie]"
              : `— ${blockLabel || `Episode ${episode.number}`}`}
          </h1>
          {currentPartSubtitle && (
            <p className="text-xs font-semibold text-orange-400 mt-0.5">
              {currentPartSubtitle}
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
              {/* Only the two fields the badge needs are serialized to the client —
                  never the episode's server/download arrays. */}
              <LiveReleaseBadge
                ep={{ releasedAt: episode.releasedAt, addedAt: episode.addedAt }}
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
        sealedServers={sealedServers}
        title={isMultiPartMovie ? `${series.title} (Part ${episode.number})` : series.title}
        episodeNumber={episode.number}
        slug={series.slug}
        siteName={siteConfig.siteName}
        nextEpUrl={nextEp ? `/watch/${series.slug}/${nextEp.number}` : null}
        prevEpUrl={prevEp ? `/watch/${series.slug}/${prevEp.number}` : null}
      />

      {/* 1B. MOVIE PARTS QUICK SWITCHER (Shown right beneath player for Multi-Part Movies!) */}
      {isMultiPartMovie && (
        <section className="rounded-2xl border border-red-900/50 bg-gradient-to-r from-zinc-950 via-red-950/20 to-zinc-950 p-4 shadow-xl space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-red-600 px-2 py-0.5 text-[10px] font-black uppercase text-white shadow">
                Multi-Part Movie
              </span>
              <h2 className="text-xs sm:text-sm font-black uppercase tracking-wider text-white">
                Select Movie Part ({sortedEpisodes.length} Parts)
              </h2>
            </div>
            <span className="text-xs font-semibold text-orange-400">
              Playing Part {episode.number} of {sortedEpisodes.length}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
            {sortedEpisodes.map((part) => {
              const isCurrent = Number(part.number) === Number(episode.number);
              const customLabel =
                part.title &&
                part.title !== `Part ${part.number}` &&
                part.title !== `Episode ${part.number}`
                  ? part.title
                  : `Part ${part.number}`;
              return (
                <Link
                  key={part.number}
                  href={`/watch/${series.slug}/${part.number}`}
                  className={`flex flex-col justify-center rounded-xl border px-3.5 py-2.5 transition ${
                    isCurrent
                      ? "border-orange-500 bg-gradient-to-r from-orange-600 to-red-600 text-white shadow-lg shadow-orange-600/30"
                      : "border-zinc-800 bg-zinc-900/90 text-zinc-200 hover:border-orange-500 hover:bg-zinc-800"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-xs font-black">Part {part.number}</span>
                    <span
                      className={`text-[10px] font-bold ${
                        isCurrent ? "text-white" : "text-orange-400"
                      }`}
                    >
                      {isCurrent ? "● Playing" : "▶ Play"}
                    </span>
                  </div>
                  {customLabel !== `Part ${part.number}` && (
                    <span
                      className={`mt-0.5 truncate text-[10px] ${
                        isCurrent ? "text-orange-100" : "text-zinc-400"
                      }`}
                      title={customLabel}
                    >
                      {customLabel}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* 2. EPISODE / MOVIE PART NAVIGATION TOOLBAR */}
      {(!isMovie || isMultiPartMovie) && (
        <div className="flex items-center justify-between rounded-2xl border border-zinc-800 bg-zinc-950 p-4 shadow-lg">
          {prevEp ? (
            <Link
              href={`/watch/${series.slug}/${prevEp.number}`}
              className="flex items-center gap-2 rounded-xl bg-zinc-900 border border-zinc-800 px-4 py-2.5 text-xs font-bold text-zinc-200 hover:bg-zinc-800 transition"
            >
              <span>←</span>
              <span>
                {unitLabel} {prevEp.number}
              </span>
            </Link>
          ) : (
            <span className="rounded-xl bg-zinc-900/40 px-4 py-2.5 text-xs font-bold text-zinc-600 cursor-not-allowed">
              ← First {unitLabel}
            </span>
          )}

          <Link
            href={`/series/${series.slug}`}
            className="rounded-xl border border-orange-600/40 bg-orange-950/30 px-5 py-2.5 text-xs font-bold text-orange-400 hover:bg-orange-900/50 transition"
          >
            ☰ {isMultiPartMovie ? "Movie Details & All Parts" : "All Episodes"}
          </Link>

          {nextEp ? (
            <Link
              href={`/watch/${series.slug}/${nextEp.number}`}
              className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-orange-600 to-red-600 px-5 py-2.5 text-xs font-bold text-white shadow-lg shadow-orange-600/30 hover:from-orange-500 hover:to-red-500 transition"
            >
              <span>
                {unitLabel} {nextEp.number}
              </span>
              <span>→</span>
            </Link>
          ) : (
            <span className="rounded-xl bg-zinc-900/40 px-4 py-2.5 text-xs font-bold text-zinc-600 cursor-not-allowed">
              {isMultiPartMovie ? "Final Part →" : "Latest Episode →"}
            </span>
          )}
        </div>
      )}

      {/* 3. PROMINENT DOWNLOAD PANEL (Only rendered when real download links exist) */}
      <DownloadPanel
        title={isMultiPartMovie ? `${series.title} — Part ${episode.number}` : series.title}
        season={episode.season || series.totalSeasons || 1}
        episodeNumber={episode.number}
        subtitle={episode.subtitle || series.subtitle || "English"}
        sealedDownloadServers={sealedDownloadServers}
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

          <EpisodeSelectorChips
            slug={series.slug}
            current={episode.number}
            episodes={sortedEpisodes.map((item) => ({
              number: Number(item.number) || 0,
              season: Number(item.season) || 1,
            }))}
          />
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
