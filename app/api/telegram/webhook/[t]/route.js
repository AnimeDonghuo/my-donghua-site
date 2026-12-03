import { handleWebhookUpdate, WEBHOOK_BUILD_ID } from "@/lib/telegram-webhook-handler";

export const runtime = "nodejs";

/**
 * Primary webhook delivery address: the secret token travels in the PATH
 * (/api/telegram/webhook/t/<secret>). Query strings can be lost by
 * intermediaries; paths cannot — so the secret always arrives intact.
 * (Telegram may additionally append ?secret_token=…; the handler accepts
 * either form.)
 */
export async function GET() {
  return new Response(
    JSON.stringify({
      ok: true,
      build: WEBHOOK_BUILD_ID,
      note: "Webhook endpoint is live (secret-in-path variant).",
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

export async function POST(request, { params }) {
  const { t } = await params;
  return handleWebhookUpdate(request, t);
}
