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
  } catch {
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
 * Strictly checks whether a list of download servers has at least one REAL, non-empty URL
 * (ignores blank placeholder rows like `{ name: "Direct Download", url: "" }`).
 */
export function hasRealDownloadLinks(...lists) {
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    const found = list.some((item) => {
      if (!item || typeof item !== "object") return false;
      const u = String(item.url || "").trim();
      return /^https?:\/\/|^tg:\/\//i.test(u);
    });
    if (found) return true;
  }
  return false;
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
  } catch {
    // ignore db error, fallback to env
  }

  const token = dbConfig.botToken || process.env.TELEGRAM_BOT_TOKEN || "";
  const channelId = dbConfig.channelId || process.env.TELEGRAM_CHANNEL_ID || "";
  const webhookSecret = dbConfig.webhookSecret || process.env.TELEGRAM_WEBHOOK_SECRET || "";
  const autoAnnounce = dbConfig.autoAnnounce !== false; // default true if configured
  const defaultSubtitle = dbConfig.defaultSubtitle || "English"; // "English", "Indonesian", "Both"

  const siteUrl =
    siteConfig.siteUrl || process.env.NEXT_PUBLIC_SITE_URL || "https://app.animedonghua.nx.kg";
  const cleanBaseUrl = String(siteUrl).replace(/\/+$/, "");
  const toFullUrl = (raw) => {
    const s = String(raw || "").trim();
    if (!s) return "";
    return /^https?:\/\//i.test(s) ? s : `${cleanBaseUrl}/${s.replace(/^\/+/, "")}`;
  };

  // Show APK line ONLY when a real APK link (`dbConfig.apkUrl`, `siteConfig.apkFileUrl`,
  // or `NEXT_PUBLIC_APK_URL`) was actually configured by the admin — never inject a fake APK download!
  const rawApkOverride =
    String(dbConfig.apkUrl || "").trim() ||
    String(siteConfig.apkFileUrl || "").trim() ||
    String(process.env.NEXT_PUBLIC_APK_URL || "").trim();
  const apkUrl = rawApkOverride ? toFullUrl(rawApkOverride) : "";

  const siteName =
    (siteConfig.siteName && String(siteConfig.siteName).trim()) ||
    process.env.NEXT_PUBLIC_SITE_NAME ||
    "Anime Donghuo";
  const telegramChannelUrl = String(siteConfig.telegramChannelUrl || "").trim();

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
    siteUrl: cleanBaseUrl,
    telegramChannelUrl,
    footerLine,
    isConfigured: Boolean(token && channelId),
  };
}

