import { NextResponse } from "next/server";
import { getSeriesCatalog } from "@/data/catalog";
import { matchCatalogItems } from "@/lib/search-match";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const q = (searchParams.get("q") || "").trim();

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

    return NextResponse.json({ results });
  } catch (e) {
    return NextResponse.json({ results: [], error: e.message }, { status: 500 });
  }
}
