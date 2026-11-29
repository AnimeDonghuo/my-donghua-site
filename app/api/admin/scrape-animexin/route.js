import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { scrapeAnimexinPage } from "@/lib/animexin-scraper";

export const runtime = "nodejs";

/**
 * POST /api/admin/scrape-animexin
 * Body: { url: "https://animexin.dev/.../", html?: "..." }
 * Admin-only endpoint that scrapes an AnimeXin episode/movie URL and extracts:
 *   1. Hardsub English Dailymotion AX -> Dailymotion (Fast HD)
 *   2. Hardsub English Odysee AX      -> ODYSEE
 *   3. Hardsub English Rumble AX      -> Rumble
 *   4. Hardsub English Ok.ru          -> Hardsub English Ok.ru
 * (plus `allMirrors` so the admin can also see/toggle any other mirror from
 * "Select Video Server" if desired).
 */
export async function POST(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const url = String(body.url || "").trim();
    const html = String(body.html || "").trim();

    if (!url && !html) {
      return NextResponse.json(
        { error: "Please paste an AnimeXin episode or movie link." },
        { status: 400 }
      );
    }

    const result = await scrapeAnimexinPage(url, html);

    if (!result.allMirrors.length) {
      return NextResponse.json(
        {
          error:
            "No video servers were found on that page. Make sure you pasted a direct AnimeXin episode/watch link (not a series overview page).",
        },
        { status: 422 }
      );
    }

    return NextResponse.json({
      ok: true,
      ...result,
    });
  } catch (e) {
    return NextResponse.json(
      { error: e.message || "Failed to scrape AnimeXin page" },
      { status: 500 }
    );
  }
}
