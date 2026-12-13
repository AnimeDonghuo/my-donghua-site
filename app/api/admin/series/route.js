import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { isAdmin } from "@/lib/auth";
import {
  sendTelegramAnnouncement,
  syncExistingTelegramAnnouncement,
  getTelegramConfig,
  hasRealDownloadLinks,
} from "@/lib/telegram";
import { resolvePlayerUrl } from "@/lib/player-resolver";
import { invalidateCatalogCache } from "@/data/catalog";
import { canonicalServerName } from "@/lib/server-names";
import { keepPlayableServers } from "@/lib/embed-url";

export const runtime = "nodejs";

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Drop player-server rows that have no usable URL (e.g. empty placeholder rows
 * from the admin form) so a series/movie can be saved before players are added.
 * Dailymotion watch links are upgraded to the working geo-player embed URL so
 * the stored content plays everywhere without further conversion.
 */
async function cleanServers(list) {
  if (!Array.isArray(list)) return [];
  // Keep every row that has a URL (a blank label must never drop a real player)
  // and normalise the label, so "Hardsub English Ok.ru" becomes just "Ok.ru".
  const cleaned = list
    .map((s) => (s && typeof s === "object" ? { ...s } : null))
    .filter((s) => s && String(s.embedUrl || "").trim())
    .map((s, idx) => ({
      ...s,
      name: canonicalServerName(String(s.name || "").trim() || `Server ${idx + 1}`, s.embedUrl),
    }));
  await Promise.all(
    cleaned.map(async (s) => {
      const resolved = await resolvePlayerUrl(s.embedUrl);
      if (resolved && String(resolved).trim()) s.embedUrl = String(resolved).trim();
    })
  );
  // A player whose address has no id can never play (the "half URL" bug).
  return keepPlayableServers(cleaned).players;
}

function cleanDownloads(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const url = String(raw.url || "").trim();
    if (!url) continue; // empty placeholder rows are dropped, not shown publicly
    const key = url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      ...raw,
      name: String(raw.name || "").trim() || "Download",
      url,
      quality: String(raw.quality || "1080p").trim(),
    });
    if (out.length >= 10) break;
  }
  return out;
}

export async function GET(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const rows = await Series.find().sort({ updatedAt: -1 }).lean();
    return NextResponse.json(rows);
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
    delete body._id;
    delete body.__v;

    if (!body.title || !body.title.trim()) {
      return NextResponse.json({ error: "Title is required" }, { status: 400 });
    }

    if (!body.slug || !body.slug.trim()) {
      body.slug = slugify(body.title);
    } else {
      body.slug = slugify(body.slug);
    }

    // Keep contentType and type consistent for movies vs series
    if (body.contentType === "movie" || body.type === "Movie") {
      body.contentType = "movie";
      body.type = "Movie";
    } else {
      body.contentType = "series";
      if (!body.type || body.type === "Movie") body.type = "3D Donghua";
    }

    // Strip empty player/download rows so saving never fails just because
    // the form still has empty placeholder server fields.
    body.streamingServers = await cleanServers(body.streamingServers);
    body.downloadServers = cleanDownloads(body.downloadServers);
    if (Array.isArray(body.episodes)) {
      const baseTime = Date.now();
      body.episodes = await Promise.all(
        body.episodes.map(async (ep) => {
          const offset = Number(ep?.season || 1) * 100000 + Number(ep?.number || 0);
          return {
            ...ep,
            addedAt: ep?.addedAt ? new Date(ep.addedAt) : new Date(baseTime + offset),
            servers: await cleanServers(ep?.servers),
            downloadServers: cleanDownloads(ep?.downloadServers),
          };
        })
      );
      body.episodes.sort((a, b) => Number(a.number || 0) - Number(b.number || 0));
    }

    // For Multi-Part Movies: if `streamingServers` wasn't explicitly set, mirror Part 1's
    // servers into `streamingServers` so legacy callers / single-link fallbacks always work.
    if (
      body.contentType === "movie" &&
      body.streamingServers.length === 0 &&
      Array.isArray(body.episodes) &&
      body.episodes.length > 0 &&
      Array.isArray(body.episodes[0]?.servers) &&
      body.episodes[0].servers.length > 0
    ) {
      body.streamingServers = body.episodes[0].servers;
    }

    const doc = await Series.create(body);
    invalidateCatalogCache();

    // Optional Telegram Announcement
    if (body.announceTelegram) {
      try {
        const config = await getTelegramConfig();
        if (config.isConfigured) {
          const isMovie = doc.contentType === "movie";
          const firstEp = doc.episodes?.[0];
          const moviePartsCount = isMovie ? (doc.episodes?.length || 0) : 0;
          const hasDownload = isMovie
            ? hasRealDownloadLinks(
                doc.downloadServers,
                ...(Array.isArray(doc.episodes) ? doc.episodes.map((ep) => ep?.downloadServers) : [])
              )
            : hasRealDownloadLinks(firstEp?.downloadServers);
          const tgRes = await sendTelegramAnnouncement({
            title: doc.title,
            season: doc.totalSeasons || 1,
            episodeNumber: isMovie ? null : (firstEp?.number || 1),
            totalEpisodes: moviePartsCount > 1 ? moviePartsCount : null,
            subtitle: doc.subtitle || "English",
            quality: doc.quality || "1080p",
            posterUrl: doc.cover,
            contentType: doc.contentType,
            seriesSlug: doc.slug,
            hasDownload,
          });
          if (tgRes.success && tgRes.messageId) {
            doc.telegramAnnounced = true;
            doc.telegramMessageId = tgRes.messageId;
            await doc.save();
          }
        }
      } catch (tgErr) {
        console.error("Auto Telegram announcement on create failed:", tgErr.message);
      }
    }

    return NextResponse.json(doc, { status: 201 });
  } catch (e) {
    return NextResponse.json(
      { error: e.code === 11000 ? "A series or movie with that slug already exists" : e.message },
      { status: 400 }
    );
  }
}

