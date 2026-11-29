import { getPublicSiteConfig } from "@/lib/site-config";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const site = await getPublicSiteConfig();
  return {
    title: `Terms and Conditions — ${site.siteName}`,
    description: `Terms and conditions governing the use of the ${site.siteName} website and application.`,
  };
}

export default async function TermsPage() {
  const site = await getPublicSiteConfig();

  return (
    <div className="mx-auto max-w-4xl space-y-8 rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-10 shadow-2xl text-zinc-300">
      <div className="border-b border-zinc-800 pb-4">
        <h1 className="text-2xl font-black uppercase tracking-tight text-white sm:text-3xl">
          Terms and Conditions
        </h1>
        <p className="mt-1 text-xs text-zinc-500">Last updated: November 2026</p>
      </div>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">1. Acceptance of Terms</h2>
        <p>
          By accessing or using {site.siteName}, you agree to comply with and be bound by these Terms and Conditions. If you do not agree to these terms, please do not use the website or associated applications.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">2. Permitted Use</h2>
        <p>
          {site.siteName} provides access to animation media, episode indexes, and community links for personal, non-commercial entertainment purposes. You agree not to:
        </p>
        <ul className="list-disc pl-5 space-y-1.5 text-zinc-400">
          <li>Attempt to compromise, probe, or bypass access controls, authentication gates, or rate limiters.</li>
          <li>Launch automated denial-of-service attacks or flood API endpoints.</li>
          <li>Use automated scrapers in violation of server rate limits.</li>
        </ul>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">3. Content Disclaimers</h2>
        <p>
          The materials on {site.siteName} are provided on an &quot;as is&quot; and &quot;as available&quot; basis without warranties of any kind. We do not guarantee continuous, error-free streaming availability, as video delivery depends on network conditions and external host performance.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">4. Revisions to Terms</h2>
        <p>
          We reserve the right to revise these Terms and Conditions at any time. Continued use of the website following any changes signifies your agreement to the updated terms.
        </p>
      </section>
    </div>
  );
}
