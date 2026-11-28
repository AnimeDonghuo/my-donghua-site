import Link from "next/link";

export const metadata = {
  title: "About Us — Anime Donghuo",
  description: "Learn about Anime Donghuo, our mission, and our mobile-first Chinese animation streaming platform.",
};

export default function AboutPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-8 rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-10 shadow-2xl text-zinc-300">
      <div className="border-b border-zinc-800 pb-4">
        <h1 className="text-2xl font-black uppercase tracking-tight text-white sm:text-3xl">
          About Anime Donghuo
        </h1>
        <p className="mt-1 text-xs text-orange-400 font-semibold">
          Original Cinematic Donghua Streaming Platform
        </p>
      </div>

      <section className="space-y-4 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">
          Our Vision &amp; Purpose
        </h2>
        <p>
          Anime Donghuo was created to provide international fans of Chinese animation (Donghua) with a modern, high-definition, mobile-first viewing experience. We focus on showcasing rich 3D and 2D animated adaptations featuring cultivation, martial arts (Wuxia/Xianxia), fantasy, and science-fiction themes.
        </p>
        <p>
          Our platform is architected from the ground up for speed, responsive playback across devices, and community engagement through real-time notifications and direct downloads.
        </p>
      </section>

      <section className="space-y-4 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">
          What Sets Anime Donghuo Apart
        </h2>
        <ul className="list-disc pl-5 space-y-2 text-zinc-300">
          <li><strong>Ultra HD Quality:</strong> We prioritize 4K and 1080p high-bitrate streaming sources for stunning visual clarity.</li>
          <li><strong>Multiple Streaming &amp; Download Mirrors:</strong> Users have multiple server options for uninterrupted streaming and direct downloads.</li>
          <li><strong>Mobile First &amp; PWA:</strong> Full Progressive Web App and Android TWA support allows users to install Anime Donghuo like a native mobile app.</li>
          <li><strong>Active Telegram Community:</strong> Instant episode release announcements and direct file downloads via Telegram.</li>
        </ul>
      </section>

      <section className="space-y-4 text-xs sm:text-sm leading-relaxed">
        <h2 className="text-base font-bold text-white uppercase tracking-wider">
          Content &amp; Community
        </h2>
        <p>
          We respect intellectual property rights and follow strict copyright and DMCA compliance guidelines. For business inquiries, licensing discussions, or feedback, please visit our <Link href="/contact" className="text-orange-400 underline">Contact Us</Link> page.
        </p>
      </section>
    </div>
  );
}