export async function PUT(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const body = await request.json();
    const { slug, originalSlug, ...updates } = body;
    const lookupSlug = slugify(originalSlug || slug);
    const nextSlug = slugify(slug || originalSlug);
    if (!lookupSlug) return NextResponse.json({ error: "slug is required" }, { status: 400 });

    delete updates._id;
    delete updates.__v;
    updates.slug = nextSlug;

    if (updates.contentType === "movie" || updates.type === "Movie") {
      updates.contentType = "movie";
      updates.type = "Movie";
    } else if (updates.contentType === "series") {
      if (!updates.type || updates.type === "Movie") updates.type = "3D Donghua";
    }

    // Strip empty player/download rows (same as POST)
    updates.streamingServers = await cleanServers(updates.streamingServers);
    updates.downloadServers = cleanDownloads(updates.downloadServers);
    if (Array.isArray(updates.episodes)) {
      const existingDoc = await Series.findOne({ slug: lookupSlug }).lean();
      const priorTime = new Date(
        existingDoc?.updatedAt || existingDoc?.createdAt || Date.now()
      ).getTime();
      const existingEpMap = new Map(
        (existingDoc?.episodes || []).map((e) => [Number(e.number), e])
      );

      updates.episodes = await Promise.all(
        updates.episodes.map(async (ep) => {
          const prev = existingEpMap.get(Number(ep?.number));
          const offset = Number(ep?.season || 1) * 100000 + Number(ep?.number || 0);
          return {
            ...ep,
            views: Number(ep?.views ?? prev?.views ?? 0),
            addedAt: ep?.addedAt
              ? new Date(ep.addedAt)
              : prev?.addedAt
              ? new Date(prev.addedAt)
              : new Date(priorTime + offset),
            servers: await cleanServers(ep?.servers),
            downloadServers: cleanDownloads(ep?.downloadServers),
          };
        })
      );
      updates.episodes.sort((a, b) => Number(a.number || 0) - Number(b.number || 0));

      // For Multi-Part Movies: sync Part 1's servers into `streamingServers` when empty
      if (
        updates.contentType === "movie" &&
        updates.streamingServers.length === 0 &&
        updates.episodes.length > 0 &&
        Array.isArray(updates.episodes[0]?.servers) &&
        updates.episodes[0].servers.length > 0
      ) {
        updates.streamingServers = updates.episodes[0].servers;
      }
    } else {
      delete updates.episodes;
    }

    const doc = await Series.findOneAndUpdate({ slug: lookupSlug }, updates, {
      new: true,
      runValidators: true,
    });

    if (!doc) return NextResponse.json({ error: "Series or movie not found" }, { status: 404 });
    invalidateCatalogCache();

    const isMovie = doc.contentType === "movie";
    const latestEp = doc.episodes?.[doc.episodes.length - 1];
    const moviePartsCount = isMovie ? (doc.episodes?.length || 0) : 0;
    const hasDownload = isMovie
      ? hasRealDownloadLinks(
          doc.downloadServers,
          ...(Array.isArray(doc.episodes) ? doc.episodes.map((ep) => ep?.downloadServers) : [])
        )
      : hasRealDownloadLinks(latestEp?.downloadServers);

    // Optional Telegram Announcement on update (new post) OR automatic in-place post sync!
    if (body.announceTelegram) {
      try {
        const tgRes = await sendTelegramAnnouncement({
          title: doc.title,
          season: latestEp?.season || doc.totalSeasons || 1,
          episodeNumber: isMovie ? null : latestEp?.number,
          totalEpisodes: moviePartsCount > 1 ? moviePartsCount : null,
          subtitle: latestEp?.subtitle || doc.subtitle || "English",
          quality: latestEp?.quality || doc.quality || "1080p",
          posterUrl: doc.cover,
          contentType: doc.contentType,
          seriesSlug: doc.slug,
          hasDownload,
        });
        if (tgRes.success && tgRes.messageId) {
          doc.telegramAnnounced = true;
          doc.telegramMessageId = tgRes.messageId;
          await doc.save();
        }
      } catch (tgErr) {
        console.error("Auto Telegram announcement on update failed:", tgErr.message);
      }
    } else if (body.syncTelegram === true) {
      // Only touch the channel post when the admin explicitly asked for a sync.
      // (A silent auto-sync here used to rewrite the latest channel post with
      // series-level data — making it look like an old episode was re-posted.)
      try {
        await syncExistingTelegramAnnouncement({
          messageId: doc.telegramMessageId,
          title: doc.title,
          season: latestEp?.season || doc.totalSeasons || 1,
          episodeNumber: isMovie ? null : latestEp?.number,
          totalEpisodes: moviePartsCount > 1 ? moviePartsCount : null,
          subtitle: latestEp?.subtitle || doc.subtitle || "English",
          quality: latestEp?.quality || doc.quality || "1080p",
          contentType: doc.contentType,
          seriesSlug: doc.slug,
          hasDownload,
        });
      } catch (syncErr) {
        console.error("Auto Telegram in-place sync on series/movie update failed:", syncErr.message);
      }
    }

    return NextResponse.json(doc);
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}

