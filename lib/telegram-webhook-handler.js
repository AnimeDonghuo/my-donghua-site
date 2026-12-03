import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { connectDB } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import Setting from "@/models/Setting";
import {
  loadDmPool,
  addAndCheckProxy,
  checkAllProxies,
  checkProxy,
  removeProxy,
  clearProxies,
  checkDirect,
  setDirectStatus,
  saveProxiesBatch,
} from "@/lib/dm-proxy";

export const runtime = "nodejs";

/**
 * Bump on every change to this handler — shown in the admin card
 * ("Server build") so we can instantly tell which code is running.
 */
export const WEBHOOK_BUILD_ID = "wk-2026-11-30-1";

async function readTgSettings() {
  try {
    const doc = await Setting.findOne({ key: "telegram_settings" }).lean();
    return doc?.value || {};
  } catch {
    return {};
  }
}

async function writeTgSettings(value) {
  try {
    await Setting.findOneAndUpdate({ key: "telegram_settings" }, { value }, { upsert: true });
  } catch {
    // storage unavailable: claim is lost, commands stay safe (no admin chat)
  }
}

/**
 * Fire-and-forget log of every incoming webhook update, shown in the admin
 * status bar ("last bot message") so a silent bot is easy to diagnose.
 */
async function recordWebhookHit(info) {
  try {
    const doc = await Setting.findOne({ key: "dm_webhook_status" }).lean();
    const cur = doc?.value || {};
    await Setting.findOneAndUpdate(
      { key: "dm_webhook_status" },
      { value: { ...cur, ...info, lastAt: Date.now() } },
      { upsert: true }
    );
  } catch {
    // status logging must never break the webhook
  }
}

async function readWebhookHit() {
  try {
    const doc = await Setting.findOne({ key: "dm_webhook_status" }).lean();
    return doc?.value || null;
  } catch {
    return null;
  }
}

function fmtProxyLine(p, i) {
  const status = p.status === "online" ? "🟢 online" : "🔴 offline";
  const ago = p.lastChecked ? `${Math.max(0, Math.round((Date.now() - p.lastChecked) / 60000))}m ago` : "never";
  const line = `${i + 1}. ${p.url} — ${status}${p.latencyMs ? ` · ${p.latencyMs}ms` : ""} · checked ${ago}`;
  return p.lastError ? `${line}\n    ↳ ${p.lastError}` : line;
}

function directLine(d) {
  if (!d || d.ok === null || d.ok === undefined) return "⚪ Direct: never tested";
  return d.ok ? `🟢 Direct: works${d.latencyMs ? ` · ${d.latencyMs}ms` : ""}` : `🔴 Direct: failed (${d.error || "unknown"})`;
}

/* ---------------- proxy list parsing (files / pastes) ---------------- */

/**
 * Normalizes one token into a proxy URL:
 *   1.2.3.4:8080            -> http://1.2.3.4:8080
 *   http://user:pass@h:port -> as-is
 * Returns null for anything that is not a plausible proxy address.
 */
