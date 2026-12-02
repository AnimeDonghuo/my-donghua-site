import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { inspectLink, isOwnInfrastructureUrl, listSweepHosts } from "@/lib/link-check";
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
 * Body: { url: string, proxy?: string, mode?: "single" | "all" }
 *   proxy must already exist in the saved pool (no arbitrary tunnels).
 * Body also accepts `hold` (0-8000 ms): after the page loads, wait that long and
 *   request it once more on the same route to prove the proxy keeps the session
 *   alive instead of answering once and dying.
 *   mode "all" (proxy sweep) is only accepted for our own site / player / mirror
 *   hosts — see isOwnInfrastructureUrl. Sweeping a stranger's link with every proxy
 *   would be traffic inflation, so it is refused there by design.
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
  const mode = String(body?.mode || "single").toLowerCase();
  const holdMs = Math.max(0, Math.min(8000, Number(body?.hold) || 0));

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

  const sweepAllowed = isOwnInfrastructureUrl(rawUrl);
  if (mode === "all" && !sweepAllowed) {
    return NextResponse.json(
      {
        ok: false,
        sweepBlocked: true,
        error:
          "A proxy sweep is only allowed for our own site, player and mirror hosts. Single checks work for any link.",
        chain: [],
      },
      { status: 403, headers: { "Cache-Control": "no-store" } }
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

  const result = await inspectLink(rawUrl, { proxyUrl: proxyUrl || null, holdMs });
  return NextResponse.json(
    { ...result, multiProxyAllowed: sweepAllowed, sweepHosts: listSweepHosts() },
    { headers: { "Cache-Control": "no-store" } }
  );
}
