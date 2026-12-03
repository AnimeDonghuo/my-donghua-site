import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { searchMetadata } from "@/lib/metadata-importer";
import { fetchSourcePage } from "@/lib/source-reader";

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
    // Page mode: the pasted address is FETCHED here (the browser cannot read a
    // cross-origin page), then read for title/poster/blurb/totals. Pasted HTML is
    // accepted as-is. Never invents a poster or a count when the page is blocked.
    if (provider === "page" || provider === "source") {
      const looksLikeHtml = /<\s*(?:!doctype|html|head|body|div|meta|a\b)/i.test(query.slice(0, 4000));
      if (looksLikeHtml) {
        const results = await searchMetadata("page", query);
        return NextResponse.json({ results, via: "pasted html" });
      }
      if (!/^https?:\/\//i.test(query.trim())) {
        return NextResponse.json(
          { results: [], error: "Paste the full page link (https://…) or its HTML source." },
          { status: 400 }
        );
      }
      const page = await fetchSourcePage(query.trim());
      if (!page.text || page.text.trim().length < 80) {
        return NextResponse.json(
          {
            results: [],
            error: "That page could not be opened from the server. Open it in your browser, view source, and paste the HTML instead.",
          },
          { status: 422 }
        );
      }
      const results = await searchMetadata("page", page.text);
      return NextResponse.json({ results, via: page.via });
    }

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