export function normalizeCandidate(tokenIn) {
  const t = String(tokenIn || "").trim().replace(/[,;]+$/g, "");
  if (!t) return null;
  const schemeMatch = t.match(/^(https?):\/\//i);
  const bare = t.replace(/^https?:\/\//i, "");
  const m = bare.match(/^((?:[a-zA-Z0-9._%-]+(?::[a-zA-Z0-9._%-]+)@)?)([a-zA-Z0-9._-]+):(\d{1,5})$/);
  if (!m) return null;
  const url = `${schemeMatch ? `${schemeMatch[1]}://` : "http://"}${bare}`;
  try {
    new URL(url);
  } catch {
    return null;
  }
  return url;
}

/** Extracts candidate proxy URLs from free text (one per line, first token). */
export function parseProxyList(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const first = line.trim().split(/\s+/)[0];
    if (!first) continue;
    const u = normalizeCandidate(first);
    if (u) out.push(u);
  }
  return out;
}

/** Splits lines into reply chunks under Telegram's 4096-char limit. */
function chunkLines(lines, maxChars = 3000) {
  const out = [];
  let cur = "";
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > maxChars) {
      out.push(cur);
      cur = line;
    } else {
      cur = cur ? `${cur}\n${line}` : line;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Checks many proxies in parallel (5 at a time), then saves ONLY the ones
 * that can reach Dailymotion in a single batch write. Returns result lines.
 */
export async function checkManyAndSave(urls) {
  const results = new Array(urls.length);
  let i = 0;
  async function worker() {
    while (i < urls.length) {
      const idx = i++;
      results[idx] = await checkProxy(urls[idx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, urls.length) }, () => worker()));

  const good = urls
    .map((u, idx) => ({ url: u, latencyMs: results[idx]?.latencyMs || 0 }))
    .filter((g) => results[urls.indexOf(g.url)]?.reachable);
  if (good.length) await saveProxiesBatch(good);

  const lines = urls.map((u, idx) => {
    const r = results[idx];
    return r?.reachable
      ? `✅ ${u} — reaches Dailymotion · ${r.latencyMs}ms (saved)`
      : `❌ ${u} — ${r?.error || "cannot reach Dailymotion"}`;
  });
  lines.push(`\nSummary: ${good.length}/${urls.length} proxies reach Dailymotion — only those were saved.`);
  return lines;
}

/**
 * Inbound Telegram webhook.
 *
 * Commands (send to the bot):
 *   /admin            claim the bot as your admin (first claim wins, /admin reset frees it)
 *   /proxy add <url>  check a proxy; it is SAVED ONLY IF it can reach Dailymotion
 *   /proxy list       saved proxies with live status
 *   /proxy check      re-check every saved proxy now
 *   /proxy remove <1|url>
 *   /proxy clear      remove all proxies
 *   /status           direct + proxy status bar
 *   /help
 */
export async function handleWebhookUpdate(request, pathToken) {
  try {
    await connectDB();
    const tg = await readTgSettings();

    // ---------------- SECURITY GATE: Telegram webhook authenticity ----------------
    // Telegram echoes the `secret_token` supplied at setWebhook time in the
    // `X-Telegram-Bot-Api-Secret-Token` header. When a secret is configured we
    // REQUIRE it (constant-time compare) — otherwise anyone who guesses this URL
    // could POST a fake `/login <code>` update and hijack the owner chat.
    const expectedSecret = String(
      tg.webhookSecret || process.env.TELEGRAM_WEBHOOK_SECRET || ""
    ).trim();
    const headerSecret = String(
      request.headers.get("x-telegram-bot-api-secret-token") || ""
    ).trim();
    const querySecret = String(new URL(request.url).searchParams.get("secret_token") || "").trim();

    const safeEqual = (a, b) => {
      const bufA = Buffer.from(String(a));
      const bufB = Buffer.from(String(b));
      return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
    };

    if (expectedSecret) {
      const matches =
        (headerSecret && safeEqual(headerSecret, expectedSecret)) ||
        (pathToken && safeEqual(pathToken, expectedSecret)) ||
        (querySecret && safeEqual(querySecret, expectedSecret));
      if (!matches) {
        console.warn("[SECURITY] Telegram webhook called without a valid secret token — rejected.");
        return NextResponse.json({ ok: false }, { status: 401 });
      }
    }

    const secretSeen = Boolean(expectedSecret);

    // Reject anything that is not a JSON body early (prevents JSON-parse spam / crashes)
    const contentType = request.headers.get("content-type") || "";
    if (!/application\/json/i.test(contentType)) {
      return NextResponse.json({ ok: false }, { status: 415 });
    }

    const update = await request.json();
    const msg = update?.message;
    const text = String(msg?.text || "").trim();
    const chatId = msg?.chat?.id;
    const fromId = msg?.from?.id;
    const token = tg.botToken || process.env.TELEGRAM_BOT_TOKEN || "";

    // Owner priority (each source is EXCLUSIVE when set):
    // 1. admin panel (DB, set in Admin → Telegram) — wins over everything
    // 2. TELEGRAM_OWNER_ID env var
    // 3. one-time /admin claim (last resort, only when neither is set)
    const panelOwner = String(tg.ownerChatId || "").trim();
    const envOwner = String(process.env.TELEGRAM_OWNER_ID || "").trim();
    const claimId = String(tg.proxyAdminChatId || "").trim();
    const ownerIds = panelOwner ? [panelOwner] : envOwner ? [envOwner] : [claimId];
    const isAdminChat = ownerIds.includes(String(fromId));
    const ownerLocked = Boolean(panelOwner || envOwner);
    const commandWord = text ? text.split(/\s+/)[0].toLowerCase() : msg?.document ? "[file]" : "";
    console.log(
      `[telegram-webhook] update from chat=${chatId} user=${fromId} owner=${isAdminChat ? "yes" : "no"} cmd=${commandWord}`
    );

    const reply = async (textOut) => {
      // Always return a Response — a bare `return;` makes the route handler
      // throw "No response is returned from route handler" (500).
      if (!token || !chatId) return NextResponse.json({ ok: true });
      try {
        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: textOut, disable_web_page_preview: true }),
        });
      } catch {
        // reply failure is not fatal
      }
      return NextResponse.json({ ok: true });
    };

    const unknownSender = ownerLocked
      ? "⛔ Not the owner. The owner chat is set in Admin → Telegram (Dailymotion card), or via TELEGRAM_OWNER_ID."
      : "⛔ Not the owner. Send /admin first (or set the owner in Admin → Telegram).";

    // --- Proxy file upload: text document, one proxy per line ---
    if (msg?.document) {
      if (!isAdminChat) return reply(unknownSender);
      const doc = msg.document;
      // Process in the background: Telegram wants a fast ACK, results follow as replies.
      (async () => {
        try {
          const gRes = await fetch(
            `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(doc.file_id)}`
          );
          const gData = await gRes.json();
          const filePath = gData?.result?.file_path;
          if (!filePath) throw new Error("could not fetch the file from Telegram");
          const fRes = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
          if (!fRes.ok) throw new Error(`download failed (HTTP ${fRes.status})`);
          const buf = Buffer.from(await fRes.arrayBuffer());
          if (buf.length > 512 * 1024) throw new Error("file too large (max 512 KB)");
          const urls = [...new Set(parseProxyList(buf.toString("utf8")))];
          if (!urls.length) {
            await reply("📄 No proxy URLs found in the file. Use one per line: http://host:port");
            return;
          }
          const toCheck = urls.slice(0, 30);
          await reply(
            `📄 ${doc.file_name || "file"} — checking ${toCheck.length} proxies…${
              urls.length > 30 ? ` (limit 30, ${urls.length - 30} skipped)` : ""
            }`
          );
          const lines = await checkManyAndSave(toCheck);
          for (const chunk of chunkLines(lines, 3000)) await reply(chunk);
        } catch (e) {
          await reply(`❌ File check failed: ${e.message}`);
        }
      })();
      return NextResponse.json({ ok: true });
    }

    // --- Plain multi-line paste (2+ proxies) ---
    if (!text.startsWith("/")) {
      if (isAdminChat) {
        const urls = [...new Set(parseProxyList(text))];
        if (urls.length >= 2) {
          const lines = await checkManyAndSave(urls.slice(0, 30));
          for (const chunk of chunkLines(lines, 3000)) await reply(chunk);
        } else if (urls.length === 1) {
          await reply(`Found 1 proxy. Saving it: /proxy add ${urls[0]}`);
        }
      }
      return NextResponse.json({ ok: true });
    }

    const [cmd, ...restParts] = text.split(/\s+/);
    const arg = restParts.join(" ").trim();
    const command = cmd.toLowerCase();

    // --- claim / release admin chat (only active when no owner is set anywhere) ---
    if (command === "/admin") {
      if (ownerLocked) {
        recordWebhookHit({ fromId, command: "/admin", decision: "owner locked (admin panel / env)" });
        return reply(
          `🔒 Owner is managed in the Admin panel (or TELEGRAM_OWNER_ID env), so /admin claim is disabled.` +
            (isAdminChat ? `\n\n✅ You are the owner — use /proxychk or send your proxy file.` : "")
        );
      }
      if (arg === "reset" && isAdminChat) {
        await writeTgSettings({ ...tg, proxyAdminChatId: "" });
        recordWebhookHit({ fromId, command: "/admin reset", decision: "claim released" });
        return reply("🔓 Admin claim released. The next /admin will re-claim the bot.");
      }
      if (!tg.proxyAdminChatId) {
        await writeTgSettings({ ...tg, proxyAdminChatId: String(fromId) });
        recordWebhookHit({ fromId, command: "/admin", decision: "claimed" });
        return reply(
          `🔐 Bot claimed by chat #${fromId}.\n\nTip: set TELEGRAM_OWNER_ID on the server instead, so ownership survives redeploys.\n\nNow use /proxychk or send your proxy file (see /help).`
        );
      }
      if (isAdminChat) return reply(`🔐 You are already the admin (chat #${fromId}).`);
      return reply(`⛔ Bot already claimed by chat #${tg.proxyAdminChatId}. The owner can free it with /admin reset.`);
    }

    if (command === "/help" || command === "/start") {
      return reply(
        [
          "📡 Dailymotion proxy manager",
          "",
          "/login <code> — log in as the owner (code is set in Admin → Telegram)",
          "/proxychk http://host:port — quick check (saved ONLY if it reaches Dailymotion)",
          "• Or send a text file (one proxy per line) — I check them all and auto-save the working ones",
          "/proxy add http://host:port — check & save one",
          "/proxy list — saved proxies + status",
          "/proxy check — re-check all proxies now",
          "/proxy remove <number|url> — remove one",
          "/proxy clear — remove all",
          "/status — direct + proxy status bar",
        ].join("\n")
      );
    }

    // --- /login <code> : become the owner with the shared login code ---
    // (open command — must be reachable before the owner gate)
    //
    // SECURITY: there is NO default login code any more (the old default "AYU"
    // meant anyone could take over the bot). A code must be set in Admin → Telegram
    // or via TELEGRAM_LOGIN_CODE, must be long-ish, and every attempt is rate limited
    // per chat/user so `/login` cannot be brute-forced.
    if (command === "/login") {
      const loginCode = String(tg.loginCode || process.env.TELEGRAM_LOGIN_CODE || "").trim();
      if (!loginCode) {
        recordWebhookHit({ fromId, command: "/login", decision: "rejected: no login code configured" });
        return reply(
          "🔒 No login code is configured on the server. Set one in Admin → Telegram (min 8 characters), or add TELEGRAM_LOGIN_CODE, then try again."
        );
      }

      const attemptKey = `tg_login:${fromId || chatId || "anon"}`;
      const attempt = checkRateLimit(attemptKey, 5, 15 * 60 * 1000);
      if (!attempt.allowed) {
        recordWebhookHit({ fromId, command: "/login", decision: "rejected: rate limited" });
        return reply(
          `⛔ Too many login attempts. Try again in ${Math.ceil(attempt.resetInSeconds / 60)} minute(s).`
        );
      }

      const codeIn = String(arg || "").trim();
      if (!codeIn) {
        return reply("Usage: /login <code>\nThe login code is set in Admin → Telegram.");
      }
      if (safeEqual(codeIn.toUpperCase(), loginCode.toUpperCase())) {
        const replaced = Boolean(tg.ownerChatId) && String(tg.ownerChatId) !== String(fromId);
        await writeTgSettings({ ...tg, ownerChatId: String(fromId) });
        recordWebhookHit({ fromId, command: "/login", decision: "logged in → owner" });
        return reply(
          `✅ Logged in — chat #${fromId} is now the bot owner${replaced ? " (previous owner replaced)" : ""}.\n\nUse /proxychk http://host:port, send a proxy file, or /status.`
        );
      }
      recordWebhookHit({ fromId, command: "/login", decision: "rejected: wrong code" });
      return reply("❌ Wrong login code.");
    }

    // Everything below requires the owner
    if (!isAdminChat) {
      recordWebhookHit({ fromId, command, decision: `rejected: not owner${secretSeen ? "" : " (request had no secret → foreign registration?)"}` });
      return reply(unknownSender);
    }
    recordWebhookHit({ fromId, command, decision: `processed${secretSeen ? "" : " (no secret in request — via foreign/old registration)"}` });

    const [sub] = restParts;
    const subCmd = sub ? sub.toLowerCase() : "";

    // --- /proxychk <url...> : quick check, only the working ones get saved ---
    if (command === "/proxychk") {
      const urls = [...new Set(restParts.map(normalizeCandidate).filter(Boolean))];
      if (!urls.length) {
        return reply(
          "Usage: /proxychk http://host:port [more…]\nOr send a text file with one proxy per line — I will check them all."
        );
      }
      await reply(`🔎 Checking ${urls.length} proxy${urls.length === 1 ? "" : "es"}…`);
      const lines = await checkManyAndSave(urls.slice(0, 30));
      for (const chunk of chunkLines(lines, 3000)) await reply(chunk);
      return NextResponse.json({ ok: true });
    }

    if (command === "/status") {
      const pool = await loadDmPool();
      const lines = [
        "📊 Dailymotion status",
        directLine(pool.direct),
        pool.proxies.length
          ? pool.proxies.map(fmtProxyLine).join("\n")
          : "⚪ No proxies saved yet — use /proxy add http://host:port",
      ];
      return reply(lines.join("\n"));
    }

    if (command !== "/proxy") return NextResponse.json({ ok: true });

    // --- /proxy add <url> (can be several, space separated) ---
    if (subCmd === "add") {
      if (!arg || restParts.length < 2) {
        return reply("Usage: /proxy add http://host:port\nMultiple allowed: /proxy add http://a:1 http://b:2");
      }
      const urls = restParts.slice(1);
      const out = [];
      for (const u of urls) {
        const r = await addAndCheckProxy(u);
        if (r.saved) {
          out.push(`✅ SAVED ${u} — reaches Dailymotion in ${r.result.latencyMs}ms`);
        } else {
          out.push(`❌ NOT SAVED ${u}\n   Reason: ${r.error || r.result?.error || "cannot reach Dailymotion"}`);
        }
      }
      return reply(out.join("\n\n"));
    }

    // --- /proxy list ---
    if (subCmd === "list") {
      const pool = await loadDmPool();
      if (!pool.proxies.length) return reply("⚪ No proxies saved yet.\nUse /proxy add http://host:port");
      return reply("📡 Saved proxies:\n\n" + pool.proxies.map(fmtProxyLine).join("\n"));
    }

    // --- /proxy check ---
    if (subCmd === "check") {
      const { pool, online, total } = await checkAllProxies();
      const direct = await checkDirect();
      await setDirectStatus({ ok: direct.reachable, latencyMs: direct.latencyMs, error: direct.error });
      return reply(
        [
          `Re-checked ${total} proxy${total === 1 ? "" : "es"}: ${online} 🟢 / ${total - online} 🔴`,
          directLine({ ok: direct.reachable, latencyMs: direct.latencyMs, error: direct.error }),
          pool.proxies.length ? "\n" + pool.proxies.map(fmtProxyLine).join("\n") : "",
        ]
          .filter(Boolean)
          .join("\n")
      );
    }

    // --- /proxy remove <number|url> ---
    if (subCmd === "remove") {
      const subArg = restParts.slice(1).join(" ").trim();
      if (!subArg) return reply("Usage: /proxy remove <number|url>");
      const pool = await loadDmPool();
      let target = null;
      const num = Number(subArg);
      if (Number.isInteger(num) && num >= 1 && num <= pool.proxies.length) {
        target = pool.proxies[num - 1].url;
      } else {
        target = subArg;
      }
      const after = await removeProxy(target);
      return reply(
        after.pool.proxies.length
          ? `🗑 Removed ${target}.\nRemaining: ${after.pool.proxies.length}`
          : `🗑 Removed ${target}. No proxies left.`
      );
    }

    // --- /proxy clear ---
    if (subCmd === "clear") {
      await clearProxies();
      return reply("🗑 All proxies removed.");
    }

    return reply("Unknown /proxy command — see /help");
  } catch (e) {
    console.error("Telegram webhook error:", e?.message || e);
    return NextResponse.json({ ok: false }, { status: 400 });
  }
}
