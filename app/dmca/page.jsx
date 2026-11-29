import { getPublicSiteConfig } from "@/lib/site-config";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const site = await getPublicSiteConfig();
  return {
    title: `DMCA & Copyright Takedown Policy — ${site.siteName}`,
    description: `${site.siteName} policy regarding copyright, DMCA notices, and content removal procedures.`,
  };
}

export default async function DmcaPage() {
  const site = await getPublicSiteConfig();

  return (
    <div className="mx-auto max-w-4xl space-y-8 rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-10 shadow-2xl text-zinc-300">
      <div className="border-b border-zinc-800 pb-4">
        <h1 className="text-2xl font-black uppercase tracking-tight text-white sm:text-3xl">
          Copyright &amp; DMCA Takedown Policy
        </h1>
        <p className="mt-1 text-xs text-orange-400 font-semibold">
          Digital Millennium Copyright Act Compliance
        </p>
      </div>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">1. Statement of Principle</h2>
        <p>
          {site.siteName} respects the intellectual property rights of animation studios, artists, producers, and publishers. In accordance with the Digital Millennium Copyright Act (Title 17, U.S. Code, Section 512) and applicable global copyright laws, we respond promptly to valid notices of alleged copyright infringement.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">2. Content Hosting Disclosure</h2>
        <p>
          {site.siteName} operates primarily as an index and aggregation interface for animation metadata, episode guides, and publicly accessible third-party embed players and links. Video streams displayed on the player page are hosted on third-party video sharing platforms outside our direct servers.
        </p>
      </section>

      <section className="space-y-3 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">3. Submitting a Takedown Notice</h2>
        <p>
          If you are a copyright owner or an authorized representative thereof, please submit a formal notification containing:
        </p>
        <ol className="list-decimal pl-5 space-y-2 text-zinc-400">
          <li>Identification of the copyrighted work claimed to have been infringed.</li>
          <li>Identification of the material to be removed, including the exact URL(s) on {site.siteName}.</li>
          <li>Contact information including your physical address, telephone number, and email address.</li>
          <li>A statement that you have a good faith belief that use of the material is not authorized by the copyright owner, its agent, or the law.</li>
          <li>A statement made under penalty of perjury that the information in the notification is accurate and that you are authorized to act on behalf of the owner.</li>
          <li>A physical or electronic signature of the authorized person.</li>
        </ol>
      </section>

      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 text-xs text-zinc-300 space-y-2">
        <h3 className="font-bold text-white uppercase">Designated Copyright Contact</h3>
        <p>Please deliver all infringement notifications to:</p>
        <p className="font-mono text-orange-400 font-bold break-all">{site.contactEmail}</p>
        <p className="text-zinc-500">Upon receiving a verified notice, we will remove or disable access to the infringing links within 24 to 48 business hours.</p>
      </section>
    </div>
  );
}
