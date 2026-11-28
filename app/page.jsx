import Link from "next/link";
import { SERIES_CATALOG, getLatestEpisodes } from "@/data/catalog";

export default async function HomePage({ searchParams }) {
  const params = await searchParams;
  const query = (params?.q || "").toLowerCase();
  const statusFilter = params?.status || "";

  const featured = SERIES_CATALOG.find((s) => s.featured) || SERIES_CATALOG[0];
  const latestEpisodes = getLatestEpisodes();

  const filteredSeries = SERIES_CATALOG.filter((series) => {
    const matchesQuery =
      !query ||
      series.title.toLowerCase().includes(query) ||
      series.genres.some((g) => g.toLowerCase().includes(query));
    const matchesStatus = !statusFilter || series.status === statusFilter;
    return matchesQuery && matchesStatus;
  });

  return (
    <div className="space-y-8">
      {!query && !statusFilter && featured && (
        <section className="relative overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900">
          <img
            src={featured.banner}
            alt={featured.title}
            className="h-64 w-full object-cover opacity-40 sm:h-80"
          />
          <div className="absolute inset-0 flex flex-col justify-end bg-gradient-to-t from-zinc-950 via-zinc-950/60 to-transparent p-6">
            <span className="mb-2 w-fit rounded bg-amber-500 px-2 py-0.5 text-xs font-bold uppercase text-zinc-950">
              Featured Series
            </span>
            <h1 className="text-2xl font-extrabold text-white sm:text-4xl">{featured.title}</h1>
            <p className="mt-2 line-clamp-2 max-w-2xl text-sm text-zinc-300">{featured.synopsis}</p>
            <div className="mt-4 flex gap-3">
              <Link
                href={`/watch/${featured.slug}/1`}
                className="rounded-md bg-amber-500 px-4 py-2 text-sm font-bold text-zinc-950 hover:bg-amber-400"
              >
                ▶ Watch Ep 1
              </Link>
              <Link
                href={`/series/${featured.slug}`}
                className="rounded-md border border-zinc-700 bg-zinc-900/80 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800"
              >
                Series Info
              </Link>
            </div>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        <div className="space-y-8 lg:col-span-2">
          {!query && !statusFilter && (
            <section>
              <div className="mb-4 flex items-center justify-between border-b border-zinc-800 pb-2">
                <h2 className="border-l-4 border-amber-500 pl-2 text-lg font-bold uppercase tracking-wide">
                  Latest Releases
                </h2>
              </div>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
                {latestEpisodes.map((ep) => (
                  <Link
                    key={`${ep.seriesSlug}-${ep.number}`}
                    href={`/watch/${ep.seriesSlug}/${ep.number}`}
                    className="group overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 transition hover:border-amber-500/60"
                  >
                    <div className="relative aspect-[3/4] w-full overflow-hidden">
                      <img
                        src={ep.cover}
                        alt={ep.seriesTitle}
                        className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                      />
                      <span className="absolute left-2 top-2 rounded bg-zinc-950/85 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-400">
                        {ep.type}
                      </span>
                      <span className="absolute bottom-2 right-2 rounded bg-amber-500 px-2 py-0.5 text-xs font-extrabold text-zinc-950">
                        Ep {ep.number}
                      </span>
                    </div>
                    <div className="p-2.5">
                      <h3 className="truncate text-sm font-semibold text-white group-hover:text-amber-400">
                        {ep.seriesTitle}
                      </h3>
                      <p className="mt-0.5 text-xs text-zinc-400">{ep.releasedAt}</p>
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}

          <section>
            <div className="mb-4 flex items-center justify-between border-b border-zinc-800 pb-2">
              <h2 className="border-l-4 border-amber-500 pl-2 text-lg font-bold uppercase tracking-wide">
                {query ? `Search: "${query}"` : statusFilter ? `${statusFilter} Series` : "All Series"}
              </h2>
            </div>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
              {filteredSeries.map((series) => (
                <Link
                  key={series.slug}
                  href={`/series/${series.slug}`}
                  className="group overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 transition hover:border-amber-500/60"
                >
                  <div className="relative aspect-[3/4] w-full overflow-hidden">
                    <img
                      src={series.cover}
                      alt={series.title}
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                    <span className="absolute bottom-2 left-2 rounded bg-zinc-950/90 px-2 py-0.5 text-[11px] font-semibold text-zinc-200">
                      {series.status}
                    </span>
                  </div>
                  <div className="p-2.5">
                    <h3 className="truncate text-sm font-semibold text-white group-hover:text-amber-400">
                      {series.title}
                    </h3>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      {series.episodes.length} Episodes
                    </p>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        </div>

        <aside className="space-y-6">
          <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
            <h3 className="mb-3 border-b border-zinc-800 pb-2 text-sm font-bold uppercase tracking-wider text-amber-400">
              Popular Series
            </h3>
            <div className="space-y-3">
              {SERIES_CATALOG.map((series, index) => (
                <Link
                  key={series.slug}
                  href={`/series/${series.slug}`}
                  className="flex items-center gap-3 rounded p-1.5 hover:bg-zinc-800"
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-zinc-800 text-xs font-bold text-amber-400">
                    {index + 1}
                  </span>
                  <img
                    src={series.cover}
                    alt={series.title}
                    className="h-14 w-10 rounded object-cover"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{series.title}</p>
                    <p className="text-xs text-zinc-400">★ {series.rating} • {series.status}</p>
                  </div>
                </Link>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
            <h3 className="mb-3 border-b border-zinc-800 pb-2 text-sm font-bold uppercase tracking-wider text-amber-400">
              Genres
            </h3>
            <div className="flex flex-wrap gap-2">
              {["Action", "Cultivation", "Fantasy", "Sci-Fi", "Mystery"].map((genre) => (
                <Link
                  key={genre}
                  href={`/?q=${genre}`}
                  className="rounded bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-amber-500 hover:text-zinc-950"
                >
                  {genre}
                </Link>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
