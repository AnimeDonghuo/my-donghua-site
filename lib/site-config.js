import { connectDB } from "./db.js";
import Setting from "../models/Setting.js";

export const DEFAULT_SITE_SETTINGS = {
  siteName: process.env.NEXT_PUBLIC_SITE_NAME || "Anime Donghuo",
  siteTagline: "Original Streaming",
  siteUrl: process.env.NEXT_PUBLIC_SITE_URL || "https://app.animedonghua.nx.kg",
  description:
    "Watch and download high-quality original Chinese 3D & 2D Donghua anime series and movies in Ultra HD 4K with English and Indonesian subtitles.",
  footerDescription:
    "A specialized, mobile-first Chinese animation (Donghua) streaming platform dedicated to bringing high-definition 3D & 2D releases to fans worldwide with multi-server playback, fast direct downloads, and active Telegram announcements.",
  copyrightText: "© {year} {siteName}. All rights reserved.",
  footerSubtext: "Cinematic Donghua Streaming • Mobile First • Ultra HD Quality",
  contactEmail: process.env.NEXT_PUBLIC_CONTACT_EMAIL || "contact@animedonghua.nx.kg",
  telegramChannelUrl: "https://t.me/AnimeDonghuo",
  telegramBotUrl: "",
  telegramButtonLabel: "Join Official Telegram",
  telegramCardTitle: "{siteName} Telegram",
  telegramAnnouncementFooter: "Stream original Donghua in Ultra HD on {siteName}!",
  apkDownloadUrl: "/download",
  apkFileUrl: "",
  apkButtonLabel: "⬇ Download Android APK",
  antiInspectEnabled: true,
};

// Cache site branding in memory for 60s so every public SSR page hit + generateMetadata()
// does NOT trigger redundant MongoDB queries on Koyeb Free Tier (`0.1 vCPU` / `512MB RAM`).
// NOTE: Saving settings in Admin immediately calls `invalidateSiteConfigCache()`, so any
// Admin change STILL applies 100% instantly across the entire site with zero stale delay!
const CACHE_TTL_MS = 60 * 1000;
let cachedConfig = null;
let cachedAt = 0;
let inflightConfigPromise = null;

export function invalidateSiteConfigCache() {
  cachedConfig = null;
  cachedAt = 0;
}

export function resolveTemplateTokens(template = "", siteName = "Anime Donghuo") {
  const year = String(new Date().getFullYear());
  return String(template || "")
    .replace(/\{year\}/gi, year)
    .replace(/\{siteName\}/gi, siteName || "Anime Donghuo");
}

export function splitBrandWords(siteName = "Anime Donghuo") {
  const trimmed = String(siteName || "Anime Donghuo").trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length <= 1) {
    return { primary: trimmed, accent: "" };
  }
  return {
    primary: parts[0],
    accent: parts.slice(1).join(" "),
  };
}

export function extractTelegramHandle(url = "") {
  const clean = String(url || "").trim();
  if (!clean) return "";
  const m = clean.match(/t\.me\/([A-Za-z0-9_]+)/i);
  return m ? `@${m[1]}` : clean;
}

export async function getPublicSiteConfig({ fresh = false } = {}) {
  if (!fresh && cachedConfig && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedConfig;
  }

  if (!fresh && inflightConfigPromise) {
    return inflightConfigPromise;
  }

  const loadJob = (async () => {
    let stored = {};
    try {
      const conn = await connectDB();
      if (conn) {
        stored = (await Setting.findOne({ key: "site_settings" }).lean())?.value || {};
      }
    } catch {
      stored = {};
    }

    const pick = (key) => {
      const val = stored[key];
      return typeof val === "string" ? val : DEFAULT_SITE_SETTINGS[key];
    };

    const siteName =
      (stored.siteName && String(stored.siteName).trim()) || DEFAULT_SITE_SETTINGS.siteName;
    const copyrightRaw = pick("copyrightText") || DEFAULT_SITE_SETTINGS.copyrightText;
    const tgCardRaw = pick("telegramCardTitle") || DEFAULT_SITE_SETTINGS.telegramCardTitle;
    const tgFooterRaw =
      pick("telegramAnnouncementFooter") || DEFAULT_SITE_SETTINGS.telegramAnnouncementFooter;

    const resolved = {
      siteName,
      siteTagline: pick("siteTagline"),
      siteUrl: (stored.siteUrl && String(stored.siteUrl).trim()) || DEFAULT_SITE_SETTINGS.siteUrl,
      description: pick("description") || DEFAULT_SITE_SETTINGS.description,
      footerDescription: pick("footerDescription") || DEFAULT_SITE_SETTINGS.footerDescription,
      copyrightText: copyrightRaw,
      resolvedCopyrightText: resolveTemplateTokens(copyrightRaw, siteName),
      footerSubtext: pick("footerSubtext"),
      contactEmail: pick("contactEmail") || DEFAULT_SITE_SETTINGS.contactEmail,
      telegramChannelUrl: pick("telegramChannelUrl"),
      telegramBotUrl: pick("telegramBotUrl"),
      telegramButtonLabel: pick("telegramButtonLabel") || DEFAULT_SITE_SETTINGS.telegramButtonLabel,
      telegramCardTitle: tgCardRaw,
      resolvedTelegramCardTitle: resolveTemplateTokens(tgCardRaw, siteName),
      telegramAnnouncementFooter: tgFooterRaw,
      resolvedTelegramAnnouncementFooter: resolveTemplateTokens(tgFooterRaw, siteName),
      apkDownloadUrl: pick("apkDownloadUrl"),
      apkFileUrl: pick("apkFileUrl"),
      apkButtonLabel: pick("apkButtonLabel") || DEFAULT_SITE_SETTINGS.apkButtonLabel,
      antiInspectEnabled:
        typeof stored.antiInspectEnabled === "boolean"
          ? stored.antiInspectEnabled
          : DEFAULT_SITE_SETTINGS.antiInspectEnabled,
    };

    cachedConfig = resolved;
    cachedAt = Date.now();
    return resolved;
  })();

  if (!fresh) {
    inflightConfigPromise = loadJob.finally(() => {
      inflightConfigPromise = null;
    });
  }

  return loadJob;
}
