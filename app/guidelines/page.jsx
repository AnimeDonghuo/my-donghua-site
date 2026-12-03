import { getPublicSiteConfig } from "@/lib/site-config";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const site = await getPublicSiteConfig();
  return {
    title: `Community Guidelines — ${site.siteName}`,
    description: `Rules, etiquette, and guidelines for the ${site.siteName} community and discussions.`,
  };
}

export default async function GuidelinesPage() {
  const site = await getPublicSiteConfig();
  return (
    <div className="mx-auto max-w-4xl space-y-8 rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-10 shadow-2xl text-zinc-300">
      <div className="border-b border-zinc-800 pb-4">
        <h1 className="text-2xl font-black uppercase tracking-tight text-white sm:text-3xl">
          {site.siteName} Community Guidelines
        </h1>
        <p className="mt-1 text-xs text-orange-400 font-semibold">
          Fostering an Enjoyable &amp; Respectful Donghua Community
        </p>
      </div>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">1. Respect All Fans &amp; Translators</h2>
        <p>
          Chinese animation brings together fans from all around the world. Treat fellow viewers, translators, and contributors with respect. Harassment, hate speech, trolling, and personal attacks are strictly prohibited across all discussions and comment channels.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">2. Spoiler Etiquette</h2>
        <p>
          Many viewers are experiencing cultivation journeys and novel adaptations for the first time. Please avoid posting unannounced plot twists, character deaths, or novel-ending spoilers without clear spoiler warnings.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">3. Reporting Broken Streams</h2>
        <p>
          If you encounter a dead video server, audio sync mismatch, or broken download link, please use the built-in <strong>Report</strong> button on the video player rather than spamming discussion feeds. Our team monitors stream reports continuously.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">4. No Spam or Malicious Links</h2>
        <p>
          Do not share phishing URLs, advertisements, referral links, or unverified software in any community chat or submission channel.
        </p>
      </section>
    </div>
  );
}
