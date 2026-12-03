import { NextResponse } from "next/server";
import crypto from "crypto";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Setting from "@/models/Setting";
import { getTelegramConfig, getSiteUrl } from "@/lib/telegram";
import { WEBHOOK_BUILD_ID, parseProxyList } from "@/lib/telegram-webhook-handler";
import {
  loadDmPool,
  addAndCheckProxy,
  checkAllProxies,
  checkProxy,
  normalizeProxyUrl,
  removeProxy,
  clearProxies,
  checkDirect,
  setDirectStatus,
  setWebhookStatus,
  readWebhookHit,
  sweepOfflineProxies,
} from "@/lib/dm-proxy";

export const runtime = "nodejs";
// A chunk of a big list must finish comfortably inside the platform limit.
export const maxDuration = 300;

/**
 * A batch of proxies is checked in parts. The panel sends the whole list once
 * (up to 50k lines); the server checks as many as fit in one short slice and
 * hands back a cursor, so the browser keeps the run going without holding a
 * request open and without flooding the box.
 */
const CHECK_CHUNK_MS = 20000;

async function readTgSettings() {
  const doc = await Setting.findOne({ key: "telegram_settings" }).lean();
  return doc?.value || {};
}

async function writeTgSettings(value) {
  await Setting.findOneAndUpdate({ key: "telegram_settings" }, { value }, { upsert: true });
}

