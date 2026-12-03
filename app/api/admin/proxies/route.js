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
  checkProxyList,
  checkSavedProxiesSliced,
  checkProxyTunnel,
  checkDirectProbe,
  normalizeProxyUrl,
  removeProxy,
  clearProxies,
  checkDirect,
  setDirectStatus,
  setWebhookStatus,
  readWebhookHit,
  sweepOfflineProxies,
  recordProxyBatch,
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

// A request must always answer well inside the platform's window. If a part does
// not finish in time we stop it ourselves and say so — the panel must never get a
// bare 504 with the work lost.
const HARD_REQUEST_MS = 40000;
// Where the live state of a check lives (a Setting row, so every instance sees it).
const RUN_KEY = "proxy_check_run";

/**
 * The live state of a check, kept in the database.
 *
 * The panel polls it, so the counters and the per-proxy rows move on their own
 * (the link checker behaves the same way). It is also what makes a run resumable
 * after a page reload or a killed request.
 */
async function readRun() {
  try {
    const doc = await Setting.findOne({ key: RUN_KEY }).lean();
    return doc?.value ? JSON.parse(doc.value) : null;
  } catch {
    return null;
  }
}

async function writeRun(run) {
  try {
    const value = JSON.stringify({ ...run, at: Date.now() });
    await Setting.updateOne({ key: RUN_KEY }, { $set: { key: RUN_KEY, value } }, { upsert: true });
    return JSON.parse(value);
  } catch {
    return run;
  }
}

