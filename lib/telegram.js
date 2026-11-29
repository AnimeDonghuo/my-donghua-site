import { connectDB } from "./db.js";
import Setting from "../models/Setting.js";
import AnnouncementLog from "../models/AnnouncementLog.js";

/**
 * Reads the website branding settings (Site Public URL, contact email, APK link, ...)
 * saved from Admin -> Site Settings.
 */
export async function getSiteSettings() {
  try {
    await connectDB();
    return (await Setting.findOne({ key: "site_settings" }).lean())?.value || {};
  } catch (e) {
    return {};
  }
}

/**
 * Resolves the public site URL used in announcements:
 * 1. Site Public URL saved in Admin -> Site Settings (DB)
 * 2. NEXT_PUBLIC_SITE_URL environment variable
 * 3. Correct default domain
 */
export async function getSiteUrl() {
  const siteSettings = await getSiteSettings();
  return (
    siteSettings.siteUrl ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    "https://app.animedonghua.nx.kg"
  ).replace(/\/+$/, "");
}

/**
 * Retrieves telegram configuration, prioritizing DB settings, then environment variables.
 */
export async function getTelegramConfig() {
  let dbConfig = {};
  let siteConfig = {};
  try {
    await connectDB();
    const [tgDoc, siteDoc] = await Promise.all([
      Setting.findOne({ key: "telegram_settings" }).lean(),
      Setting.findOne({ key: "site_settings" }).lean(),
    ]);
    if (tgDoc?.value) dbConfig = tgDoc.value;
    if (siteDoc?.value) siteConfig = siteDoc.value;
  } catch (e) {
    // ignore db error, fallback to env
  }

  const token = dbConfig.botToken || process.env.TELEGRAM_BOT_TOKEN || "";
  const channelId = dbConfig.channelId || process.env.TELEGRAM_CHANNEL_ID || "";
  const webhookSecret = dbConfig.webhookSecret || process.env.TELEGRAM_WEBHOOK_SECRET || "";
  const autoAnnounce = dbConfig.autoAnnounce !== false; // default true if configured
  const defaultSubtitle = dbConfig.defaultSubtitle || "English"; // "English", "Indonesian", "Both"

  // APK link chain: Telegram settings -> Site Settings (full URL, or relative path
  // joined onto the site URL) -> env -> <site URL>/download
  const siteUrl =
    siteConfig.siteUrl || process.env.NEXT_PUBLIC_SITE_URL || "https://app.animedonghua.nx.kg";
  const apkFromSite = siteConfig.apkDownloadUrl
    ? /^https?:\/\//i.test(siteConfig.apkDownloadUrl)
      ? siteConfig.apkDownloadUrl
      : `${String(siteUrl).replace(/\/+$/, "")}/${String(siteConfig.apkDownloadUrl).replace(/^\/+/, "")}`
    : "";
  const apkUrl =
    dbConfig.apkUrl ||
    apkFromSite ||
    process.env.NEXT_PUBLIC_APK_URL ||
    `${String(siteUrl).replace(/\/+$/, "")}/download`;

  const siteName =
    (siteConfig.siteName && String(siteConfig.siteName).trim()) ||
    process.env.NEXT_PUBLIC_SITE_NAME ||
    "Anime Donghuo";
  const footerTemplate =
    typeof siteConfig.telegramAnnouncementFooter === "string"
      ? siteConfig.telegramAnnouncementFooter
      : "Stream original Donghua in Ultra HD on {siteName}!";
  const footerLine = footerTemplate.replace(/\{siteName\}/gi, siteName);

  return {
    token,
    channelId,
    webhookSecret,
    autoAnnounce,
    defaultSubtitle,
    apkUrl,
    siteName,
    footerLine,
    isConfigured: Boolean(token && channelId),
  };
}

/**
 * Format telegram message matching reference style:
 * 🔥 [Donghua Title] Season 5
 * 🟡 Episode: 26
 * 🟡 Subtitle: English
 * 🟡 Quality: 4K ✨
 * 🔥 Download Link: ⚡ Added ⚡
 * ▶ Episode 26: [URL]
 *
 * ⬇ DOWNLOAD APK: [APK_URL]
 */
