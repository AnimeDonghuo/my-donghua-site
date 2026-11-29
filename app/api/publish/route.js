import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { validatePublishAuth } from "@/lib/auth";
import {
  sendTelegramAnnouncement,
  syncExistingTelegramAnnouncement,
  getTelegramConfig,
} from "@/lib/telegram";
import { resolveServerList } from "@/lib/player-resolver";
import { invalidateCatalogCache } from "@/data/catalog";
import { parseAdminReleaseInput } from "@/lib/release-time";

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
 * Private Publishing API
 * Dispatches operations based on 'action' or payload structure:
 * - create_series
 * - create_movie
 * - add_episode
 * - update_content
 * - publish_content
 * - announce_telegram
 */
export async function POST(request) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Dual auth validation: API Key + AYU Phrase + Rate limiting
  const auth = await validatePublishAuth(request, body);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { action = "create_series" } = body;

  try {
    await connectDB();

    // 1. CREATE SERIES
    if (action === "create_series") {
      const {
        title,
        altTitle,
        slug,
        cover,
        banner,
        status = "Ongoing",
        type = "3D Donghua",
        releaseYear = new Date().getFullYear(),
        studio,
        genres = [],
        rating = "9.0",
        synopsis,
        subtitle = "English",
        quality = "4K",
        totalSeasons = 1,
        featured = false,
        episodes = [],
        announce = false,
      } = body;

      if (!title) return NextResponse.json({ error: "Title is required" }, { status: 400 });
      const finalSlug = slug ? slugify(slug) : slugify(title);

      const baseTime = Date.now();
      const resolvedEpisodes = Array.isArray(episodes)
        ? await Promise.all(
            episodes.map(async (ep) => {
              const offset = Number(ep?.season || 1) * 100000 + Number(ep?.number || 0);
              return {
                ...ep,
                addedAt: ep?.addedAt ? new Date(ep.addedAt) : new Date(baseTime + offset),
                servers: await resolveServerList(ep?.servers),
              };
            })
          )
        : [];
      resolvedEpisodes.sort((a, b) => Number(a.number || 0) - Number(b.number || 0));

      const seriesDoc = await Series.create({
        title,
        altTitle: altTitle || "",
        slug: finalSlug,
        contentType: "series",
        cover: cover || "",
        banner: banner || "",
        status,
        type,
        releaseYear: Number(releaseYear) || new Date().getFullYear(),
        studio: studio || "",
        genres: Array.isArray(genres) ? genres : [genres].filter(Boolean),
        rating: String(rating || "9.0"),
        synopsis: synopsis || "",
        subtitle,
        quality,
        totalSeasons: Number(totalSeasons) || 1,
        featured: Boolean(featured),
        episodes: resolvedEpisodes,
        published: true,
      });
      invalidateCatalogCache();

      let telegramResult = null;
      if (announce) {
        const config = await getTelegramConfig();
        if (config.isConfigured) {
          const firstEp = seriesDoc.episodes?.[0];
          const hasDownload =
            (Array.isArray(firstEp?.downloadServers) && firstEp.downloadServers.length > 0) ||
            (Array.isArray(seriesDoc.downloadServers) && seriesDoc.downloadServers.length > 0);
          telegramResult = await sendTelegramAnnouncement({
            title: seriesDoc.title,
            season: seriesDoc.totalSeasons,
            episodeNumber: firstEp?.number || 1,
            subtitle: seriesDoc.subtitle,
            quality: seriesDoc.quality,
            posterUrl: seriesDoc.cover,
            contentType: "series",
            seriesSlug: seriesDoc.slug,
            hasDownload,
          });
          if (telegramResult.success && telegramResult.messageId) {
            seriesDoc.telegramAnnounced = true;
            seriesDoc.telegramMessageId = telegramResult.messageId;
            await seriesDoc.save();
          }
        }
      }

      return NextResponse.json({
        ok: true,
        message: "Series created successfully",
        data: seriesDoc,
        telegram: telegramResult,
      }, { status: 201 });
    }

    // 2. CREATE MOVIE
    if (action === "create_movie") {
      const {
        title,
        altTitle,
        slug,
        cover,
        banner,
        releaseYear = new Date().getFullYear(),
        studio,
        genres = [],
        rating = "9.0",
        synopsis,
        subtitle = "English",
        quality = "4K",
        streamingServers = [],
        downloadServers = [],
        episodes = [],
        parts = [],
        announce = false,
      } = body;

      if (!title) return NextResponse.json({ error: "Title is required" }, { status: 400 });
      const finalSlug = slug ? slugify(slug) : slugify(title);

      const rawParts = Array.isArray(parts) && parts.length > 0 ? parts : Array.isArray(episodes) ? episodes : [];
      const baseTime = Date.now();
      const resolvedParts = await Promise.all(
        rawParts.map(async (part, idx) => {
          const num = Number(part?.number || idx + 1);
          return {
            number: num,
            season: 1,
            title: part?.title || `Part ${num}`,
            releasedAt: String(releaseYear || new Date().getFullYear()),
            subtitle: part?.subtitle || subtitle || "English",
            quality: part?.quality || quality || "4K",
            addedAt: part?.addedAt ? new Date(part.addedAt) : new Date(baseTime + num),
            servers: await resolveServerList(part?.servers || part?.streamingServers || []),
            downloadServers: Array.isArray(part?.downloadServers) ? part.downloadServers : [],
          };
        })
      );
      resolvedParts.sort((a, b) => Number(a.number || 0) - Number(b.number || 0));

      const topServers = await resolveServerList(streamingServers);
      const effectiveTopServers =
        topServers.length > 0
          ? topServers
          : resolvedParts[0]?.servers?.length
          ? resolvedParts[0].servers
          : [];

      const movieDoc = await Series.create({
        title,
        altTitle: altTitle || "",
        slug: finalSlug,
        contentType: "movie",
        cover: cover || "",
        banner: banner || "",
        status: "Completed",
        type: "Movie",
        releaseYear: Number(releaseYear) || new Date().getFullYear(),
        studio: studio || "",
        genres: Array.isArray(genres) ? genres : [genres].filter(Boolean),
        rating: String(rating || "9.0"),
        synopsis: synopsis || "",
        subtitle,
        quality,
        streamingServers: effectiveTopServers,
        downloadServers: Array.isArray(downloadServers) ? downloadServers : [],
        episodes: resolvedParts,
        published: true,
      });
      invalidateCatalogCache();

      let telegramResult = null;
      if (announce) {
        const movieHasDl =
          (Array.isArray(movieDoc.downloadServers) && movieDoc.downloadServers.length > 0) ||
          (Array.isArray(movieDoc.episodes) &&
            movieDoc.episodes.some((ep) => Array.isArray(ep?.downloadServers) && ep.downloadServers.length > 0));
        telegramResult = await sendTelegramAnnouncement({
          title: movieDoc.title,
          totalEpisodes: movieDoc.episodes?.length > 1 ? movieDoc.episodes.length : null,
          subtitle: movieDoc.subtitle,
          quality: movieDoc.quality,
          posterUrl: movieDoc.cover,
          contentType: "movie",
          seriesSlug: movieDoc.slug,
          hasDownload: movieHasDl,
        });
        if (telegramResult.success && telegramResult.messageId) {
          movieDoc.telegramAnnounced = true;
          movieDoc.telegramMessageId = telegramResult.messageId;
          await movieDoc.save();
        }
      }

      return NextResponse.json({
        ok: true,
        message: "Movie created successfully",
        data: movieDoc,
        telegram: telegramResult,
      }, { status: 201 });
    }

    // 3. ADD EPISODE
    if (action === "add_episode") {
      const {
        seriesSlug,
        number,
        season = 1,
        title = "",
        releasedAt = "Just now",
        subtitle = "English",
        quality = "4K",
        servers = [],
        downloadServers = [],
        announce = false,
      } = body;

      if (!seriesSlug) return NextResponse.json({ error: "seriesSlug is required" }, { status: 400 });
      if (number === undefined || number === null) {
        return NextResponse.json({ error: "Episode number is required" }, { status: 400 });
      }

      const seriesDoc = await Series.findOne({ slug: seriesSlug });
      if (!seriesDoc) return NextResponse.json({ error: "Series not found" }, { status: 404 });

      const priorSeriesTime = new Date(seriesDoc.updatedAt || seriesDoc.createdAt || 0).getTime();
      seriesDoc.episodes.forEach((ep) => {
        if (!ep.addedAt) {
          const offset = Number(ep.season || 1) * 100000 + Number(ep.number || 0);
          ep.addedAt = new Date(priorSeriesTime + offset);
        }
      });

      const existingIdx = seriesDoc.episodes.findIndex((e) => e.number === Number(number));
      const existingEp = existingIdx >= 0 ? seriesDoc.episodes[existingIdx] : null;

      const fallbackPubDate = existingEp?.addedAt ? new Date(existingEp.addedAt) : new Date();
      const { releaseDate: parsedPubDate, customLabel: pubCustomLabel } = parseAdminReleaseInput(
        releasedAt,
        fallbackPubDate
      );

      const newEp = {
        number: Number(number),
        season: Number(season) || 1,
        title: title || `Episode ${number}`,
        releasedAt: pubCustomLabel,
        subtitle: subtitle || "English",
        quality: quality || "4K",
        views: Number(existingEp?.views || 0),
        servers: await resolveServerList(servers),
        downloadServers: Array.isArray(downloadServers) ? downloadServers : [],
        telegramAnnounced: existingEp?.telegramAnnounced || false,
        telegramMessageId: existingEp?.telegramMessageId || "",
        addedAt: parsedPubDate,
      };

      // Check if episode already exists, replace or append
      if (existingIdx >= 0) {
        seriesDoc.episodes[existingIdx] = newEp;
      } else {
        seriesDoc.episodes.push(newEp);
      }

      // Sort episodes ascending by number
      seriesDoc.episodes.sort((a, b) => a.number - b.number);
      await seriesDoc.save();
      invalidateCatalogCache();

      let telegramResult = null;
      const epHasDownload =
        (Array.isArray(newEp.downloadServers) && newEp.downloadServers.length > 0) ||
        (Array.isArray(seriesDoc.downloadServers) && seriesDoc.downloadServers.length > 0);

      if (announce) {
        telegramResult = await sendTelegramAnnouncement({
          title: seriesDoc.title,
          season: newEp.season,
          episodeNumber: newEp.number,
          subtitle: newEp.subtitle,
          quality: newEp.quality,
          posterUrl: seriesDoc.cover,
          contentType: "series",
          seriesSlug: seriesDoc.slug,
          hasDownload: epHasDownload,
        });

        if (telegramResult.success) {
          const updatedEp = seriesDoc.episodes.find((e) => e.number === Number(number));
          if (updatedEp) {
            updatedEp.telegramAnnounced = true;
            updatedEp.telegramMessageId = telegramResult.messageId;
            await seriesDoc.save();
          }
        }
      } else if (newEp.telegramMessageId || existingIdx >= 0) {
        telegramResult = await syncExistingTelegramAnnouncement({
          messageId: newEp.telegramMessageId,
          title: seriesDoc.title,
          season: newEp.season,
          episodeNumber: newEp.number,
          subtitle: newEp.subtitle,
          quality: newEp.quality,
          contentType: "series",
          seriesSlug: seriesDoc.slug,
          hasDownload: epHasDownload,
        }).catch(() => null);
      }

      return NextResponse.json({
        ok: true,
        message: `Episode ${number} added to ${seriesDoc.title}`,
        episode: newEp,
        telegram: telegramResult,
      });
    }

    // 4. UPDATE CONTENT
    if (action === "update_content") {
      const { slug, ...updates } = body;
      if (!slug) return NextResponse.json({ error: "slug is required" }, { status: 400 });

      delete updates.apiKey;
      delete updates.ayuPhrase;
      delete updates.ayu;
      delete updates.action;

      if (Array.isArray(updates.streamingServers)) {
        updates.streamingServers = await resolveServerList(updates.streamingServers);
      }
      if (Array.isArray(updates.episodes)) {
        const existingDoc = await Series.findOne({ slug }).lean();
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
              addedAt: ep?.addedAt
                ? new Date(ep.addedAt)
                : prev?.addedAt
                ? new Date(prev.addedAt)
                : new Date(priorTime + offset),
              servers: await resolveServerList(ep?.servers),
            };
          })
        );
        updates.episodes.sort((a, b) => Number(a.number || 0) - Number(b.number || 0));
      }

      const updatedDoc = await Series.findOneAndUpdate({ slug }, updates, { new: true });
      if (!updatedDoc) return NextResponse.json({ error: "Content not found" }, { status: 404 });
      invalidateCatalogCache();

      // Auto-sync any previously sent Telegram announcement if downloads or metadata changed
      try {
        const isMov = updatedDoc.contentType === "movie" || updatedDoc.type === "Movie";
        const latestEp = updatedDoc.episodes?.[updatedDoc.episodes.length - 1];
        const hasDl =
          (Array.isArray(updatedDoc.downloadServers) && updatedDoc.downloadServers.length > 0) ||
          (Array.isArray(updatedDoc.episodes) &&
            updatedDoc.episodes.some((ep) => Array.isArray(ep?.downloadServers) && ep.downloadServers.length > 0));
        await syncExistingTelegramAnnouncement({
          messageId: updatedDoc.telegramMessageId,
          title: updatedDoc.title,
          season: latestEp?.season || updatedDoc.totalSeasons || 1,
          episodeNumber: isMov ? null : latestEp?.number,
          totalEpisodes: isMov && updatedDoc.episodes?.length > 1 ? updatedDoc.episodes.length : null,
          subtitle: latestEp?.subtitle || updatedDoc.subtitle || "English",
          quality: latestEp?.quality || updatedDoc.quality || "4K",
          contentType: isMov ? "movie" : "series",
          seriesSlug: updatedDoc.slug,
          hasDownload: hasDl,
        });
      } catch {
        // ignore
      }

      return NextResponse.json({
        ok: true,
        message: "Content updated successfully",
        data: updatedDoc,
      });
    }

    // 5. PUBLISH / UNPUBLISH CONTENT
    if (action === "publish_content") {
      const { slug, published = true } = body;
      if (!slug) return NextResponse.json({ error: "slug is required" }, { status: 400 });

      const updatedDoc = await Series.findOneAndUpdate(
        { slug },
        { published: Boolean(published) },
        { new: true }
      );
      if (!updatedDoc) return NextResponse.json({ error: "Content not found" }, { status: 404 });
      invalidateCatalogCache();

      return NextResponse.json({
        ok: true,
        message: `Content ${published ? "published" : "unpublished"} successfully`,
        data: updatedDoc,
      });
    }

    // 6. TRIGGER TELEGRAM ANNOUNCEMENT
    if (action === "announce_telegram") {
      const { slug, episodeNumber, overrideTitle, overrideChannelId } = body;
      if (!slug) return NextResponse.json({ error: "slug is required" }, { status: 400 });

      const doc = await Series.findOne({ slug });
      if (!doc) return NextResponse.json({ error: "Series or movie not found" }, { status: 404 });

      const isMovie = doc.contentType === "movie" || doc.type === "Movie";
      let epObj = null;
      if (!isMovie && episodeNumber) {
        epObj = doc.episodes?.find((e) => e.number === Number(episodeNumber));
      } else if (!isMovie && doc.episodes?.length) {
        epObj = doc.episodes[doc.episodes.length - 1]; // latest episode
      }

      const hasDl =
        (Array.isArray(epObj?.downloadServers) && epObj.downloadServers.length > 0) ||
        (Array.isArray(doc.downloadServers) && doc.downloadServers.length > 0) ||
        (isMovie &&
          Array.isArray(doc.episodes) &&
          doc.episodes.some((e) => Array.isArray(e?.downloadServers) && e.downloadServers.length > 0));

      const result = await sendTelegramAnnouncement({
        title: overrideTitle || doc.title,
        season: epObj ? epObj.season : doc.totalSeasons || 1,
        episodeNumber: epObj ? epObj.number : null,
        totalEpisodes: isMovie && doc.episodes?.length > 1 ? doc.episodes.length : null,
        subtitle: epObj?.subtitle || doc.subtitle || "English",
        quality: epObj?.quality || doc.quality || "4K",
        posterUrl: doc.cover,
        contentType: isMovie ? "movie" : "series",
        seriesSlug: doc.slug,
        hasDownload: hasDl,
        overrideChannelId,
      });

      return NextResponse.json({
        ok: result.success,
        telegram: result,
      });
    }

    return NextResponse.json({ error: `Unknown action: '${action}'` }, { status: 400 });
  } catch (err) {
    console.error("Publishing API error:", err);
    return NextResponse.json(
      { error: err.code === 11000 ? "Slug conflict: That item already exists" : err.message },
      { status: 500 }
    );
  }
}
