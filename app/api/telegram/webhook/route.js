import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import Setting from "@/models/Setting";
import {
  loadDmPool,
  addAndCheckProxy,
  checkAllProxies,
  removeProxy,
  clearProxies,
  checkDirect,
  setDirectStatus,
} from "@/lib/dm-proxy";

export const runtime = "nodejs";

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
export async function POST(request) {
  try {
    await connectDB();
    const tg = await readTgSettings();
    const expectedSecret = tg.webhookSecret || process.env.TELEGRAM_WEBHOOK_SECRET || "";
    const secret = new URL(request.url).searchParams.get("secret_token") || "";
    if (!expectedSecret || secret !== expectedSecret) {
      return NextResponse.json({ ok: false }, { status: 403 });
    }

    const update = await request.json();
    const msg = update?.message;
    const text = String(msg?.text || "").trim();
    const chatId = msg?.chat?.id;
    const fromId = msg?.from?.id;
    const token = tg.botToken || process.env.TELEGRAM_BOT_TOKEN || "";

    const reply = async (textOut) => {
      if (!token || !chatId) return;
      try {
        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: textOut, disable_web_page_preview: true }),
        });
      } catch {
        // reply failure is not fatal
      }
    };

    if (!text.startsWith("/")) return NextResponse.json({ ok: true });

    const [cmd, ...restParts] = text.split(/\s+/);
    const arg = restParts.join(" ").trim();
    const command = cmd.toLowerCase();
    const isAdminChat = String(fromId) === String(tg.proxyAdminChatId || "");

    // --- claim / release admin chat (no proxy state needed) ---
    if (command === "/admin") {
      if (arg === "reset" && isAdminChat) {
        await writeTgSettings({ ...tg, proxyAdminChatId: "" });
        return reply("🔓 Admin claim released. The next /admin will re-claim the bot.");
      }
      if (!tg.proxyAdminChatId) {
        await writeTgSettings({ ...tg, proxyAdminChatId: String(fromId) });
        return reply(`🔐 Bot claimed by chat #${fromId}.\n\nNow use /proxy add http://host:port (see /help).`);
      }
      if (isAdminChat) return reply(`🔐 You are already the admin (chat #${fromId}).`);
      return reply(`⛔ Bot already claimed by chat #${tg.proxyAdminChatId}. The owner can free it with /admin reset.`);
    }

    if (command === "/help" || command === "/start") {
      return reply(
        [
          "📡 Dailymotion proxy manager",
          "",
          "/admin — claim this bot (once)",
          "/proxy add http://host:port — check & save (saved ONLY if it reaches Dailymotion)",
          "/proxy list — saved proxies + status",
          "/proxy check — re-check all proxies now",
          "/proxy remove <number|url> — remove one",
          "/proxy clear — remove all",
          "/status — direct + proxy status bar",
        ].join("\n")
      );
    }

    // Everything below requires a claimed admin chat
    if (!isAdminChat) {
      return reply("⛔ Unknown sender. The admin chat can use /admin reset to re-claim the bot.");
    }

    const [sub] = restParts;
    const subCmd = sub ? sub.toLowerCase() : "";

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
    console.error("Telegram webhook error:", e.message);
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
