import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Liveness probe for the platform (Koyeb health check).
 *
 * It is deliberately trivial — no database, no cache, no environment details —
 * and it is the only path exempt from `ORIGIN_AUTH_SECRET`, because health
 * checks reach the container directly instead of going through Cloudflare.
 */
export function GET() {
  return NextResponse.json(
    { ok: true },
    { status: 200, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } }
  );
}

export function HEAD() {
  return new NextResponse(null, {
    status: 200,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}
