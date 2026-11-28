import Link from "next/link";
import { notFound } from "next/navigation";
import { SERIES_CATALOG } from "@/data/catalog";
import VideoPlayer from "@/components/VideoPlayer";

export default async function WatchPage({ params }) {
  const { slug, ep } = await params;
  const epNumber = Number(ep);

  const series = SERIES_CATALOG.find((s) => s.slug === slug);
  if (!series) return notFound();

  const episode = series.episodes.find((e) => e.number === epNumber);
  if (!episode) return notFound();

  const prevEp = series.episodes.find((e) => e.number === epNumber - 1);
  const nextEp = series.episodes.find((e) => e.number === epNumber + 1);

  return (
    <div className="space-y-6">
      <div>
        <div className="mb-1 flex items-center gap-2 text-xs text-zinc-400">
          <Link href="/" className="hover:text-amber-400">Home</Link>
          <span>/</span>
          <Link href={`/series/${series.slug}`} className="hover:text-amber-400">{series.title}</Link>
          <span>/</span>
          <span className="text-zinc-200">Episode {episode.number}</span>
        </div>
        <h1 className="text-xl font-bold text-white sm:text-2xl">
          {series.title} — Episode {episode.number}: {episode.title}
        </h1>
      </div>

      <VideoPlayer servers={episode.servers} />

      <div className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900 p-3">
        {prevEp ? (
          <Link
            href={`/watch/${series.slug}/${prevEp.number}`}
            className="rounded bg-zinc-800 px-4 py-2 text-xs font-bold text-white hover:bg-zinc-700"
          >
            ← Previous Ep
          </Link>
        ) : (
          <span className="rounded bg-zinc-900 px-4 py-2 text-xs text-zinc-600">← Previous Ep</span>
        )}

        <Link
          href={`/series/${series.slug}`}
          className="rounded bg-zinc-800 px-4 py-2 text-xs font-bold text-amber-400 hover:bg-zinc-700"
        >
          All Episodes
        </Link>

        {nextEp ? (
          <Link
            href={`/watch/${series.slug}/${nextEp.number}`}
            className="rounded bg-amber-500 px-4 py-2 text-xs font-bold text-zinc-950 hover:bg-amber-400"
          >
            Next Ep →
          </Link>
        ) : (
          <span className="rounded bg-zinc-900 px-4 py-2 text-xs text-zinc-600">Next Ep →</span>
        )}
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
        <h2 className="mb-3 text-sm font-bold uppercase text-zinc-400">Episodes</h2>
        <div className="flex flex-wrap gap-2">
          {series.episodes.map((item) => (
            <Link
              key={item.number}
              href={`/watch/${series.slug}/${item.number}`}
              className={`rounded px-3 py-1.5 text-xs font-bold transition ${
                item.number === epNumber
                  ? "bg-amber-500 text-zinc-950"
                  : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
              }`}
            >
              {item.number}
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
