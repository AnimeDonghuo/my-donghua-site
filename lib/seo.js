import { getPublicSiteConfig } from "@/lib/site-config";

/** Static public routes that Google should always index. */
export const PUBLIC_STATIC_ROUTES = [
  { path: "/", changeFrequency: "hourly", priority: 1.0 },
  { path: "/movies", changeFrequency: "daily", priority: 0.9 },
  { path: "/download", changeFrequency: "weekly", priority: 0.6 },
  { path: "/about", changeFrequency: "monthly", priority: 0.5 },
  { path: "/contact", changeFrequency: "monthly", priority: 0.4 },
  { path: "/dmca", changeFrequency: "yearly", priority: 0.3 },
  { path: "/privacy", changeFrequency: "yearly", priority: 0.3 },
  { path: "/terms", changeFrequency: "yearly", priority: 0.3 },
  { path: "/disclaimer", changeFrequency: "yearly", priority: 0.3 },
  { path: "/guidelines", changeFrequency: "yearly", priority: 0.3 },
  { path: "/cookies", changeFrequency: "yearly", priority: 0.3 },
];

/** Normalizes the configured site URL into a metadataBase-safe origin. */
export function getSiteOrigin(siteUrl) {
  const raw = String(siteUrl || "").trim();
  if (!raw) return "https://localhost:3000";
  const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    return new URL(withProto).origin;
  } catch {
    return "https://localhost:3000";
  }
}

export function absoluteUrl(pathname = "/", origin) {
  const base = origin ? getSiteOrigin(origin) : getSiteOrigin((process.env.NEXT_PUBLIC_SITE_URL || "").trim());
  try {
    return new URL(pathname, base).toString();
  } catch {
    return `${base}${pathname}`;
  }
}

/**
 * Shared Google-friendly metadata block (canonical + keywords + OG + Twitter + robots directives).
 */
export async function buildPageMetadata({
  title,
  description,
  path = "/",
  images = [],
  type = "website",
  keywords = [],
  noIndex = false,
  publishedTime,
  series,
} = {}) {
  const site = await getPublicSiteConfig();
  const origin = getSiteOrigin(site.siteUrl);
  const canonical = absoluteUrl(path, origin);
  const ogImages = (images.filter(Boolean).length ? images.filter(Boolean) : ["/icon.svg"]).map(
    (img) => (img.startsWith("http") ? img : absoluteUrl(img, origin))
  );

  const keywordsList = [
    ...keywords,
    site.siteName,
    "donghua",
    "watch donghua online",
    "chinese anime",
    "donghua 4K",
    "donghua english subtitles",
    "3D donghua",
    "donghua streaming",
    "download donghua",
  ].filter(Boolean);

  return {
    metadataBase: new URL(origin),
    title,
    description,
    keywords: Array.from(new Set(keywordsList)),
    alternates: { canonical },
    robots: noIndex
      ? { index: false, follow: false }
      : {
          index: true,
          follow: true,
          "max-image-preview": "large",
          "max-snippet": -1,
          "max-video-preview": -1,
        },
    openGraph: {
      type,
      url: canonical,
      title,
      description,
      siteName: site.siteName,
      locale: "en_US",
      images: ogImages.map((url) => ({ url, alt: `${title} — ${site.siteName}` })),
      ...(publishedTime ? { publishedTime } : {}),
      ...(series ? { "tv:show_name": series } : {}),
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ogImages,
    },
  };
}

/** Site-wide WebSite + SearchAction (Google sitelinks searchbox). */
export function websiteJsonLd(site) {
  const origin = getSiteOrigin(site.siteUrl);
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: site.siteName,
    alternateName: `${site.siteName} — Donghua Streaming`,
    url: origin,
    description: site.description,
    inLanguage: "en",
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${origin}/?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
    publisher: organizationJsonLd(site),
  };
}

export function organizationJsonLd(site) {
  const origin = getSiteOrigin(site.siteUrl);
  return {
    "@type": "Organization",
    name: site.siteName,
    url: origin,
    logo: {
      "@type": "ImageObject",
      url: `${origin}/icon.svg`,
    },
    ...(site.telegramChannelUrl
      ? { sameAs: [site.telegramChannelUrl].filter(Boolean) }
      : {}),
    ...(site.contactEmail ? { email: site.contactEmail } : {}),
  };
}

export function breadcrumbJsonLd(items) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
}
