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

  // APK link chain:
  // - If admin cleared APK URL (`apkDownloadUrl === ""`) and no override `dbConfig.apkUrl` /
  //   `siteConfig.apkFileUrl` is set, omit the APK line cleanly.
  // - Otherwise prefer `dbConfig.apkUrl` -> `siteConfig.apkFileUrl` -> `siteConfig.apkDownloadUrl`.
  const siteUrl =
    siteConfig.siteUrl || process.env.NEXT_PUBLIC_SITE_URL || "https://app.animedonghua.nx.kg";
  const cleanBaseUrl = String(siteUrl).replace(/\/+$/, "");
  const toFullUrl = (raw) => {
    const s = String(raw || "").trim();
    if (!s) return "";
    return /^https?:\/\//i.test(s) ? s : `${cleanBaseUrl}/${s.replace(/^\/+/, "")}`;
  };
  const explicitEmptyApk =
    typeof siteConfig.apkDownloadUrl === "string" &&
    siteConfig.apkDownloadUrl.trim() === "" &&
    !String(siteConfig.apkFileUrl || "").trim() &&
    !String(dbConfig.apkUrl || "").trim();
  const apkUrl = explicitEmptyApk
    ? ""
    : toFullUrl(dbConfig.apkUrl) ||
      toFullUrl(siteConfig.apkFileUrl) ||
      toFullUrl(siteConfig.apkDownloadUrl) ||
      toFullUrl(process.env.NEXT_PUBLIC_APK_URL) ||
      `${cleanBaseUrl}/download`;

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
  hasDownload = false,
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

  // Honest, premium status line:
  // - ONLY claim `Download Link: ⚡ Added ⚡` when real download links actually exist!
  // - Otherwise show `Streaming: ⚡ Online Now (Multi-Server HD) ⚡` so subscribers
  //   are never misled, and if download links are added later, `syncTelegramAnnouncement`
  //   automatically edits the existing channel post in-place!
  const statusLine = hasDownload
    ? `📥 <b>Download Link:</b> ⚡ Added ⚡`
    : `📡 <b>Streaming:</b> ⚡ Online Now (Fast HD) ⚡`;

  const apkBlock = apkUrl
    ? [``, `📱 <b>Android App / APK:</b> <a href="${apkUrl}">${apkUrl}</a>`]
    : [];

  if (contentType === "movie") {
    const partCount = Number(totalEpisodes || 0);
    const partNum = Number(episodeNumber || 0);
    const partLine =
      partCount > 1
        ? `🟡 <b>Format:</b> Full Movie (${partCount} Parts)`
        : partNum > 1
        ? `🟡 <b>Part:</b> Part ${partNum}`
        : `🟡 <b>Type:</b> Donghua Feature Film`;
    const watchLabel = partNum > 1 ? `Watch Part ${partNum}` : "Watch Movie Now";
    return [
      `🎬 <b>${escapeHtml(title)}</b> [Movie]`,
      `━━━━━━━━━━━━━━━━━━━━`,
      partLine,
      `🟡 <b>Subtitle:</b> ${escapeHtml(cleanSubtitle)}`,
      `🟡 <b>Quality:</b> ${escapeHtml(cleanQuality)}`,
      ``,
      statusLine,
      ``,
      `▶️ <b>${watchLabel}:</b>`,
      `<a href="${contentUrl}">${contentUrl}</a>`,
      ...apkBlock,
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
    `━━━━━━━━━━━━━━━━━━━━`,
    `🟡 <b>Episode:</b> ${epText}`,
    `🟡 <b>Subtitle:</b> ${escapeHtml(cleanSubtitle)}`,
    `🟡 <b>Quality:</b> ${escapeHtml(cleanQuality)}`,
    ``,
    statusLine,
    ``,
    `▶️ <b>Watch Episode ${episodeNumber}:</b>`,
    `<a href="${contentUrl}">${contentUrl}</a>`,
    ...apkBlock,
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
  hasDownload = false,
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
  const url =
    contentUrl ||
    (seriesSlug && episodeNumber
      ? `${siteUrl}/watch/${seriesSlug}/${episodeNumber}`
      : `${siteUrl}/series/${seriesSlug}`);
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
    hasDownload: Boolean(hasDownload),
  });

  let messageId = "";
  let isPhoto = false;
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
      if (res.ok) {
        isPhoto = true;
      }
    }

    // Fallback or retry with sendMessage if sendPhoto fails or no poster
    if (!res || !res.ok) {
      isPhoto = false;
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
      isPhoto,
      hasDownload: Boolean(hasDownload),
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
    isPhoto,
    error: errorMessage,
    preview: caption,
  };
}

