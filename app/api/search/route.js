import { NextResponse } from "next/server";
import { publicError } from "@/lib/public-data";
import { getSeriesCatalog } from "@/data/catalog";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { matchCatalogItems } from "@/lib/search-match";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    // Anti-scrape / anti-abuse: 40 searches per minute per IP
    const ip = getClientIp(request);
    const rate = checkRateLimit(`search:${ip}`, 40, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json({ results: [] }, { status: 429 });
    }

    const { searchParams } = new URL(request.url);
    const q = (searchParams.get("q") || "").trim().slice(0, 120);

    if (!q) {
      return NextResponse.json({ results: [] });
    }

    const catalog = await getSeriesCatalog();
    const matched = matchCatalogItems(catalog, q).slice(0, 8);

    const results = matched.map((item) => {
      const isMovie = item.contentType === "movie" || item.type === "Movie";
      return {
        slug: item.slug,
        title: item.title,
        altTitle: item.altTitle || "",
        cover: item.cover || "",
        contentType: isMovie ? "movie" : "series",
        status: item.status || "Ongoing",
        releaseYear: item.releaseYear || "",
        rating: item.rating || "9.0",
        episodesCount: isMovie ? 0 : (item.episodes || []).length,
      };
    });

    // Cheap edge caching: identical queries are served from the CDN, sparing the
    // 0.1 vCPU container (search is the most-hit read-only endpoint).
    return NextResponse.json(
      { results },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" } }
    );
  } catch (e) {
    return NextResponse.json({ results: [], error: publicError(e, "Search unavailable") }, { status: 500 });
  }
}
