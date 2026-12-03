import { getPublicSiteConfig } from "@/lib/site-config";
import { getSiteOrigin } from "@/lib/seo";

export const revalidate = 86400;

/**
 * Dynamic `robots.txt` for Google / Bing.
 *
 * - Public catalogue, series, watch, movies & download pages are fully crawlable.
 * - `/admin`, `/api/`, `/my-list` (per-visitor), `/api/publish` and the Telegram
 *   webhook are disallowed so private tooling never gets indexed.
 * - Sitemap is advertised so Google Search Console picks it up automatically.
 */
export default async function robots() {
  const site = await getPublicSiteConfig();
  const origin = getSiteOrigin(site.siteUrl);

  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/admin",
          "/admin/",
          "/api/",
          "/api/publish",
          "/api/telegram/",
          "/my-list",
          "/trap/",
          "/honeypot/",
          "/_next/",
        ],
      },
      { userAgent: "Googlebot", allow: "/", disallow: ["/admin", "/api/", "/my-list", "/trap/"] },
      { userAgent: "Googlebot-Image", allow: "/" },
      { userAgent: "Bingbot", allow: "/", disallow: ["/admin", "/api/", "/my-list"] },
      { userAgent: "DuckDuckBot", allow: "/", disallow: ["/admin", "/api/"] },
      { userAgent: "Twitterbot", allow: "/" },
      { userAgent: "TelegramBot", allow: "/" },
      { userAgent: "facebookexternalhit", allow: "/" },
    ],
    sitemap: `${origin}/sitemap.xml`,
    host: origin,
  };
}