function escapeHtml(text = "") {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Builds Telegram Inline Keyboard Buttons (`reply_markup.inline_keyboard`) so every channel post
 * looks crisp and interactive:
 * - When `hasDownload === false`: clean `[ ▶️ Watch Episode X (Ultra HD) ]` button ONLY (zero mention of download!)
 * - When `hasDownload === true`:  `[ ▶️ Watch Online ]` + `[ ⬇️ Download HD ]` buttons side-by-side!
 */
export function buildTelegramReplyMarkup({
  contentUrl,
  apkUrl = "",
  contentType = "series",
  episodeNumber = null,
  hasDownload = false,
}) {
  if (!contentUrl || !/^https?:\/\//i.test(contentUrl)) return undefined;

  const isMovie = contentType === "movie";
  const epNum = Number(episodeNumber || 0);
  const watchText = isMovie
    ? epNum > 1
      ? `▶️ Watch Part ${epNum} Now`
      : `▶️ Watch Full Movie`
    : epNum > 0
    ? `▶️ Watch Episode ${epNum}`
    : `▶️ Watch Online Now`;

  const rows = [];
  if (hasDownload) {
    rows.push([
      { text: watchText, url: contentUrl },
      { text: "⬇️ Download HD", url: `${contentUrl}#download` },
    ]);
  } else {
    rows.push([{ text: `${watchText} • Ultra HD`, url: contentUrl }]);
  }

  if (apkUrl && /^https?:\/\//i.test(apkUrl)) {
    rows.push([{ text: "📱 Get Android App (APK)", url: apkUrl }]);
  }

  return { inline_keyboard: rows };
}

/**
 * Formats a clean, eye-catching Telegram announcement caption:
 * - If NO download link was added (`hasDownload === false`):
 *   Zero "Download" text anywhere in the message! Uses a sleek streaming-first layout
 *   (`🟢 Status: Streaming Live • Multi-Server HD`).
 * - If download links ARE added (`hasDownload === true`):
 *   Highlights `📥 Download: ⚡ Direct HD Links Ready ⚡` + Watch & Download buttons!
 * - Avoids duplicating `Season X` if the series title already includes `Season X`.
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
  const cleanTitle = String(title || "New Release").trim();
  const cleanQuality = String(quality || "4K").includes("✨")
    ? String(quality)
    : `${quality || "4K"} ✨`;
  const cleanSubtitle =
    subtitle === "indo"
      ? "Indonesian"
      : subtitle === "both" || subtitle === "Both"
      ? "English & Indonesian"
      : subtitle || "English";
  const resolvedFooter =
    footerLine !== undefined && footerLine !== ""
      ? footerLine
      : `Stream original Donghua in Ultra HD on ${siteName}!`;

  const availabilityLines = hasDownload
    ? [
        `🟢 <b>Stream:</b> Multi-Server Instant HD`,
        `📥 <b>Download:</b> ⚡ Direct HD Links Added ⚡`,
      ]
    : [`🟢 <b>Status:</b> ⚡ Streaming Live • Instant Multi-Server HD ⚡`];

  const apkBlock = apkUrl
    ? [``, `📲 <b>Android App:</b> <a href="${apkUrl}">Download Official APK</a>`]
    : [];

  if (contentType === "movie") {
    const partCount = Number(totalEpisodes || 0);
    const partNum = Number(episodeNumber || 0);
    const partLine =
      partCount > 1
        ? `🎞 <b>Format:</b> Full Movie (${partCount} Parts)`
        : partNum > 1
        ? `🎞 <b>Part:</b> Part ${partNum}`
        : `🎞 <b>Format:</b> Donghua Feature Movie`;
    const watchLabel = partNum > 1 ? `Stream Part ${partNum} Now` : "Stream Full Movie Now";

    return [
      `🎬 <b>${escapeHtml(cleanTitle)}</b>`,
      `━━━━━━━━━━━━━━━━━━━━`,
      partLine,
      `💬 <b>Subtitles:</b> ${escapeHtml(cleanSubtitle)}`,
      `💎 <b>Quality:</b> ${escapeHtml(cleanQuality)}`,
      ...availabilityLines,
      `━━━━━━━━━━━━━━━━━━━━`,
      `▶️ <b>${watchLabel}:</b>`,
      `<a href="${contentUrl}">${contentUrl}</a>`,
      ...apkBlock,
      ...(resolvedFooter ? [``, `✨ <i>${escapeHtml(resolvedFooter)}</i>`] : []),
    ].join("\n");
  }

  // Prevent "Battle Through the Heavens Season 5 Season 5" double-season titles!
  const alreadyHasSeason = /\b(?:season|part|cour)\s*\d+\b/i.test(cleanTitle);
  const seasonText = !alreadyHasSeason && season && Number(season) > 0 ? ` Season ${season}` : "";

  const totalNum = Number(totalEpisodes);
  const epNum = Number(episodeNumber);
  const epText =
    Number.isFinite(totalNum) && totalNum > 1 && Number.isFinite(epNum) && totalNum > epNum
      ? `${episodeNumber} (${totalNum})`
      : `${episodeNumber || 1}`;

  return [
    `🔥 <b>${escapeHtml(cleanTitle)}${escapeHtml(seasonText)}</b>`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `🎞 <b>Episode:</b> ${epText}`,
    `💬 <b>Subtitles:</b> ${escapeHtml(cleanSubtitle)}`,
    `💎 <b>Quality:</b> ${escapeHtml(cleanQuality)}`,
    ...availabilityLines,
    `━━━━━━━━━━━━━━━━━━━━`,
    `▶️ <b>Watch Episode ${episodeNumber || 1} Online:</b>`,
    `<a href="${contentUrl}">${contentUrl}</a>`,
    ...apkBlock,
    ...(resolvedFooter ? [``, `✨ <i>${escapeHtml(resolvedFooter)}</i>`] : []),
  ].join("\n");
}

/**
 * Sends announcement to Telegram channel (with Poster Photo + Inline Action Button!).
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
  const siteUrl = config.siteUrl || (await getSiteUrl());
  const url =
    contentUrl ||
    (seriesSlug && episodeNumber
      ? `${siteUrl}/watch/${seriesSlug}/${episodeNumber}`
      : seriesSlug && contentType === "movie"
      ? `${siteUrl}/watch/${seriesSlug}/1`
      : `${siteUrl}/series/${seriesSlug}`);
  const apk = config.apkUrl;
  const realHasDownload = Boolean(hasDownload);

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
    hasDownload: realHasDownload,
  });

  const replyMarkup = buildTelegramReplyMarkup({
    contentUrl: url,
    apkUrl: apk,
    contentType,
    episodeNumber,
    hasDownload: realHasDownload,
  });

  let messageId = "";
  let isPhoto = false;
  let status = "failed";
  let errorMessage = "";

  try {
    let res;
    if (posterUrl && (posterUrl.startsWith("http://") || posterUrl.startsWith("https://"))) {
      res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: channelId,
          photo: posterUrl,
          caption,
          parse_mode: "HTML",
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        }),
      });
      if (res.ok) {
        isPhoto = true;
      }
    }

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
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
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
      hasDownload: realHasDownload,
      status,
      errorMessage,
      payloadPreview: caption.substring(0, 350),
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
 * Automatically edits an already-posted Telegram channel message AND its inline buttons in-place
 * whenever download links, subtitle, quality, or parts are added/removed later!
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
  const siteUrl = config.siteUrl || (await getSiteUrl());
  const url =
    contentUrl ||
    (seriesSlug && episodeNumber
      ? `${siteUrl}/watch/${seriesSlug}/${episodeNumber}`
      : seriesSlug && contentType === "movie"
      ? `${siteUrl}/watch/${seriesSlug}/1`
      : `${siteUrl}/series/${seriesSlug}`);
  const apk = config.apkUrl;
  const realHasDownload = Boolean(hasDownload);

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
    hasDownload: realHasDownload,
  });

  const replyMarkup = buildTelegramReplyMarkup({
    contentUrl: url,
    apkUrl: apk,
    contentType,
    episodeNumber,
    hasDownload: realHasDownload,
  });

  const numMsgId = Number(resolvedMsgId);
  if (!Number.isFinite(numMsgId)) {
    return { updated: false, reason: "invalid_message_id" };
  }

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
              ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
            }
          : {
              chat_id: resolvedChannelId,
              message_id: numMsgId,
              text: caption,
              parse_mode: "HTML",
              disable_web_page_preview: false,
              ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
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
          logDoc.hasDownload = realHasDownload;
          logDoc.isPhoto = method === "editMessageCaption";
          logDoc.payloadPreview = caption.substring(0, 350);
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
    hasDownload: realHasDownload,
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
