import { getPublicSiteConfig } from "@/lib/site-config";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const site = await getPublicSiteConfig();
  return {
    title: `Disclaimer — ${site.siteName}`,
    description: "Official legal disclaimer regarding external links, video streaming sources, and accuracy.",
  };
}

export default async function DisclaimerPage() {
  const site = await getPublicSiteConfig();

  return (
    <div className="mx-auto max-w-4xl space-y-8 rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-10 shadow-2xl text-zinc-300">
      <div className="border-b border-zinc-800 pb-4">
        <h1 className="text-2xl font-black uppercase tracking-tight text-white sm:text-3xl">
          Website Disclaimer
        </h1>
        <p className="mt-1 text-xs text-zinc-500">Last updated: November 2026</p>
      </div>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">1. General Information</h2>
        <p>
          The information, metadata, synopsis, and episode listings provided on {site.siteName} are for general informational, educational, and cultural appreciation purposes only. While we endeavor to keep all information current and accurate, we make no representations or warranties regarding completeness or reliability.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">2. External Links &amp; Third-Party Video Servers</h2>
        <p>
          {site.siteName} contains hyperlinks to external websites, streaming video players, and Telegram channels that are not operated, owned, or controlled by {site.siteName}. We have no control over the content, privacy policies, availability, or practices of any third-party websites or services.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">3. Non-Affiliation</h2>
        <p>
          {site.siteName} is an independent fan community platform and is not affiliated, endorsed, or associated with any official production studio, broadcast network, or licensing body unless explicitly noted. All trademarks, registered logos, and original character designs belong to their respective copyright holders.
        </p>
      </section>
    </div>
  );
}
