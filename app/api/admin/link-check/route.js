import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  detectReferralAttribution,
  inspectLink,
  isOwnInfrastructureUrl,
  listSweepHosts,
} from "@/lib/link-check";
import { isSavedPoolProxy } from "@/lib/dm-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Sweep decisions per URL (5 min) so a 30-proxy run resolves the link once, not 30 times.
const sweepDecisions = new Map();
const SWEEP_DECISION_TTL_MS = 5 * 60 * 1000;

async function decideSweep(url) {
  if (isOwnInfrastructureUrl(url)) return { allowed: true, reason: "" };

  const ownAttribution = detectReferralAttribution(url);
  if (ownAttribution.detected) {
    return { allowed: false, reason: `Proxy sweep refused: ${ownAttribution.reason}.` };
  }

  const cached = sweepDecisions.get(url);
  if (cached && Date.now() - cached.at < SWEEP_DECISION_TTL_MS) return cached;

  // Resolve once, then make sure no hop in the chain carries attribution either.
  const probe = await inspectLink(url, { timeoutMs: 9000, maxHops: 6 });
  const hops = [...(probe.chain || []).map((h) => h.location || h.url), probe.finalUrl].filter(Boolean);
  const tainted = hops.map((hop) => detectReferralAttribution(hop)).find((d) => d.detected);
  if (tainted) {
    const decision = {
      allowed: false,
      at: Date.now(),
      reason: `Proxy sweep refused: this link redirects to a URL with ${tainted.reason}.`,
    };
    sweepDecisions.set(url, decision);
    return decision;
  }

  const decision = { allowed: true, at: Date.now(), reason: "" };
  sweepDecisions.set(url, decision);
  return decision;
}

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
 *   mode "all" (proxy sweep) is accepted for our own hosts and for any link that
 *   carries no referral/affiliate attribution: the link is resolved once, every hop
 *   is inspected, and a chain that ends on (or passes through) a `tag=`-style
 *   affiliate URL is refused with 403 + `sweepBlocked`. A reachability sweep is a
 *   check; a sweep that credits someone is traffic inflation, so it stops there.
 */
export async function POST(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const ip = getClientIp(request);
  // A full-pool sweep is one request per proxy (~1.2 s apart), so the window has to
  // cover a few hundred proxies without tripping; it is admin-only either way.
  const rate = checkRateLimit(`link_check:${ip}`, 400, 60 * 1000);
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
  if (mode === "all") {
    const decision = await decideSweep(rawUrl);
    if (!decision.allowed) {
      return NextResponse.json(
        { ok: false, sweepBlocked: true, error: decision.reason, chain: [] },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  if (proxyUrl) {
    // SSRF guard: an admin-typed proxy must be one we already saved to the pool.
    // The message says which proxy and what to do, instead of failing the whole
    // sweep silently — that is what made "Recheck" look like it did nothing.
    const allowed = await isSavedPoolProxy(proxyUrl);
    if (!allowed) {
      return NextResponse.json(
        {
          ok: false,
          proxySkipped: true,
          proxy: proxyUrl,
          error:
            "This proxy is not in the saved pool (or points at a private address), so the server will not tunnel through it. Add it to the pool, then sweep again.",
          chain: [],
        },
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
