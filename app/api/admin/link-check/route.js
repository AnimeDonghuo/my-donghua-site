import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { inspectLink } from "@/lib/link-check";
import { isSavedPoolProxy } from "@/lib/dm-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/admin/link-check
 *
 * Admin-only link inspector: opens ONE URL (directly or through one proxy from
 * our own pool), follows its redirect chain the way a browser would, and returns
 * where it really lands.
 *
 * Body: { url: string, proxy?: string }
 *   proxy must already exist in the saved pool (no arbitrary tunnels).
 */
export async function POST(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const ip = getClientIp(request);
  const rate = checkRateLimit(`link_check:${ip}`, 40, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: `Slow down — try again in ${rate.resetInSeconds}s.` },
      { status: 429, headers: { "Retry-After": String(rate.resetInSeconds), "Cache-Control": "no-store" } }
    );
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body." }, { status: 415, headers: { "Cache-Control": "no-store" } });
  }

  const rawUrl = String(body?.url || "").trim();
  const proxyUrl = String(body?.proxy || "").trim();

  if (!rawUrl) {
    return NextResponse.json({ error: "Paste a link to check." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (rawUrl.length > 2048) {
    return NextResponse.json({ error: "Link is too long." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (!/^https?:\/\//i.test(rawUrl)) {
    return NextResponse.json(
      { error: "Only http:// or https:// links can be checked." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (proxyUrl) {
    // SSRF guard: an admin-typed proxy must be one we already saved to the pool.
    const allowed = await isSavedPoolProxy(proxyUrl);
    if (!allowed) {
      return NextResponse.json(
        { error: "That proxy is not in the saved pool. Add it first, then check again." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  const result = await inspectLink(rawUrl, { proxyUrl: proxyUrl || null });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
