import Link from "next/link";

export const metadata = {
  title: "404 — Page not found",
  robots: { index: false, follow: false },
};

/**
 * Real 404 for any unknown URL. Before this page existed Next.js still returned
 * the correct 404 status, but users saw a bare default screen; nothing here ever
 * renders the homepage for a wrong address.
 */
export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[70vh] w-full max-w-3xl flex-col items-center justify-center px-6 py-16 text-center">
      <p className="text-[11px] font-black uppercase tracking-[0.3em] text-orange-500">Error 404</p>
      <h1 className="mt-3 text-3xl font-extrabold text-white sm:text-4xl">This page does not exist</h1>
      <p className="mt-3 max-w-md text-sm text-zinc-400">
        The link may be broken, or the episode was moved. Try the search bar above, or start from
        the homepage.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <Link
          href="/"
          className="rounded-xl bg-orange-600 px-4 py-2 text-sm font-bold text-white shadow-lg transition hover:bg-orange-500"
        >
          Go to homepage
        </Link>
        <Link
          href="/movies"
          className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-bold text-zinc-200 transition hover:bg-zinc-800"
        >
          Browse movies
        </Link>
      </div>
    </main>
  );
}
