import Link from "next/link";
import { notFound } from "next/navigation";
import { getSeriesBySlug, getSeriesCatalog, getSeriesTotalViews } from "@/data/catalog";
import { getPublicSiteConfig } from "@/lib/site-config";
import { sealPayloadForClient } from "@/lib/payload-seal";
import { absoluteUrl, breadcrumbJsonLd, buildPageMetadata, getSiteOrigin } from "@/lib/seo";
import DownloadPanel from "@/components/DownloadPanel";
import LiveReleaseBadge from "@/components/LiveReleaseBadge";
import { EpisodeStatsBar } from "@/components/EpisodeEngagement";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }) {
  const { slug } = await params;
  const [series, siteConfig] = await Promise.all([
    getSeriesBySlug(slug),
    getPublicSiteConfig(),
  ]);
  const siteName = siteConfig.siteName || "Anime Donghuo";
  if (!series) {
    return { title: `Content Not Found — ${siteName}`, robots: { index: false, follow: false } };
  }

  const isMovie = series.contentType === "movie" || series.type === "Movie";
  const genres = Array.isArray(series.genres) ? series.genres : [];
  const keywordLine = genres.slice(0, 4).join(", ");
  const year = series.releaseYear || new Date().getFullYear();

  return buildPageMetadata({
    title: `${series.title}${series.altTitle ? ` (${series.altTitle})` : ""} — Watch Online in ${
      series.quality || "4K"
    } HD | ${siteName}`,
    description:
      (series.synopsis || `Watch ${series.title} online in ${series.quality || "4K"} Ultra HD.`).slice(0, 300) +
      ` Stream all ${isMovie ? "movie parts" : "episodes"} with ${
        series.subtitle || "English"
      } subtitles free on ${siteName}.`,
    path: `/series/${series.slug}`,
    type: isMovie ? "video.movie" : "video.tv_show",
    images: [series.banner, series.cover].filter(Boolean),
    keywords: [
      series.title,
      series.altTitle,
      ...genres,
      `${series.title} ${year}`,
      `${series.title} english sub`,
      `${series.title} watch online`,
      keywordLine,
    ].filter(Boolean),
  });
}

