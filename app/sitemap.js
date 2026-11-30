import { getSeriesCatalog } from "@/data/catalog";
import { getPublicSiteConfig } from "@/lib/site-config";
import { getSiteOrigin, PUBLIC_STATIC_ROUTES } from "@/lib/seo";

// Cached for an hour at the edge: Google re-reads it rarely, and this keeps the
// 0.1 vCPU container free instead of rebuilding the sitemap on every crawl.
export const revalidate = 3600;

/**
 * Dynamic XML sitemap for Google Search Console.
 *
 * Includes every public landing page, every series/movie page and every
 * single episode/part watch page so Google can index the full catalogue.
 */
export default async function sitemap() {
  const [site, catalog] = await Promise.all([getPublicSiteConfig(), getSeriesCatalog()]);
  const origin = getSiteOrigin(site.siteUrl);
  const now = new Date();

  const entries = PUBLIC_STATIC_ROUTES.map((route) => ({
    url: `${origin}${route.path}`,
    lastModified: now,
    changeFrequency: route.changeFrequency,
    priority: route.priority,
  }));

  // Hard safety cap so a giant catalogue can never blow up the render time
  const MAX_URLS = 4000;
  const items = Array.isArray(catalog) ? catalog.slice(0, 900) : [];

  for (const series of items) {
    if (!series?.slug) continue;

    const isMovie = series.contentType === "movie" || series.type === "Movie";
    const lastModified = series.updatedAt ? new Date(series.updatedAt) : now;

    entries.push({
      url: `${origin}/series/${series.slug}`,
      lastModified,
      changeFrequency: "daily",
      priority: series.featured ? 0.9 : 0.8,
    });

    const episodes = Array.isArray(series.episodes) ? series.episodes : [];
    for (const ep of episodes) {
      if (entries.length >= MAX_URLS) break;
      const number = Number(ep?.number || 0);
      if (!number) continue;
      entries.push({
        url: `${origin}/watch/${series.slug}/${number}`,
        lastModified: ep?.addedAt ? new Date(ep.addedAt) : lastModified,
        changeFrequency: isMovie ? "monthly" : "weekly",
        priority: isMovie ? 0.7 : 0.75,
      });
    }
    if (entries.length >= MAX_URLS) break;
  }

  return entries.slice(0, MAX_URLS);
}
