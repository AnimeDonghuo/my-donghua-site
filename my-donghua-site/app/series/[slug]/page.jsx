import Link from "next/link";
import { notFound } from "next/navigation";
import { SERIES_CATALOG } from "@/data/catalog";

export default async function SeriesPage({ params }) {
  const { slug } = await params;
  const series = SERIES_CATALOG.find((s) => s.slug === slug);

  if (!series) return notFound();

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-6 rounded-xl border border-zinc-800 bg-zinc-900 p-6 md:flex-row">
        <img
          src={series.cover}
          alt={series.title}
          className="mx-auto h-72 w-52 shrink-0 rounded-lg object-cover shadow-lg md:mx-0"
        />
        <div className="flex flex-col justify-between space-y-4">
          <div>
            <h1 className="text-2xl font-extrabold text-white sm:text-3xl">{series.title}</h1>
            <p className="text-sm text-zinc-400">{series.altTitle}</p>

            <div className="mt-3 flex flex-wrap gap-2">
              {series.genres.map((g) => (
                <span key={g} className="rounded bg-zinc-800 px-2.5 py-1 text-xs text-amber-400">
                  {g}
                </span>
              ))}
            </div>

            <p className="mt-4 text-sm leading-relaxed text-zinc-300">{series.synopsis}</p>
          </div>

          <div className="grid grid-cols-2 gap-2 border-t border-zinc-800 pt-4 text-xs text-zinc-400 sm:grid-cols-4">
            <div><strong className="text-zinc-200">Status:</strong> {series.status}</div>
            <div><strong className="text-zinc-200">Studio:</strong> {series.studio}</div>
            <div><strong className="text-zinc-200">Released:</strong> {series.releaseYear}</div>
            <div><strong className="text-zinc-200">Rating:</strong> ★ {series.rating}</div>
          </div>
        </div>
      </div>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-6">
        <h2 className="mb-4 border-l-4 border-amber-500 pl-2 text-lg font-bold uppercase">
          Episodes ({series.episodes.length})
        </h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6">
          {series.episodes.map((ep) => (
            <Link
              key={ep.number}
              href={`/watch/${series.slug}/${ep.number}`}
              className="rounded-lg border border-zinc-700 bg-zinc-800/80 p-3 text-center transition hover:border-amber-500 hover:bg-amber-500 hover:text-zinc-950"
            >
              <div className="text-sm font-bold">Episode {ep.number}</div>
              <div className="mt-0.5 truncate text-[11px] opacity-80">{ep.title}</div>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
