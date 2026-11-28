import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { searchAniList, searchMyAnimeList } from "@/lib/metadata-importer";

export const runtime = "nodejs";

export async function GET(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const provider = searchParams.get("provider") || "anilist";
  const query = searchParams.get("q") || "";

  if (!query.trim()) {
    return NextResponse.json({ results: [] });
  }

  try {
    let results = [];
    if (provider.toLowerCase() === "mal" || provider.toLowerCase() === "myanimelist") {
      results = await searchMyAnimeList(query);
    } else {
      results = await searchAniList(query);
    }

    return NextResponse.json({ results });
  } catch (e) {
    console.error("Metadata import API error:", e.message);
    return NextResponse.json(
      { error: `Import search failed: ${e.message}`, results: [] },
      { status: 500 }
    );
  }
}