export async function GET(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    // Fire-and-forget daily tidy-up: offline proxies are re-checked and ones that
    // have been dead for over a day are discarded. It never blocks this response.
    sweepOfflineProxies({ sliceMs: 8000 }).catch(() => {});
    const pool = await loadDmPool();
    const tg = await readTgSettings();
    return NextResponse.json({
      direct: pool.direct,
      proxies: pool.proxies,
      webhook: pool.webhook,
      webhookSecretSet: Boolean(tg.webhookSecret),
      webhookHit: await readWebhookHit(),
      ownerEnvSet: Boolean(process.env.TELEGRAM_OWNER_ID),
      envOwnerId: String(process.env.TELEGRAM_OWNER_ID || "").trim(),
      ownerChatId: String(tg.ownerChatId || "").trim(),
      loginCode: String(tg.loginCode || "").trim(),
      claimedChatId: tg.proxyAdminChatId || "",
      siteUrl: await getSiteUrl(),
      buildId: WEBHOOK_BUILD_ID,
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

export async function POST(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const body = await request.json();
    const { action } = body;

    // Add a proxy — auto-saves ONLY if it can reach Dailymotion right now
    if (action === "add") {
      const result = await addAndCheckProxy(body.url);
      if (!result.saved) {
        return NextResponse.json({
          ok: false,
          error: result.error || `Proxy rejected: cannot reach Dailymotion (${result.result?.error || "unknown"})`,
          result,
        });
      }
      return NextResponse.json({
        ok: true,
        message: `Proxy saved — reaches Dailymotion in ${result.result.latencyMs}ms.`,
        entry: result.entry,
      });
    }

    // Re-check every saved proxy now
    if (action === "check_all") {
      const { pool, online, total } = await checkAllProxies();
      return NextResponse.json({
        ok: true,
        message: `Checked ${total} proxy${total === 1 ? "" : "es"}: ${online} online, ${total - online} offline.`,
        proxies: pool.proxies,
      });
    }

    // Test direct (no proxy) reachability to Dailymotion
    if (action === "check_direct") {
      const r = await checkDirect();
      const pool = await setDirectStatus({
        ok: r.reachable,
        latencyMs: r.latencyMs,
        error: r.error,
        status: r.status,
      });
      return NextResponse.json({
        ok: r.reachable,
        message: r.reachable ? `Direct access works (${r.latencyMs}ms).` : `Direct access FAILED: ${r.error}`,
        direct: pool.direct,
      });
    }

    if (action === "remove") {
      const { pool } = await removeProxy(body.url);
      return NextResponse.json({ ok: true, proxies: pool.proxies });
    }

    if (action === "clear") {
      const { pool } = await clearProxies();
      return NextResponse.json({ ok: true, proxies: pool.proxies });
    }

    // Set / clear the bot owner chat id directly from the admin panel.
    // Priority: panel value (this) > TELEGRAM_OWNER_ID env > /admin claim.
    if (action === "set_owner") {
      const raw = String(body.ownerChatId || "").trim();
      if (raw && !/^\d+$/.test(raw)) {
        return NextResponse.json({ ok: false, error: "Owner chat id must be a number (find yours via @userinfobot)." }, { status: 400 });
      }
      const tg = await readTgSettings();
      await writeTgSettings({ ...tg, ownerChatId: raw });
      return NextResponse.json({
        ok: true,
        ownerChatId: raw,
        message: raw ? `Owner set to chat #${raw} — only that chat can use the bot.` : "Owner cleared.",
      });
    }

    // Bulk check from the panel: raw text (uploaded file or pasted lines), one
    // proxy per line, ANY size. The whole list is accepted; a slice is checked
    // per call and `nextIndex` says where the next slice starts, so 25k lines are
    // worked through in ordered parts instead of one 30-line teaser.
    if (action === "check_file") {
      const all = [...new Set(parseProxyList(String(body.text || "")))];
      if (!all.length) {
        return NextResponse.json({ ok: false, error: "No proxy URLs found — use one per line: http://host:port" }, { status: 400 });
      }
      const start = Math.max(0, Number(body.start) || 0);
      const slice = all.slice(start);
      if (!slice.length) {
        return NextResponse.json({ ok: true, total: all.length, checked: 0, nextIndex: all.length, done: true, lines: [], good: 0 });
      }

      const { checkProxyList } = await import("@/lib/dm-proxy");
      const run = await checkProxyList(slice, { sliceMs: CHECK_CHUNK_MS });

      const good = [...run.results.entries()]
        .filter(([, r]) => r.reachable)
        .map(([url, r]) => ({ url, latencyMs: r.latencyMs }));

      // Build the per-proxy status lines the panel shows (same wording as the
      // link checker: what happened, how fast, and whether it was saved).
      const lines = [];
      for (const url of run.checked) {
        const r = run.results.get(url);
        if (r?.reachable) {
          lines.push(`✅ ${url} — reached Dailymotion · ${r.latencyMs}ms (saved)`);
        } else {
          const why =
            r?.reason === "timeout"
              ? "no answer in time"
              : r?.reason === "dead"
              ? "connection refused / host down"
              : r?.reason === "blocked"
              ? "proxy answered but Dailymotion refused it"
              : r?.error || "cannot reach Dailymotion";
          lines.push(`❌ ${url} — ${why}`);
        }
      }

      if (good.length) {
        const { saveProxiesBatch } = await import("@/lib/dm-proxy");
        await saveProxiesBatch(good);
      }

      const nextIndex = start + run.checked.length;
      const done = nextIndex >= all.length;
      lines.push(
        `Progress: ${nextIndex} of ${all.length} checked — ${run.reachable} reached Dailymotion and were saved.${
          done ? " Finished." : ` Continuing from #${nextIndex + 1}…`
        }`
      );

      return NextResponse.json({
        ok: true,
        total: all.length,
        checked: run.checked.length,
        checkedTotal: nextIndex,
        nextIndex,
        done,
        good: run.reachable,
        lines,
        message: done
          ? `Checked all ${all.length} proxy${all.length === 1 ? "" : "es"}; ${run.reachable} in this last part reached Dailymotion and were saved.`
          : `Checked ${nextIndex}/${all.length} — continuing…`,
      });
    }

    // Self-check: does the health checker itself work from this container? If
    // direct Dailymotion is unreachable here, every proxy would look dead and
    // the sweep would wrongly discard good ones. The UI warns instead.
    if (action === "self_test") {
      const r = await checkDirect();
      return NextResponse.json({
        ok: true,
        containerCanReachProbe: r.reachable,
        latencyMs: r.latencyMs || 0,
        error: r.error || "",
        message: r.reachable
          ? `The checker itself works — this server reached Dailymotion in ${r.latencyMs}ms.`
          : "This server cannot reach Dailymotion directly, so proxy verdicts are unreliable right now. Nothing will be discarded on this basis.",
      });
    }

    // Tidy the saved pool: re-check only the offline ones, and discard any that
    // have been failing for more than a day.
    if (action === "sweep") {
      const out = await sweepOfflineProxies({ force: body.force === true });
      const pool = await loadDmPool();
      return NextResponse.json({
        ok: true,
        blocked: Boolean(out.blocked),
        message: out.blocked
          ? out.message
          : out.skipped
          ? `Sweep not due yet — ${out.dropped.length} dead proxy(ies) discarded.`
          : `Re-checked ${out.checked} offline proxy(ies): ${out.online} came back online, ${out.dropped.length} discarded for being dead over a day.`,
        ...out,
        proxies: pool.proxies,
      });
    }

    // One proxy, one verdict — used by the per-row re-check button.
    if (action === "check_one") {
      const url = normalizeProxyUrl(body.url);
      if (!url) return NextResponse.json({ ok: false, error: "Invalid proxy URL" }, { status: 400 });
      const r = await checkProxy(url);
      return NextResponse.json({
        ok: r.reachable,
        url,
        reachable: r.reachable,
        reason: r.reason || (r.reachable ? "ok" : "error"),
        latencyMs: r.latencyMs || 0,
        error: r.error || "",
        message: r.reachable
          ? `${url} is online (${r.latencyMs}ms).`
          : `${url} is offline — ${r.reason === "timeout" ? "no answer in time" : r.reason === "dead" ? "connection refused" : r.error || "unreachable"}.`,
      });
    }

    // Set / clear the shared bot login code (used by /login <code>)
    if (action === "set_login_code") {
      const raw = String(body.loginCode || "").trim();
      if (raw && raw.length < 3) {
        return NextResponse.json({ ok: false, error: "Login code must be at least 3 characters." }, { status: 400 });
      }
      const tg = await readTgSettings();
      await writeTgSettings({ ...tg, loginCode: raw });
      return NextResponse.json({
        ok: true,
        message: raw ? `Login code set — send /login ${raw} to the bot to become the owner.` : "Login code cleared (default 'AYU' applies).",
      });
    }

    // Ask Telegram what webhook is registered — and make sure it ALWAYS
    // matches this server:
    //  • nothing registered (new bot token, dropped registration) →
    //    register fresh, dropping the stale backlog
    //  • a foreign/stale registration (e.g. set via BotFather without a
    //    secret token, or pointing at an old URL) → replace it with this
    //    server's own registration (fresh secret), keeping pending updates
    // So merely opening the admin panel (re)connects the bot, no matter
    // what state Telegram is in.
    if (action === "webhook_info") {
      const config = await getTelegramConfig();
      if (!config.token) {
        return NextResponse.json({ ok: false, error: "No bot token saved yet." });
      }
      const infoRes = await fetch(`https://api.telegram.org/bot${config.token}/getWebhookInfo`);
      const infoData = await infoRes.json();
      if (!infoData.ok) {
        return NextResponse.json({ ok: false, error: infoData.description || "getWebhookInfo failed" });
      }
      const registeredUrl = String(infoData.result?.url || "");
      const tg = await readTgSettings();
      let secret = String(tg.webhookSecret || "").trim();
      if (!secret) secret = crypto.randomBytes(18).toString("hex");
      const siteUrl = await getSiteUrl();
      const webhookUrl = `${siteUrl}/api/telegram/webhook/t/${secret}`;
      const setRes = await fetch(`https://api.telegram.org/bot${config.token}/setWebhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: webhookUrl,
          secret_token: secret,
          allowed_updates: ["message"],
          drop_pending_updates: !registeredUrl,
        }),
      });
      const setData = await setRes.json();
      if (!setData.ok) {
        return NextResponse.json({
          ok: false,
          error: `Webhook (re)registration failed: ${setData.description || "setWebhook rejected"}`,
        });
      }
      await writeTgSettings({ ...tg, webhookSecret: secret });
      setWebhookStatus({ configured: true, url: webhookUrl, lastSet: Date.now() });
      // Also identify the bot itself, so you can verify you're chatting the right one
      let botUsername = "";
      try {
        const meRes = await fetch(`https://api.telegram.org/bot${config.token}/getMe`);
        const meData = await meRes.json();
        botUsername = meData?.result?.username || "";
      } catch {
        // best-effort
      }
      return NextResponse.json({
        ok: true,
        url: webhookUrl,
        autoConnected: !registeredUrl,
        reSynced: Boolean(registeredUrl) && registeredUrl !== webhookUrl,
        pendingUpdates: infoData.result?.pending_update_count ?? 0,
        lastError: infoData.result?.last_error_message || "",
        lastUpdateTime: infoData.result?.last_update_time || 0,
        botUsername,
      });
    }

    // Connect the Telegram webhook so bot commands (/proxy ...) work.
    // ALWAYS generates a fresh secret and re-registers in one shot: one click
    // guarantees the secret Telegram sends == the secret the server expects,
    // no matter what the previous state was (also drops the stale backlog of
    // previously-failed deliveries so old retries don't flood the chat).
    if (action === "connect_webhook") {
      const config = await getTelegramConfig();
      if (!config.token) {
        return NextResponse.json({ ok: false, error: "Set the Telegram bot token first." });
      }
      const tg = await readTgSettings();
      const secret = crypto.randomBytes(18).toString("hex");
      await writeTgSettings({ ...tg, webhookSecret: secret });
      const siteUrl = await getSiteUrl();
      const webhookUrl = `${siteUrl}/api/telegram/webhook/t/${secret}`;
      const res = await fetch(`https://api.telegram.org/bot${config.token}/setWebhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: webhookUrl,
          secret_token: secret,
          allowed_updates: ["message"],
          drop_pending_updates: true,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        return NextResponse.json({ ok: false, error: data.description || "setWebhook failed" });
      }
      setWebhookStatus({ configured: true, url: webhookUrl, lastSet: Date.now() });
      // Confirm what Telegram actually has registered now
      let confirmed = null;
      try {
        const infoRes = await fetch(`https://api.telegram.org/bot${config.token}/getWebhookInfo`);
        const infoData = await infoRes.json();
        if (infoData.ok) {
          confirmed = {
            url: infoData.result?.url || "",
            pendingUpdates: infoData.result?.pending_update_count ?? 0,
            lastError: infoData.result?.last_error_message || "",
          };
        }
      } catch {
        // confirmation is best-effort
      }
      return NextResponse.json({
        ok: true,
        message: `Webhook (re)connected at ${webhookUrl} with a fresh secret — old pending messages were dropped. Now send /status to the bot.`,
        webhookUrl,
        confirmed,
      });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