/** Runs `work`, but never longer than `ms`; `onTimeout` supplies the answer. */
async function withDeadline(work, ms, onTimeout) {
  let timer = null;
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(onTimeout()), ms);
    });
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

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
      // Live progress of the current run, so the panel can update by itself.
      run: await readRun(),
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

    // Add a proxy — auto-saves ONLY if it can tunnel a request right now
    if (action === "add") {
      const result = await addAndCheckProxy(body.url);
      if (!result.saved) {
        return NextResponse.json({
          ok: false,
          error: result.error || `Proxy rejected: cannot tunnel a request (${result.result?.error || "unknown"})`,
          result,
        });
      }
      return NextResponse.json({
        ok: true,
        message: `Proxy saved — tunnel works (${result.result.latencyMs}ms).`,
        entry: result.entry,
      });
    }

    // Re-check every saved proxy now — in slices, so a big pool reports progress
    // instead of timing out with a JSON error.
    if (action === "check_all") {
      const startedAt = Date.now();
      const prior = readRun();
      const out = await withDeadline(
        checkSavedProxiesSliced({
          urls: Array.isArray(body.urls) ? body.urls : (prior?.urls?.length ? prior.urls : null),
          start: Number(body.start) || (prior && !prior.done ? prior.nextIndex : 0),
          sliceMs: CHECK_CHUNK_MS,
        }),
        HARD_REQUEST_MS,
        () => ({ ...writeRun({ ...readRun(), phase: "timeout" }), timedOut: true })
      );
      if (!out.total) {
        return NextResponse.json({ ok: true, message: "No proxy saved yet.", checked: 0, remaining: 0, proxies: [] });
      }
      // The journal is what lets the panel refresh on its own — the same way the
      // link checker keeps its counters live instead of waiting for a click.
      writeRun({
        kind: "check_all",
        urls: out.urls,
        nextIndex: out.nextIndex,
        done: out.done,
        total: out.total,
        online: out.online,
        checkedSoFar: out.total - out.remaining,
        ms: Date.now() - startedAt,
        at: Date.now(),
        phase: out.done ? "done" : "running",
      });
      return NextResponse.json({
        ok: true,
        checked: out.checked,
        checkedTotal: out.done ? out.total : out.total - out.remaining,
        nextIndex: out.nextIndex,
        remaining: out.remaining,
        done: out.done,
        online: out.online,
        total: out.total,
        // The panel echoes these back so each call continues where the last ended.
        urls: out.done ? undefined : out.urls,
        ms: Date.now() - startedAt,
        message: out.timedOut
          ? `This part used its whole ${HARD_REQUEST_MS / 1000}s and was stopped early — ${out.online} online so far. Send the next part to continue.`
          : out.done
          ? `Checked all ${out.total} proxy${out.total === 1 ? "" : "es"}: ${out.online} online.`
          : `Checked ${out.total - out.remaining} of ${out.total} — ${out.online} online so far, continuing…`,
        proxies: out.pool.proxies,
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
      const sliceStarted = Date.now();
      // Tunnel check: fast enough to do a whole bought list, and it keeps the
      // proxies that work (the old Dailymotion probe threw away most of them).
      // A hard deadline means this part always answers well inside the platform's
      // window; anything not reached is picked up by the next part.
      const run = await withDeadline(
        checkProxyList(slice, { sliceMs: CHECK_CHUNK_MS }),
        HARD_REQUEST_MS,
        () => ({
          results: new Map(),
          checked: [],
          remaining: slice,
          done: false,
          total: all.length,
          reachable: 0,
          timedOut: true,
        })
      );

      // Build the per-proxy status lines the panel shows (same wording as the
      // link checker: what happened, how fast, and whether it was saved).
      const lines = [];
      const rows = [];
      for (const url of run.checked) {
        const r = run.results.get(url);
        rows.push({
          url,
          reachable: Boolean(r?.reachable),
          latencyMs: r?.latencyMs || 0,
          httpStatus: r?.httpStatus || 0,
          reason: r?.reason || "",
          error: r?.error || "",
        });
        if (r?.reachable) {
          lines.push(`✅ ${url} — tunnel works · ${r.httpStatus || "?"} · ${r.latencyMs}ms (saved)`);
        } else {
          const why =
            r?.reason === "timeout"
              ? "no answer in time"
              : r?.reason === "dead"
              ? "connection refused / host down"
              : r?.reason === "blocked"
              ? r?.error || "the proxy refused the request"
              : r?.error || "unreachable";
          lines.push(`❌ ${url} — ${why}`);
        }
      }

      // EVERY result is written down: winners are saved, failures update the
      // entry they already had (never silently dropped).
      const batch = rows.length ? await recordProxyBatch(rows) : null;

      const nextIndex = start + run.checked.length;
      const done = nextIndex >= all.length;
      if (!run.checked.length && run.timedOut) {
        // Nothing finished in this part: report it plainly rather than pretending
        // the list was checked.
        return NextResponse.json({
          ok: false,
          timedOut: true,
          total: all.length,
          checked: 0,
          checkedTotal: start,
          nextIndex: start,
          done: false,
          good: 0,
          added: 0,
          lines,
          error: `This part did not finish within ${HARD_REQUEST_MS / 1000}s — no proxy answered in time. Try again; the list is kept in the box.`,
        });
      }
      await writeRun({
        kind: "check_file",
        total: all.length,
        nextIndex,
        done,
        online: run.reachable,
        ms: Date.now() - sliceStarted,
        phase: done ? "done" : "running",
      });
      lines.push(
        `Progress: ${nextIndex} of ${all.length} checked — ${run.reachable} working and saved${
          batch?.added ? ` (${batch.added} new)` : ""
        }.${done ? " Finished." : ` Continuing from #${nextIndex + 1}…`}`
      );

      return NextResponse.json({
        ok: true,
        total: all.length,
        checked: run.checked.length,
        checkedTotal: nextIndex,
        nextIndex,
        done,
        good: run.reachable,
        added: batch?.added || 0,
        savedTotal: batch?.total || 0,
        lines,
        message: done
          ? `Checked all ${all.length}: ${run.reachable} in this last part work and were saved.`
          : `Checked ${nextIndex}/${all.length} — continuing…`,
      });
    }

    // Self-check: does the health checker itself work from this container? If
    // direct Dailymotion is unreachable here, every proxy would look dead and
    // the sweep would wrongly discard good ones. The UI warns instead.
    if (action === "self_test") {
      // Report the probe the per-proxy checks ACTUALLY use, otherwise the
      // diagnostic disagrees with the results it is meant to explain.
      const r = await checkDirectProbe();
      return NextResponse.json({
        ok: true,
        containerCanReachProbe: r.reachable,
        latencyMs: r.latencyMs || 0,
        error: r.error || "",
        message: r.reachable
          ? `The checker itself works — this server reached the probe in ${r.latencyMs}ms.`
          : "This server cannot reach its own probe, so proxy verdicts are unreliable right now. Nothing will be discarded on this basis.",
      });
    }

    // Tidy the saved pool: re-check only the offline ones, and discard any that
    // have been failing for more than a day.
    if (action === "sweep") {
      // Same rule as the other checks: answer before the platform can kill us.
      const out = await withDeadline(
        sweepOfflineProxies({ force: body.force === true, sliceMs: CHECK_CHUNK_MS }),
        HARD_REQUEST_MS,
        () => ({
          checked: 0,
          online: 0,
          dropped: [],
          skipped: false,
          timedOut: true,
          message: `Tidy offline did not finish within ${HARD_REQUEST_MS / 1000}s — nothing was discarded. Press it again to continue.`,
        })
      );
      const pool = await loadDmPool();
      return NextResponse.json({
        ok: true,
        blocked: Boolean(out.blocked),
        message: out.blocked
          ? out.message
          : out.skipped
          ? out.dropped.length
            ? `Not due yet, but ${out.dropped.length} proxy(ies) that had been dead for over a day were discarded: ${out.dropped
                .slice(0, 5)
                .map((d) => d.url)
                .join(", ")}${out.dropped.length > 5 ? "…" : ""}.`
            : "Nothing to tidy: no proxy has been dead for over a day, and the next full sweep is not due yet."
          : `Re-checked ${out.checked} offline proxy(ies): ${out.online} came back online, ${out.dropped.length} discarded for being dead over a day.`,
        ...out,
        proxies: pool.proxies,
      });
    }

    // One proxy, one verdict — used by the per-row re-check button.
    if (action === "check_one") {
      const url = normalizeProxyUrl(body.url);
      if (!url) return NextResponse.json({ ok: false, error: "Invalid proxy URL" }, { status: 400 });
      // Same probe as the bulk paths: a proxy that can open a plain page is
      // usable, and refusing it here made the rows contradict the list.
      const r = await checkProxyTunnel(url);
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