export function formatTelegramAnnouncement({
  title,
  season,
  episodeNumber,
  totalEpisodes,
  subtitle = "English",
  quality = "4K ✨",
  contentUrl,
  apkUrl,
  contentType = "series",
  siteName = "Anime Donghuo",
  footerLine = "",
}) {
  const cleanQuality = quality.includes("✨") ? quality : `${quality} ✨`;
  const cleanSubtitle =
    subtitle === "indo"
      ? "Indonesian"
      : subtitle === "both"
      ? "English & Indonesian"
      : subtitle || "English";
  const resolvedFooter =
    footerLine !== undefined && footerLine !== ""
      ? footerLine
      : `Stream original Donghua in Ultra HD on ${siteName}!`;

  if (contentType === "movie") {
    const partCount = Number(totalEpisodes || 0);
    const partNum = Number(episodeNumber || 0);
    const partLine =
      partCount > 1
        ? `🟡 <b>Format:</b> Full Movie (${partCount} Parts)`
        : partNum > 1
        ? `🟡 <b>Part:</b> Part ${partNum}`
        : null;
    const watchLabel = partNum > 1 ? `Watch Part ${partNum}` : "Watch Movie";
    return [
      `🔥 <b>${escapeHtml(title)}</b> [Movie]`,
      ``,
      `🟡 <b>Type:</b> Donghua Movie`,
      ...(partLine ? [partLine] : []),
      `🟡 <b>Subtitle:</b> ${escapeHtml(cleanSubtitle)}`,
      `🟡 <b>Quality:</b> ${escapeHtml(cleanQuality)}`,
      ``,
      `🔥 <b>Download Link:</b> ⚡ Added ⚡`,
      ``,
      `▶ <b>${watchLabel}:</b> <a href="${contentUrl}">${contentUrl}</a>`,
      ``,
      `⬇ <b>DOWNLOAD APK:</b> <a href="${apkUrl}">${apkUrl}</a>`,
      ...(resolvedFooter ? [``, `🍿 <i>${escapeHtml(resolvedFooter)}</i>`] : []),
    ].join("\n");
  }

  const seasonText = season ? ` Season ${season}` : "";
  // Show clean episode number (never append confusing `(1)` / `(series.episodes.length)`
  // unless an explicit multi-season cumulative number greater than the episode number is passed)
  const totalNum = Number(totalEpisodes);
  const epNum = Number(episodeNumber);
  const epText =
    Number.isFinite(totalNum) && totalNum > 1 && Number.isFinite(epNum) && totalNum > epNum
      ? `${episodeNumber} (${totalNum})`
      : `${episodeNumber}`;

  return [
    `🔥 <b>${escapeHtml(title)}${seasonText}</b>`,
    ``,
    `🟡 <b>Episode:</b> ${epText}`,
    `🟡 <b>Subtitle:</b> ${escapeHtml(cleanSubtitle)}`,
    `🟡 <b>Quality:</b> ${escapeHtml(cleanQuality)}`,
    ``,
    `🔥 <b>Download Link:</b> ⚡ Added ⚡`,
    ``,
    `▶ <b>Episode ${episodeNumber}:</b> <a href="${contentUrl}">${contentUrl}</a>`,
    ``,
    `⬇ <b>DOWNLOAD APK:</b> <a href="${apkUrl}">${apkUrl}</a>`,
    ...(resolvedFooter ? [``, `🍿 <i>${escapeHtml(resolvedFooter)}</i>`] : []),
  ].join("\n");
}

function escapeHtml(text = "") {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Sends announcement to Telegram channel.
 */
export async function sendTelegramAnnouncement({
  title,
  season = 1,
  episodeNumber = null,
  totalEpisodes = null,
  subtitle,
  quality = "4K",
  contentUrl,
  posterUrl,
  contentType = "series",
  seriesSlug = "",
  overrideChannelId = null,
}) {
  const config = await getTelegramConfig();
  const token = config.token;
  const channelId = overrideChannelId || config.channelId;

  if (!token || !channelId) {
    return {
      success: false,
      error: "Telegram Bot Token or Channel ID is not configured.",
    };
  }

  const sub = subtitle || config.defaultSubtitle || "English";
  // Use the Site Public URL from Admin -> Site Settings (fallback: env, then default domain)
  const siteUrl = await getSiteUrl();
  const url = contentUrl || (seriesSlug && episodeNumber ? `${siteUrl}/watch/${seriesSlug}/${episodeNumber}` : `${siteUrl}/series/${seriesSlug}`);
  const apk = config.apkUrl;

  const caption = formatTelegramAnnouncement({
    title,
    season,
    episodeNumber,
    totalEpisodes,
    subtitle: sub,
    quality,
    contentUrl: url,
    apkUrl: apk,
    contentType,
    siteName: config.siteName,
    footerLine: config.footerLine,
  });

  let messageId = "";
  let status = "failed";
  let errorMessage = "";

  try {
    let res;
    // Attempt photo send if valid poster image URL provided
    if (posterUrl && (posterUrl.startsWith("http://") || posterUrl.startsWith("https://"))) {
      res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: channelId,
          photo: posterUrl,
          caption,
          parse_mode: "HTML",
        }),
      });
    }

    // Fallback or retry with sendMessage if sendPhoto fails or no poster
    if (!res || !res.ok) {
      if (res) {
        const errorText = await res.text();
        console.warn("sendPhoto failed, falling back to sendMessage:", errorText);
      }
      res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: channelId,
          text: caption,
          parse_mode: "HTML",
          disable_web_page_preview: false,
        }),
      });
    }

    const data = await res.json();
    if (data.ok) {
      status = "success";
      messageId = String(data.result?.message_id || "");
    } else {
      errorMessage = data.description || "Telegram API rejected message.";
    }
  } catch (err) {
    errorMessage = err.message || "Network error sending telegram message";
  }

  // Record log in database
  try {
    await connectDB();
    await AnnouncementLog.create({
      title,
      contentType,
      seriesSlug,
      episodeNumber,
      season,
      channelId,
      messageId,
      status,
      errorMessage,
      payloadPreview: caption.substring(0, 300),
    });
  } catch (logErr) {
    console.error("Failed to write announcement log:", logErr.message);
  }

  return {
    success: status === "success",
    messageId,
    error: errorMessage,
    preview: caption,
  };
}

/**
 * Tests connection to Telegram bot
 */
export async function testTelegramConnection(botToken, channelId) {
  if (!botToken) return { ok: false, error: "Bot token is empty." };
  try {
    const meRes = await fetch(`https://api.telegram.org/bot${botToken}/getMe`);
    const meData = await meRes.json();
    if (!meData.ok) {
      return { ok: false, error: meData.description || "Invalid bot token" };
    }

    if (channelId) {
      const chatRes = await fetch(
        `https://api.telegram.org/bot${botToken}/getChat?chat_id=${encodeURIComponent(channelId)}`
      );
      const chatData = await chatRes.json();
      if (!chatData.ok) {
        return {
          ok: false,
          bot: meData.result,
          error: `Bot is valid (@${meData.result.username}), but channel test failed: ${chatData.description}. Ensure bot is added as Administrator with Post Messages permission.`,
        };
      }
      return { ok: true, bot: meData.result, chat: chatData.result };
    }

    return { ok: true, bot: meData.result };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
