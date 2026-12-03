import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { searchMetadata } from "@/lib/metadata-importer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const provider = searchParams.get("provider") || "all";
  const query = searchParams.get("q") || "";

  if (!query.trim()) {
    return NextResponse.json({ results: [] });
  }

  try {
    const results = await searchMetadata(provider, query);
    return NextResponse.json({ results });
  } catch (e) {
    console.error("Metadata import API error:", e.message);
    return NextResponse.json(
      { error: `Import search failed: ${e.message}`, results: [] },
      { status: 500 }
    );
  }
}
