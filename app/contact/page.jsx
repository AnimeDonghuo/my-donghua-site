export const metadata = {
  title: "Contact Us — Anime Donghuo",
  description: "Get in touch with the Anime Donghuo administration team for feedback, stream reports, and inquiries.",
};

export default function ContactPage() {
  const contactEmail = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "contact@animedonghua.nx.kg";

  return (
    <div className="mx-auto max-w-3xl space-y-8 rounded-3xl border border-zinc-800 bg-zinc-950 p-6 sm:p-10 shadow-2xl text-zinc-300">
      <div className="border-b border-zinc-800 pb-4">
        <h1 className="text-2xl font-black uppercase tracking-tight text-white sm:text-3xl">
          Contact Us
        </h1>
        <p className="mt-1 text-xs text-orange-400 font-semibold">
          Inquiries, Technical Support &amp; Stream Feedback
        </p>
      </div>

      <section className="space-y-4 text-xs sm:text-sm leading-relaxed">
        <p>
          If you have questions about Anime Donghuo, encounter playback errors, or would like to submit general feedback, please reach out to us using the official channels below:
        </p>

        <div className="grid gap-4 sm:grid-cols-2 pt-2">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-5 space-y-2">
            <span className="text-2xl block">✉️</span>
            <h3 className="font-bold text-white text-sm">Official Email</h3>
            <p className="text-xs text-zinc-400">For general support and inquiries:</p>
            <p className="font-mono text-xs text-orange-400">{contactEmail}</p>
          </div>

          <div className="rounded-2xl border border-blue-900/60 bg-blue-950/20 p-5 space-y-2">
            <span className="text-2xl block">✈️</span>
            <h3 className="font-bold text-white text-sm">Telegram Community</h3>
            <p className="text-xs text-zinc-400">Real-time alerts and community chat:</p>
            <a
              href="https://t.me/AnimeDonghuo"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block text-xs font-bold text-blue-400 hover:underline"
            >
              @AnimeDonghuo on Telegram →
            </a>
          </div>
        </div>
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/40 p-5 text-xs text-zinc-400">
        <h4 className="font-bold text-white uppercase tracking-wider">
          DMCA / Copyright Inquiries
        </h4>
        <p>
          For copyright takedown notices, please review our dedicated{" "}
          <a href="/dmca" className="text-orange-400 underline">DMCA &amp; Copyright Policy</a>{" "}
          to ensure your notice contains all legally required statutory elements for swift processing.
        </p>
      </section>
    </div>
  );
}
