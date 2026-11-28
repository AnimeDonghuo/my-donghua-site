import Link from "next/link";

export default function Navbar() {
  return (
    <header className="sticky top-0 z-50 border-b border-zinc-800 bg-zinc-950/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3">
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2 text-xl font-extrabold tracking-tight text-white">
            <span className="rounded bg-amber-500 px-2 py-0.5 text-sm font-black text-zinc-950">MY</span>
            <span>DONGHUA</span>
          </Link>
          <nav className="hidden gap-5 text-sm font-medium text-zinc-300 md:flex">
            <Link href="/" className="hover:text-amber-400">Home</Link>
            <Link href="/?status=Ongoing" className="hover:text-amber-400">Ongoing</Link>
            <Link href="/?status=Completed" className="hover:text-amber-400">Completed</Link>
          </nav>
        </div>

        <form action="/" method="GET" className="flex items-center">
          <input
            type="text"
            name="q"
            placeholder="Search series..."
            className="w-44 rounded-l-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm text-white placeholder-zinc-400 focus:border-amber-500 focus:outline-none sm:w-64"
          />
          <button
            type="submit"
            className="rounded-r-md bg-amber-500 px-3 py-1.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400"
          >
            Search
          </button>
        </form>
      </div>
    </header>
  );
}
