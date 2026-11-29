import { getPublicSiteConfig } from "@/lib/site-config";

export const dynamic = "force-dynamic";

export default async function manifest() {
  const site = await getPublicSiteConfig({ fresh: true });
  const name = site.siteName || "Anime Donghuo";
  const shortName = name.replace(/\s+/g, "").slice(0, 15) || "Donghua";

  return {
    name,
    short_name: shortName,
    start_url: "/",
    display: "standalone",
    background_color: "#09090b",
    theme_color: "#ea580c",
    orientation: "portrait-primary",
    description:
      site.description ||
      `Stream and download original Chinese 3D & 2D Donghua anime series in Ultra HD 4K on ${name}.`,
    scope: "/",
    categories: ["entertainment", "video"],
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any maskable",
      },
      {
        src: "/icon.svg",
        sizes: "192x192",
        type: "image/svg+xml",
      },
      {
        src: "/icon.svg",
        sizes: "512x512",
        type: "image/svg+xml",
      },
    ],
  };
}
