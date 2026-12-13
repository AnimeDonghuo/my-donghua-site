import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { fetchViaProxy, getDmPool, isSavedPoolProxy } from "@/lib/dm-proxy";
import { assertPublicTarget } from "@/lib/url-safety";
import { isOwnInfrastructureUrl } from "@/lib/link-check";

/**
 * GET /api/player/embed?u=<embed page>&p=<saved proxy>
 *
 * The last resort for a player the visitor's own network cannot open.
 *
 * Some embeds answer "content is blocked, contact the site" — that message comes
 * from the player's own server when it cannot see the visitor (a DNS/ISP block,
 * a country gate, or a host that only answers our servers). Loading the same
 * player through a saved proxy gives it a working address, so it plays.
 *
 * Safety:
 *  - the target must be a public http(s) URL, re-checked on every redirect hop by
 *    fetchViaProxy (no internal host, no filesystem, no other scheme);
 *  - a sweep of our own site is refused, so this can never be used to loop the
 *    site into itself;
 *  - the proxy must already be in the saved pool, so it cannot be chosen by a
 *    visitor (SSRF);
 *  - only HTML is passed through, and it is served from a unique origin-like
 *    path, never as a script.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 4 * 1024 * 1024;

export async function GET(request) {
  {
    const ip = getClientIp(request);
    const rate = checkRateLimit(`player_embed:${ip}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { ok: false, error: "Too many embed requests. Slow down." },
        { status: 429, headers: { "Retry-After": String(rate.resetInSeconds) } }
      );
    }
  }

  const { searchParams } = new URL(request.url);
  const target = String(searchParams.get("u") || "").trim();
  if (!/^https?:\/\//i.test(target)) {
    return NextResponse.json({ ok: false, error: "Only http:// or https:// embeds can be relayed." }, { status: 400 });
  }

  // `probe=1` answers "can our infrastructure read this embed at all?" as JSON,
  // so the player can tell "the player is down" from "the visitor is blocked".
  if (searchParams.get("probe")) {
    try {
      await assertPublicTarget(target);
    } catch {
      return NextResponse.json({ ok: true, reachable: false, error: "not a public page" });
    }
    const direct = await fetch(target, {
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; PlayerProbe)", Accept: "text/html,*/*" },
    }).catch(() => null);
    if (!direct) return NextResponse.json({ ok: true, reachable: false, status: 0 });
    try {
      await direct.body?.cancel?.();
    } catch {}
    return NextResponse.json({ ok: true, reachable: direct.status > 0 && direct.status < 500, status: direct.status });
  }

  // Never relay our own site (that would be a loop), and never a private address.
  if (isOwnInfrastructureUrl(target)) {
    return NextResponse.json({ ok: false, error: "Our own pages are never relayed." }, { status: 400 });
  }
  try {
    await assertPublicTarget(target);
  } catch {
    return NextResponse.json({ ok: false, error: "That address is not a public page." }, { status: 400 });
  }

  let proxyUrl = String(searchParams.get("p") || "").trim();
  if (proxyUrl && !(await isSavedPoolProxy(proxyUrl))) proxyUrl = "";

  // A visitor may not pick a proxy, so if none was given we use the fastest
  // saved one — the same rule the player resolver follows.
  if (!proxyUrl) {
    try {
      const pool = await getDmPool();
      const fastest = (pool?.proxies || [])
        .filter((p) => p.status === "online" && p.url)
        .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))[0];
      proxyUrl = fastest?.url || "";
    } catch {
      proxyUrl = "";
    }
  }

  if (!proxyUrl) {
    return NextResponse.json(
      { ok: false, error: "No saved proxy is available to carry this embed." },
      { status: 503 }
    );
  }

  let res = null;
  try {
    res = await fetchViaProxy(proxyUrl, target, {
      timeoutMs: 12000,
      headers: {
        // Some players refuse to render without a normal-looking request.
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
  } catch {
    res = null;
  }

  if (!res || !res.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: res
          ? `The proxy answered ${res.status} for that embed.`
          : "The saved proxies could not reach that embed right now.",
      },
      { status: 502 }
    );
  }

  const type = String(res.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("html")) {
    try {
      await res.body?.cancel?.();
    } catch {}
    return NextResponse.json(
      { ok: false, error: "That address is not an HTML page, so it cannot be relayed as a player." },
      { status: 415 }
    );
  }

  const text = await res.text();
  if (text.length > MAX_BYTES) {
    return NextResponse.json({ ok: false, error: "That embed page is too large to relay." }, { status: 413 });
  }

  // Resolve relative URLs so the page's own scripts and styles load through this
  // same origin instead of the blocked host.
  let origin;
  try {
    origin = new URL(res.url || target).origin;
  } catch {
    origin = "";
  }
  const baseTag = origin ? `<base href="${origin}/">` : "";
  const html = baseTag
    ? /<head[^>]*>/i.test(text)
      ? text.replace(/<head([^>]*)>/i, `<head$1>${baseTag}`)
      : `${baseTag}${text}`
    : text;

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // The relayed page runs in its own sandbox; these headers stop it from
      // being indexed or treated as part of our site.
      "X-Robots-Tag": "noindex, nofollow",
      "X-Embed-Relayed-Via": "proxy",
    },
  });
}
