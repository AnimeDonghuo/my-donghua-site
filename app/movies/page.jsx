import Link from "next/link";
import { getAllMovies } from "@/data/catalog";
import { getPublicSiteConfig } from "@/lib/site-config";
import { absoluteUrl, buildPageMetadata, getSiteOrigin } from "@/lib/seo";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const site = await getPublicSiteConfig();
  return buildPageMetadata({
    title: `Donghua Movies — Watch Chinese Animated Films in 4K HD | ${site.siteName}`,
    description: `Browse and stream full-length Chinese 3D & 2D Donghua animated feature films in 4K Ultra HD with English subtitles on ${site.siteName}.`,
    path: "/movies",
    images: ["/icon.svg"],
    keywords: ["donghua movies", "chinese animated movies", "donghua film 4K", "watch donghua movie online"],
  });
}

export default async function MoviesPage() {
  const [movies, site] = await Promise.all([getAllMovies(), getPublicSiteConfig()]);
  const origin = getSiteOrigin(site.siteUrl);

  const itemListJsonLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: `Donghua Movies on ${site.siteName}`,
    numberOfItems: movies.length,
    itemListElement: movies.slice(0, 50).map((movie, index) => ({
      "@type": "ListItem",
      position: index + 1,
      url: absoluteUrl(`/series/${movie.slug}`, origin),
      name: movie.title,
    })),
  };

  return (
    <div className="space-y-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(itemListJsonLd).replace(/</g, "\\u003c"),
        }}
      />
      {/* Page Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-zinc-800 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-red-600 text-sm font-black text-white">
              🎬
            </span>
            <h1 className="text-2xl font-black uppercase tracking-tight text-white sm:text-3xl">
              Donghua Feature Films &amp; Movies
            </h1>
          </div>
          <p className="mt-1 text-xs text-zinc-400">
            Cinematic full-length animated masterpieces available for direct streaming and download.
          </p>
        </div>

        <span className="text-xs font-bold text-orange-400">
          {movies.length} Movie{movies.length !== 1 ? "s" : ""} Available
        </span>
      </div>

      {/* Movies Grid */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {movies.map((movie) => (
          <Link
            key={movie.slug}
            href={`/series/${movie.slug}`}
            className="group overflow-hidden rounded-2xl border border-zinc-800/80 bg-zinc-950 shadow-md transition duration-300 hover:border-red-500 hover:-translate-y-1"
          >
            <div className="relative aspect-[3/4] overflow-hidden bg-zinc-900">
              <img
                src={movie.cover || "https://placehold.co/300x400/1a1a1a/orange?text=Poster"}
                alt={movie.title}
                className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                loading="lazy"
              />
              <span className="absolute top-2 left-2 rounded-md bg-zinc-950/90 border border-zinc-700 px-1.5 py-0.5 text-[10px] font-bold text-amber-400">
                ★ {movie.rating || "9.0"}
              </span>
              <span className="absolute top-2 right-2 rounded-md bg-red-600 px-2 py-0.5 text-[9px] font-bold uppercase text-white shadow">
                MOVIE
              </span>
              <span className="absolute bottom-2 left-2 rounded-md bg-zinc-950/90 border border-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300">
                {movie.quality || "4K"}
              </span>
              {(movie.episodes?.length || 0) > 1 && (
                <span className="absolute bottom-2 right-2 rounded-md bg-orange-600/90 px-1.5 py-0.5 text-[10px] font-bold text-white shadow-sm">
                  {movie.episodes.length} Parts
                </span>
              )}
            </div>

            <div className="p-3">
              <h3 className="truncate text-xs sm:text-sm font-bold text-white group-hover:text-red-400 transition" title={movie.title}>
                {movie.title}
              </h3>
              <p className="mt-1 text-[11px] text-zinc-400">
                {movie.releaseYear || new Date().getFullYear()} · {movie.subtitle || "English"} Sub
              </p>
            </div>
          </Link>
        ))}
      </div>

      {movies.length === 0 && (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-12 text-center text-zinc-400">
          No movie titles currently listed. Check back soon!
        </div>
      )}
    </div>
  );
}