/**
 * Automatically edits an already-posted Telegram channel message in-place
 * whenever download links, subtitle, quality, or parts are added/removed later!
 * For example:
 * - Published WITHOUT download link -> Post says `📡 Streaming: ⚡ Online Now (Fast HD) ⚡`
 * - Later admin adds download link & saves -> Existing Telegram post automatically updates
 *   in-place to `📥 Download Link: ⚡ Added ⚡` (and back if removed) without reposting!
 */
export async function syncExistingTelegramAnnouncement({
  messageId,
  title,
  season = 1,
  episodeNumber = null,
  totalEpisodes = null,
  subtitle,
  quality = "4K",
  contentUrl,
  contentType = "series",
  seriesSlug = "",
  hasDownload = false,
  overrideChannelId = null,
}) {
  const config = await getTelegramConfig();
  const token = config.token;

  let resolvedMsgId = String(messageId || "").trim();
  let resolvedChannelId = overrideChannelId || config.channelId;
  let logDoc = null;

  try {
    await connectDB();
    if (resolvedMsgId) {
      logDoc = await AnnouncementLog.findOne({ messageId: resolvedMsgId }).sort({ createdAt: -1 });
    }
    if (!logDoc && seriesSlug) {
      const q = { seriesSlug, status: "success", messageId: { $ne: "" } };
      if (episodeNumber !== null && episodeNumber !== undefined) {
        q.episodeNumber = Number(episodeNumber);
      }
      logDoc = await AnnouncementLog.findOne(q).sort({ createdAt: -1 });
      if (logDoc?.messageId && !resolvedMsgId) {
        resolvedMsgId = String(logDoc.messageId);
      }
    }
    if (logDoc?.channelId && !overrideChannelId) {
      resolvedChannelId = logDoc.channelId;
    }
  } catch {
    // ignore log lookup error
  }

  if (!token || !resolvedChannelId || !resolvedMsgId) {
    return { updated: false, reason: "no_existing_message" };
  }

  const sub = subtitle || config.defaultSubtitle || "English";
  const siteUrl = await getSiteUrl();
  const url =
    contentUrl ||
    (seriesSlug && episodeNumber
      ? `${siteUrl}/watch/${seriesSlug}/${episodeNumber}`
      : `${siteUrl}/series/${seriesSlug}`);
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
    hasDownload: Boolean(hasDownload),
  });

  const numMsgId = Number(resolvedMsgId);
  if (!Number.isFinite(numMsgId)) {
    return { updated: false, reason: "invalid_message_id" };
  }

  // Try photo caption edit first if recorded as photo (or unknown), then fallback to text edit!
  const preferPhoto = logDoc ? logDoc.isPhoto !== false : true;
  const methods = preferPhoto
    ? ["editMessageCaption", "editMessageText"]
    : ["editMessageText", "editMessageCaption"];

  let updated = false;
  let lastError = "";

  for (const method of methods) {
    try {
      const payload =
        method === "editMessageCaption"
          ? {
              chat_id: resolvedChannelId,
              message_id: numMsgId,
              caption,
              parse_mode: "HTML",
            }
          : {
              chat_id: resolvedChannelId,
              message_id: numMsgId,
              text: caption,
              parse_mode: "HTML",
              disable_web_page_preview: false,
            };

      const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      if (data.ok || /message is not modified/i.test(String(data.description || ""))) {
        updated = true;
        if (logDoc) {
          logDoc.hasDownload = Boolean(hasDownload);
          logDoc.isPhoto = method === "editMessageCaption";
          logDoc.payloadPreview = caption.substring(0, 300);
          await logDoc.save().catch(() => {});
        }
        break;
      }
      lastError = data.description || "";
    } catch (err) {
      lastError = err.message || "";
    }
  }

  return {
    updated,
    messageId: resolvedMsgId,
    hasDownload: Boolean(hasDownload),
    error: updated ? "" : lastError,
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
