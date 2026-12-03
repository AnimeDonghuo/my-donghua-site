import { NextResponse } from "next/server";
import { handleWebhookUpdate, WEBHOOK_BUILD_ID } from "@/lib/telegram-webhook-handler";

export const runtime = "nodejs";

/**
 * Browser-friendly status for the webhook URL. Telegram only ever POSTs
 * here; a GET (e.g. opening the URL in a browser) just confirms the
 * endpoint is alive instead of showing a scary 405.
 */
export async function GET() {
  return NextResponse.json({
    ok: true,
    build: WEBHOOK_BUILD_ID,
    note: "Webhook endpoint is live. Telegram delivers bot messages here (POST) — no browser access needed.",
  });
}

/**
 * Fallback delivery address (no secret in the path). The registration now
 * uses /api/telegram/webhook/t/<secret> instead, because a path always
 * survives proxies that mangle query strings — this route keeps working
 * for any older registration.
 */
export async function POST(request) {
  return handleWebhookUpdate(request, null);
}
