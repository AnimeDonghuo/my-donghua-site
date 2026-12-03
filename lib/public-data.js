/**
 * Public Data Transfer Object (DTO) sanitizers.
 *
 * The MongoDB `Series` documents carry internal bookkeeping fields that must NEVER
 * reach the browser (React Server Component props are fully serialized into the
 * HTML/RSC payload, so anything passed down is effectively public):
 *
 *   - `_id` / `__v`              internal Mongo identity + version key
 *   - `telegramMessageId`        lets anyone force the bot to edit a specific post
 *   - `telegramAnnounced`        internal automation state
 *   - `published`                internal moderation flag
 *   - `createdAt` / `updatedAt`  raw timestamps are fine, but `addedAt` is normalized
 *
 * Every catalog read used by a public page goes through these whitelists, so a
 * future schema addition can never silently leak into the client bundle.
 */

import { canonicalServerName } from "@/lib/server-names";

const asString = (v, fallback = "") => (typeof v === "string" ? v : v == null ? fallback : String(v));

const asNumber = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const asStringArray = (v) =>
  Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : [];

/** Whitelists one embed/player server. */
export function toPublicServer(server) {
  if (!server || typeof server !== "object") return null;
  const embedUrl = asString(server.embedUrl).trim();
  if (!embedUrl) return null;
  return {
    name: canonicalServerName(asString(server.name, "Server"), embedUrl).slice(0, 120),
    embedUrl,
    type: asString(server.type, "embed").slice(0, 24),
  };
}

/** Whitelists one download mirror. */
export function toPublicDownloadServer(server) {
  if (!server || typeof server !== "object") return null;
  const url = asString(server.url).trim();
  if (!url) return null;
  return {
    name: asString(server.name, "Download").slice(0, 120),
    url,
    quality: asString(server.quality, "1080p").slice(0, 24),
    type: asString(server.type, "telegram").slice(0, 24),
    format: asString(server.format, "MKV").slice(0, 16),
    size: asString(server.size).slice(0, 24),
  };
}

const toPublicServerList = (list) =>
  Array.isArray(list) ? list.map(toPublicServer).filter(Boolean) : [];

const toPublicDownloadList = (list) => {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = toPublicDownloadServer(item);
    if (!clean) continue;
    // Never render the same download link twice.
    const key = `${clean.url.trim().toLowerCase()}::${clean.quality}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
};

/** Whitelists one episode (drops telegram state, `_id`, hidden flags...). */
export function toPublicEpisode(episode) {
  if (!episode || typeof episode !== "object") return null;
  return {
    number: asNumber(episode.number, 0),
    season: asNumber(episode.season, 1),
    title: asString(episode.title).slice(0, 300),
    releasedAt: asString(episode.releasedAt),
    subtitle: asString(episode.subtitle, "English"),
    quality: asString(episode.quality, "4K"),
    synopsis: asString(episode.synopsis),
    views: asNumber(episode.views, 0),
    servers: toPublicServerList(episode.servers),
    downloadServers: toPublicDownloadList(episode.downloadServers),
    ...(episode.addedAt ? { addedAt: episode.addedAt } : {}),
  };
}

/**
 * Strict public projection of a series / movie document.
 * Only fields the UI actually renders survive — nothing else is serialized to the client.
 */
export function toPublicSeries(series) {
  if (!series || typeof series !== "object") return null;
  const episodes = Array.isArray(series.episodes)
    ? series.episodes.map(toPublicEpisode).filter(Boolean)
    : [];

  return {
    slug: asString(series.slug).trim().toLowerCase(),
    title: asString(series.title).slice(0, 300),
    altTitle: asString(series.altTitle).slice(0, 300),
    contentType: series.contentType === "movie" ? "movie" : "series",
    cover: asString(series.cover),
    banner: asString(series.banner),
    status: ["Ongoing", "Completed", "Upcoming"].includes(series.status) ? series.status : "Ongoing",
    type: asString(series.type, "3D Donghua").slice(0, 60),
    releaseYear: asNumber(series.releaseYear, new Date().getFullYear()),
    studio: asString(series.studio).slice(0, 160),
    genres: asStringArray(series.genres),
    rating: asString(series.rating, "9.0").slice(0, 8),
    featured: Boolean(series.featured),
    synopsis: asString(series.synopsis),
    subtitle: asString(series.subtitle, "English"),
    quality: asString(series.quality, "4K"),
    totalSeasons: asNumber(series.totalSeasons, 1),
    views: asNumber(series.views, 0),
    episodes,
    streamingServers: toPublicServerList(series.streamingServers),
    downloadServers: toPublicDownloadList(series.downloadServers),
    ...(series.updatedAt ? { updatedAt: series.updatedAt } : {}),
    ...(series.createdAt ? { createdAt: series.createdAt } : {}),
  };
}

/** Maps a whole catalog array through the projection. */
export function toPublicCatalog(items) {
  return Array.isArray(items) ? items.map(toPublicSeries).filter(Boolean) : [];
}

/**
 * Removes infrastructure / driver wording from an error before it is echoed in a
 * public JSON response (never leak Mongo hostnames, stack frames or env details).
 */
export function publicError(error, fallback = "Request failed. Please try again.") {
  const raw = typeof error === "string" ? error : error?.message || "";
  if (!raw) return fallback;
  if (/mongo|mongodb|econnrefused|getaddrinfo|enotfound|querySrv|koyeb|at\s+.*\(.*:\d+:\d+\)|topology|bufferCommands/i.test(raw)) {
    return fallback;
  }
  return raw.length > 180 ? `${raw.slice(0, 180)}…` : raw;
}