export default async function SeriesDetailsPage({ params }) {
  const { slug } = await params;
  const [series, allCatalog, siteConfig] = await Promise.all([
    getSeriesBySlug(slug),
    getSeriesCatalog(),
    getPublicSiteConfig(),
  ]);
  if (!series) return notFound();

  const isMovie = series.contentType === "movie" || series.type === "Movie";
  const related = allCatalog
    .filter((s) => s.slug !== series.slug && s.genres?.some((g) => series.genres?.includes(g)))
    .slice(0, 6);

  // Group episodes by season if multiple seasons
  const rawEpisodes = Array.isArray(series.episodes) ? series.episodes : [];
  // Sort ascending (`1 -> N`) for first/latest lookup, and descending (`N -> 1`, Newest to Oldest)
  // for the Episode Cards Grid so visitors immediately see the latest release at the top!
  const episodesAsc = [...rawEpisodes].sort((a, b) => {
    const sDiff = Number(a.season || 1) - Number(b.season || 1);
    if (sDiff !== 0) return sDiff;
    return Number(a.number || 0) - Number(b.number || 0);
  });
  const episodesDesc = [...episodesAsc].reverse();

  const seasonsMap = {};
  episodesDesc.forEach((ep) => {
    const s = ep.season || 1;
    if (!seasonsMap[s]) seasonsMap[s] = [];
    seasonsMap[s].push(ep);
  });
  const seasons = Object.keys(seasonsMap).map(Number).sort((a, b) => b - a);

  const firstEp = episodesAsc[0];
  const latestEp = episodesAsc[episodesAsc.length - 1];
  const isMultiPartMovie = isMovie && episodesAsc.length > 1;

  // ---- Schema.org structured data (Google rich results) ----
  const origin = getSiteOrigin(siteConfig.siteUrl);
  const canonical = absoluteUrl(`/series/${series.slug}`, origin);
  const poster = series.cover || series.banner || `${origin}/icon.svg`;

  const seriesJsonLd = {
    "@context": "https://schema.org",
    "@type": isMovie ? "Movie" : "TVSeries",
    name: series.title,
    ...(series.altTitle ? { alternateName: series.altTitle } : {}),
    description: series.synopsis || `Watch ${series.title} online in ${series.quality || "4K"}.`,
    url: canonical,
    image: poster,
    ...(series.banner ? { thumbnailUrl: series.banner } : {}),
    ...(series.genres?.length ? { genre: series.genres } : {}),
    ...(series.releaseYear ? { datePublished: `${series.releaseYear}-01-01` } : {}),
    inLanguage: "zh",
    ...(series.subtitle ? { subtitleLanguage: series.subtitle } : {}),
    ...(series.studio ? { productionCompany: { "@type": "Organization", name: series.studio } } : {}),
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
    ...(isMovie
      ? {}
      : {
          numberOfEpisodes: episodesAsc.length,
          numberOfSeasons: Math.max(1, seasons.length),
          ...(episodesAsc.length
            ? {
                episode: episodesAsc.slice(0, 60).map((ep) => ({
                  "@type": "TVEpisode",
                  episodeNumber: Number(ep.number || 0),
                  seasonNumber: Number(ep.season || 1),
                  name: ep.title || `Episode ${ep.number}`,
                  url: absoluteUrl(`/watch/${series.slug}/${ep.number}`, origin),
                })),
              }
            : {}),
        }),
  };

  const breadcrumbLd = breadcrumbJsonLd([
    { name: "Home", url: `${origin}/` },
    { name: isMovie ? "Movies" : "Series", url: `${origin}${isMovie ? "/movies" : "/"}` },
    { name: series.title, url: canonical },
  ]);

  return (
    <div className="space-y-10">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(seriesJsonLd).replace(/</g, "\\u003c"),
        }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(breadcrumbLd).replace(/</g, "\\u003c"),
        }}
      />
      {/* Top Breadcrumb */}
      <nav className="flex items-center gap-2 text-xs font-semibold text-zinc-400">
        <Link href="/" className="hover:text-white transition">Home</Link>
        <span>/</span>
        <Link href={isMovie ? "/movies" : "/?status=Ongoing"} className="hover:text-white transition">
          {isMovie ? "Movies" : "Series"}
        </Link>
        <span>/</span>
        <span className="text-orange-400 truncate max-w-xs">{series.title}</span>
      </nav>

      {/* Hero Header with Cinematic Backdrop */}
      <section className="relative overflow-hidden rounded-3xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        {/* Backdrop Banner */}
        <div className="absolute inset-0 z-0">
          <img
            src={series.banner || series.cover}
            alt={series.title}
            className="h-full w-full object-cover opacity-45 blur-[2px] brightness-90 saturate-110"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/70 to-zinc-950/25" />
        </div>

        {/* Content Details */}
        <div className="relative z-10 flex flex-col gap-8 p-6 sm:p-10 md:flex-row">
          {/* Poster Card */}
          <div className="mx-auto w-48 shrink-0 sm:w-60 md:mx-0">
            <div className="relative aspect-[3/4] overflow-hidden rounded-2xl border-2 border-zinc-700 bg-zinc-900 shadow-2xl">
              <img
                src={series.cover || "https://placehold.co/300x400/1a1a1a/orange?text=Poster"}
                alt={series.title}
                className="h-full w-full object-cover"
              />
              <span className="absolute top-3 left-3 rounded-md bg-zinc-950/90 px-2 py-0.5 text-xs font-black text-amber-400 border border-zinc-700">
                ★ {series.rating || "9.5"}
              </span>
              <span className="absolute top-3 right-3 rounded-md bg-orange-600 px-2 py-0.5 text-[10px] font-black uppercase text-white shadow">
                {isMovie ? "Movie" : "3D"}
              </span>
            </div>

            {/* Quick Watch Buttons under poster */}
            <div className="mt-4 space-y-2">
              {isMovie ? (
                <>
                  <Link
                    href={`/watch/${series.slug}/${isMultiPartMovie ? firstEp?.number || 1 : 1}`}
                    className="block w-full text-center rounded-xl bg-gradient-to-r from-orange-600 to-red-600 py-3 text-xs sm:text-sm font-extrabold text-white shadow-lg shadow-orange-600/30 hover:from-orange-500 hover:to-red-500 transition"
                  >
                    {isMultiPartMovie
                      ? `▶ Watch Part ${firstEp?.number || 1} (of ${episodesAsc.length})`
                      : "▶ Stream Movie Now"}
                  </Link>
                  {isMultiPartMovie && episodesAsc[1] && (
                    <Link
                      href={`/watch/${series.slug}/${episodesAsc[1].number}`}
                      className="block w-full text-center rounded-xl border border-zinc-700 bg-zinc-900 py-2.5 text-xs font-bold text-zinc-300 hover:border-orange-500 hover:text-white transition"
                    >
                      Continue Part {episodesAsc[1].number} →
                    </Link>
                  )}
                </>
              ) : latestEp ? (
                <Link
                  href={`/watch/${series.slug}/${latestEp.number}`}
                  className="block w-full text-center rounded-xl bg-gradient-to-r from-orange-600 to-red-600 py-3 text-xs sm:text-sm font-extrabold text-white shadow-lg shadow-orange-600/30 hover:from-orange-500 hover:to-red-500 transition"
                >
                  ▶ Watch Latest (Ep {latestEp.number})
                </Link>
              ) : null}

              {firstEp && !isMovie && (
                <Link
                  href={`/watch/${series.slug}/${firstEp.number}`}
                  className="block w-full text-center rounded-xl border border-zinc-700 bg-zinc-900 py-2.5 text-xs font-bold text-zinc-300 hover:bg-zinc-800 transition"
                >
                  Start from Ep {firstEp.number}
                </Link>
              )}
            </div>
          </div>

          {/* Text & Meta Details */}
          <div className="flex flex-1 flex-col justify-between space-y-6">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-zinc-800 px-2.5 py-1 text-xs font-bold text-orange-400">
                  {series.type || "3D Donghua"}
                </span>
                <span className="rounded-md bg-zinc-800 px-2.5 py-1 text-xs font-bold text-zinc-300">
                  {series.status}
                </span>
                <span className="rounded-md bg-zinc-800 px-2.5 py-1 text-xs text-zinc-400">
                  {series.releaseYear || new Date().getFullYear()}
                </span>
                <span className="rounded-md bg-zinc-800 px-2.5 py-1 text-xs text-zinc-400">
                  Sub: {series.subtitle || "English"}
                </span>
                <EpisodeStatsBar
                  slug={series.slug}
                  episodeNumber={1}
                  initialViews={getSeriesTotalViews(series)}
                  initialSeriesViews={getSeriesTotalViews(series)}
                  isMovie={isMovie}
                  seriesOnly
                  showCommentJump={false}
                />
              </div>

              <h1 className="text-2xl font-black tracking-tight text-white sm:text-4xl">
                {series.title}
              </h1>

              {series.altTitle && (
                <p className="text-sm font-semibold text-orange-400">
                  {series.altTitle}
                </p>
              )}

              {/* Genres */}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {(series.genres || []).map((genre) => (
                  <Link
                    key={genre}
                    href={`/?genre=${encodeURIComponent(genre)}`}
                    className="rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1 text-xs font-semibold text-zinc-300 hover:border-orange-500 hover:text-orange-400 transition"
                  >
                    {genre}
                  </Link>
                ))}
              </div>

              {/* Synopsis */}
              <div className="space-y-1 pt-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                  Story Synopsis
                </h3>
                <p className="text-xs sm:text-sm leading-relaxed text-zinc-300">
                  {series.synopsis || "No detailed synopsis available."}
                </p>
              </div>
            </div>

            {/* Quick Specs Grid */}
            <div className="grid grid-cols-2 gap-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/60 p-4 text-xs sm:grid-cols-4">
              <div>
                <span className="text-zinc-500 block">Studio:</span>
                <span className="font-bold text-zinc-200">{series.studio || "Original Studio"}</span>
              </div>
              <div>
                <span className="text-zinc-500 block">Quality:</span>
                <span className="font-bold text-orange-400">{series.quality || "4K Ultra HD"}</span>
              </div>
              <div>
                <span className="text-zinc-500 block">{isMovie ? "Format:" : "Episodes:"}</span>
                <span className="font-bold text-zinc-200">
                  {isMultiPartMovie
                    ? `Feature Film (${episodesAsc.length} Parts)`
                    : isMovie
                    ? "Feature Film"
                    : `${episodesDesc.length} Episodes`}
                </span>
              </div>
              <div>
                <span className="text-zinc-500 block">{isMultiPartMovie ? "Parts:" : "Seasons:"}</span>
                <span className="font-bold text-zinc-200">
                  {isMultiPartMovie
                    ? `Part 1 – Part ${episodesAsc[episodesAsc.length - 1]?.number || episodesAsc.length}`
                    : `${series.totalSeasons || 1} Season(s)`}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* MULTI-PART MOVIE SELECTOR SECTION (Part 1 -> Part N in watch order!) */}
      {isMultiPartMovie && (
        <section className="rounded-3xl border border-red-900/50 bg-zinc-950 p-6 sm:p-8 shadow-xl space-y-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-zinc-800 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-red-600 px-2 py-0.5 text-[10px] font-black uppercase text-white shadow">
                  Multi-Part Movie
                </span>
                <h2 className="text-lg font-black uppercase tracking-tight text-white">
                  Movie Parts ({episodesAsc.length} Parts)
                </h2>
              </div>
              <p className="mt-1 text-xs text-zinc-400">
                Watch the complete feature film seamlessly in order from Part 1 to Part {episodesAsc.length}.
              </p>
            </div>
            <span className="text-xs font-bold text-orange-400">
              Autoplay Next Part Supported
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
            {episodesAsc.map((part) => {
              const partTitle =
                part.title &&
                part.title !== `Part ${part.number}` &&
                part.title !== `Episode ${part.number}`
                  ? part.title
                  : `${series.title} — Part ${part.number}`;
              const serverCount = Array.isArray(part.servers) ? part.servers.length : 0;
              return (
                <Link
                  key={`part-${part.number}`}
                  href={`/watch/${series.slug}/${part.number}`}
                  className="group flex flex-col justify-between rounded-2xl border border-zinc-800 bg-zinc-900/90 p-4 transition hover:border-orange-500 hover:bg-zinc-800/80 shadow-md"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-lg bg-gradient-to-r from-orange-600 to-red-600 px-2.5 py-1 text-xs font-black text-white shadow">
                        PART {part.number}
                      </span>
                      <span className="rounded bg-zinc-950/80 border border-zinc-800 px-2 py-0.5 text-[10px] font-bold text-orange-400">
                        {part.quality || series.quality || "4K"}
                      </span>
                    </div>
                    <h3
                      className="mt-2.5 line-clamp-1 text-xs sm:text-sm font-bold text-white group-hover:text-orange-400 transition"
                      title={partTitle}
                    >
                      {partTitle}
                    </h3>
                  </div>

                  <div className="mt-3.5 flex items-center justify-between border-t border-zinc-800/80 pt-2.5 text-[11px] text-zinc-400">
                    <span>
                      {serverCount > 0 ? `${serverCount} Server${serverCount > 1 ? "s" : ""}` : "Ready"} ·{" "}
                      {part.subtitle || series.subtitle || "English"} Sub
                    </span>
                    <span className="font-extrabold text-orange-400 group-hover:translate-x-0.5 transition">
                      ▶ Watch Part {part.number}
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* MOVIE DOWNLOAD PANEL (If content is a Movie & has download links) */}
      {isMovie && (
        <DownloadPanel
          title={series.title}
          season={1}
          episodeNumber={null}
          subtitle={series.subtitle || "English"}
          sealedDownloadServers={
            Array.isArray(series.downloadServers) && series.downloadServers.length > 0
              ? sealPayloadForClient(series.downloadServers)
              : ""
          }
          contentType="movie"
          siteName={siteConfig.siteName}
          telegramChannelUrl={siteConfig.telegramChannelUrl}
          apkDownloadUrl={siteConfig.apkDownloadUrl}
        />
      )}

      {/* EPISODES SECTION (For Series) */}
      {!isMovie && (
        <section className="rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-8 shadow-xl space-y-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-zinc-800 pb-4">
            <div>
              <h2 className="text-lg font-black uppercase tracking-tight text-white">
                Episodes ({episodesDesc.length})
              </h2>
              <p className="text-xs text-zinc-400">
                Sorted newest to oldest — choose an episode to stream or download in high quality.
              </p>
            </div>

            {seasons.length > 1 && (
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-zinc-400">Season:</span>
                <div className="flex gap-1.5">
                  {seasons.map((s) => (
                    <span
                      key={s}
                      className="rounded-lg bg-orange-600 px-3 py-1 text-xs font-bold text-white shadow"
                    >
                      Season {s}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Episode Cards Grid (Newest -> Oldest) */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
            {episodesDesc.map((ep, idx) => (
              <Link
                key={`${ep.season || 1}-${ep.number}`}
                href={`/watch/${series.slug}/${ep.number}`}
                className="group flex flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900/90 p-3.5 transition hover:border-orange-500 hover:bg-zinc-800/80 shadow-md"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="rounded bg-orange-600/20 px-2 py-0.5 text-xs font-black text-orange-400 group-hover:bg-orange-600 group-hover:text-white transition">
                      EP {ep.number}
                    </span>
                    {idx === 0 ? (
                      <span className="rounded bg-emerald-600/20 border border-emerald-500/40 px-1.5 py-0.5 text-[9px] font-black uppercase text-emerald-400">
                        NEW
                      </span>
                    ) : (
                      <span className="text-[10px] text-zinc-500 font-bold">
                        {ep.quality || "4K"}
                      </span>
                    )}
                  </div>
                  <h3 className="mt-2 line-clamp-1 text-xs font-bold text-white group-hover:text-orange-400 transition" title={ep.title}>
                    {ep.title || `Episode ${ep.number}`}
                  </h3>
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-zinc-800/80 pt-2 text-[10px] text-zinc-400">
                  <LiveReleaseBadge
                    ep={{ releasedAt: ep.releasedAt, addedAt: ep.addedAt }}
                    seriesDate={series.updatedAt || series.createdAt}
                    fallback="Available"
                  />
                  <span className="font-bold text-orange-400">▶ Stream</span>
                </div>
              </Link>
            ))}
          </div>

          {episodesDesc.length === 0 && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-8 text-center text-xs text-zinc-400">
              No episodes have been uploaded for this series yet. Check back soon or join our Telegram channel.
            </div>
          )}
        </section>
      )}

      {/* Related Donghua Recommendations */}
      {related.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
            <h2 className="text-base font-black uppercase tracking-tight text-white">
              You May Also Like
            </h2>
            <Link href="/" className="text-xs font-bold text-orange-400 hover:underline">
              Explore More →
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
