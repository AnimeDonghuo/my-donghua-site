import { getPublicSiteConfig } from "@/lib/site-config";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const site = await getPublicSiteConfig();
  return {
    title: `Privacy Policy — ${site.siteName}`,
    description: `Learn how ${site.siteName} collects, uses, and safeguards user information.`,
  };
}

export default async function PrivacyPage() {
  const site = await getPublicSiteConfig();

  return (
    <div className="mx-auto max-w-4xl space-y-8 rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-10 shadow-2xl text-zinc-300">
      <div className="border-b border-zinc-800 pb-4">
        <h1 className="text-2xl font-black uppercase tracking-tight text-white sm:text-3xl">
          Privacy Policy
        </h1>
        <p className="mt-1 text-xs text-zinc-500">Last updated: November 2026</p>
      </div>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">1. Overview</h2>
        <p>
          {site.siteName} (&quot;we&quot;, &quot;us&quot;, &quot;our&quot;) is committed to protecting your privacy. This Privacy Policy describes how we handle information when you visit our website, install our Progressive Web Application (PWA), or access our content services.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">2. Information We Collect</h2>
        <p>
          We deliberately minimize data collection. We do not require regular users to register accounts or provide personal identification details to stream or download public content.
        </p>
        <ul className="list-disc pl-5 space-y-1.5 text-zinc-400">
          <li><strong>Local Browser Storage:</strong> We use your device&apos;s local storage to save your &quot;My List&quot; watch preferences locally on your browser. This information never leaves your device.</li>
          <li><strong>Server Access Logs:</strong> Like standard web services, our web server logs basic technical information such as IP address, user-agent, and requested URLs to protect against denial-of-service attacks and ensure rate limiting.</li>
          <li><strong>Admin Authentication:</strong> For administrators, we issue secure HTTP-only cookies containing signed JWT tokens strictly for authorization.</li>
        </ul>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">3. Third-Party Services &amp; Embeds</h2>
        <p>
          Our platform may link to or embed media players from third-party hosting providers (such as YouTube, Vimeo, Dailymotion, Odysee, Rumble, or Telegram). When you play embedded media or click download links, those external services may process data in accordance with their respective privacy policies.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">4. Security Measures</h2>
        <p>
          We employ HTTPS transport encryption, HTTP-only cookie security, server-side authorization checks, and rate limiting to protect platform integrity and user safety.
        </p>
      </section>
    </div>
  );
}