export async function PATCH(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const body = await request.json();
    const { slug, featured, published, status, contentType, type } = body;
    if (!slug) return NextResponse.json({ error: "slug is required" }, { status: 400 });

    const updates = {};
    if (featured !== undefined) updates.featured = Boolean(featured);
    if (published !== undefined) updates.published = Boolean(published);
    if (status !== undefined) updates.status = status;

    // Small, explicit whitelist so the admin can also CLEAR a poster / banner /
    // text field straight from the content list without a full form save.
    const SCALAR_FIELDS = [
      "cover",
      "banner",
      "altTitle",
      "synopsis",
      "studio",
      "rating",
      "quality",
      "subtitle",
      "type",
      "releaseYear",
      "totalSeasons",
    ];
    for (const field of SCALAR_FIELDS) {
      if (body[field] !== undefined) {
        if (field === "releaseYear" || field === "totalSeasons") {
          const num = Number(body[field]);
          updates[field] = Number.isFinite(num) ? num : 1;
        } else {
          // Empty string is a valid value here — that is how an image is removed.
          updates[field] = String(body[field] ?? "").trim();
        }
      }
    }
    if (Array.isArray(body.genres)) {
      updates.genres = body.genres.map((g) => String(g || "").trim()).filter(Boolean);
    }
    if (contentType === "movie" || type === "Movie") {
      updates.contentType = "movie";
      updates.type = "Movie";
    } else if (contentType === "series") {
      updates.contentType = "series";
      updates.type = type && type !== "Movie" ? type : "3D Donghua";
    }

    const doc = await Series.findOneAndUpdate({ slug }, updates, { new: true });
    if (!doc) return NextResponse.json({ error: "Item not found" }, { status: 404 });
    invalidateCatalogCache();
    return NextResponse.json(doc);
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}

export async function DELETE(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const { slug } = await request.json();
    if (!slug) return NextResponse.json({ error: "slug is required" }, { status: 400 });
    const result = await Series.deleteOne({ slug });
    invalidateCatalogCache();
    return NextResponse.json({ ok: true, deletedCount: result.deletedCount });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}
