import { getPublicSiteConfig } from "@/lib/site-config";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const site = await getPublicSiteConfig();
  return {
    title: `Cookie Policy — ${site.siteName}`,
    description: `Understand how cookies and local storage are utilized on ${site.siteName}.`,
  };
}

export default async function CookiesPage() {
  const site = await getPublicSiteConfig();

  return (
    <div className="mx-auto max-w-4xl space-y-8 rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-10 shadow-2xl text-zinc-300">
      <div className="border-b border-zinc-800 pb-4">
        <h1 className="text-2xl font-black uppercase tracking-tight text-white sm:text-3xl">
          Cookie Policy
        </h1>
        <p className="mt-1 text-xs text-zinc-500">Last updated: November 2026</p>
      </div>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">1. What Are Cookies?</h2>
        <p>
          Cookies are small text files stored on your computer or mobile device when you browse websites. They help websites recognize your preferences and facilitate secure authenticated sessions.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">2. How {site.siteName} Uses Cookies</h2>
        <ul className="list-disc pl-5 space-y-2 text-zinc-400">
          <li>
            <strong>Essential Admin Security Cookies:</strong> When authorized administrators log into the management console, an encrypted HTTP-only cookie (<code className="text-orange-400 font-mono">admin_token</code>) is issued with SameSite protection to verify admin privileges.
          </li>
          <li>
            <strong>HTML5 Local Storage (Watchlist):</strong> When you click &quot;Add to List&quot; on a series or player page, your saved bookmark is retained locally in your browser storage so your list persists across sessions without requiring account creation.
          </li>
          <li>
            <strong>No Third-Party Tracking Cookies:</strong> {site.siteName} does not deploy cross-site tracking cookies or behavioral advertising trackers.
          </li>
        </ul>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">3. Managing Preferences</h2>
        <p>
          You can delete or disable cookies through your browser settings at any time. Disabling cookies will not affect your ability to view public Donghua episodes on {site.siteName}.
        </p>
      </section>
    </div>
  );
}
