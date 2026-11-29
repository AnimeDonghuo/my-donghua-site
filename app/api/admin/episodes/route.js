import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import {
  sendTelegramAnnouncement,
  syncExistingTelegramAnnouncement,
  getTelegramConfig,
  hasRealDownloadLinks,
} from "@/lib/telegram";
import { resolvePlayerUrl } from "@/lib/player-resolver";
import { invalidateCatalogCache } from "@/data/catalog";
import { parseAdminReleaseInput } from "@/lib/release-time";

export const runtime = "nodejs";

/**
 * Drop player-server rows that have no usable URL (empty placeholder rows from
 * the admin form) so an episode can be saved before a player link is added.
 * Dailymotion watch links are upgraded to the working geo-player embed URL.
 */
async function cleanServers(list) {
  if (!Array.isArray(list)) return [];
  const cleaned = list
    .map((s) => (s && typeof s === "object" ? { ...s } : null))
    .filter((s) => s && String(s.name || "").trim() && String(s.embedUrl || "").trim());
  await Promise.all(
    cleaned.map(async (s) => {
      s.embedUrl = await resolvePlayerUrl(s.embedUrl);
    })
  );
  return cleaned;
}

function cleanDownloads(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((s) => (s && typeof s === "object" ? { ...s } : null))
    .filter((s) => s && String(s.name || "").trim() && String(s.url || "").trim());
}

export async function POST(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    const body = await request.json();
    const { seriesSlug, episode, announce = false } = body;

    if (!seriesSlug || !episode || episode.number === undefined) {
      return NextResponse.json(
        { error: "seriesSlug and episode with number are required" },
        { status: 400 }
      );
    }

    const series = await Series.findOne({ slug: seriesSlug });
    if (!series) return NextResponse.json({ error: "Series not found" }, { status: 404 });

    const epNum = Number(episode.number);
    const existingIndex = series.episodes.findIndex((e) => e.number === epNum);
    const priorSeriesTime = new Date(series.updatedAt || series.createdAt || 0).getTime();

    // Backfill older episodes without addedAt so adding a new episode only pushes
    // the new episode to the top of Latest Episode Releases
    series.episodes.forEach((ep) => {
      if (!ep.addedAt) {
        const offset = Number(ep.season || 1) * 100000 + Number(ep.number || 0);
        ep.addedAt = new Date(priorSeriesTime + offset);
      }
    });

    const existingEp = existingIndex >= 0 ? series.episodes[existingIndex] : null;
    // Detect if existing episodes were previously stamped with identical timestamps
    // (within 2s, e.g. from an earlier bulk edit) and untangle them by episode order!
    const existingTimes = series.episodes
      .map((ep) => (ep?.addedAt ? new Date(ep.addedAt).getTime() : NaN))
      .filter((t) => Number.isFinite(t));
    const minExisting = existingTimes.length ? Math.min(...existingTimes) : priorSeriesTime;
    const maxExisting = existingTimes.length ? Math.max(...existingTimes) : priorSeriesTime;
    if (series.episodes.length > 1 && maxExisting - minExisting <= 2000) {
      series.episodes.forEach((ep) => {
        const offset = Number(ep.season || 1) * 100000 + Number(ep.number || 0);
        ep.addedAt = new Date(minExisting + offset);
      });
    }

    // Resolve real release timestamp & optional custom label:
    // - If left empty (Auto): new episodes use `new Date()`; edited episodes keep their
    //   existing `addedAt` unless `episode.releaseDate` was explicitly edited.
    // - If admin picked an explicit `releaseDate` (datetime picker) OR typed a relative/date
    //   phrase like "4 min ago", "2 hours ago", "Yesterday", "2026-11-29": convert to a real
    //   `Date` in `addedAt` and clear static text (`releasedAt: ""`) so it keeps ticking live!
    const fallbackTimestamp =
      existingEp?.addedAt && existingIndex >= 0 && episode.bumpToTop !== true
        ? new Date(existingEp.addedAt)
        : new Date();

    const explicitInput = String(episode.releaseDate || episode.releasedAt || "").trim();
    const { releaseDate: resolvedDate, customLabel } = parseAdminReleaseInput(
      explicitInput,
      fallbackTimestamp
    );

      const isMovieTarget = series.contentType === "movie" || series.type === "Movie";
      const episodeData = {
        number: epNum,
        season: Number(episode.season) || 1,
        title: episode.title || (isMovieTarget ? `Part ${epNum}` : `Episode ${epNum}`),
        releasedAt: customLabel,
        subtitle: episode.subtitle || "English",
        quality: episode.quality || "4K",
        synopsis: episode.synopsis || "",
        views: Number(existingEp?.views || 0),
        servers: await cleanServers(episode.servers),
        downloadServers: cleanDownloads(episode.downloadServers),
        telegramAnnounced: existingEp?.telegramAnnounced || false,
        telegramMessageId: existingEp?.telegramMessageId || "",
        addedAt: resolvedDate,
      };

      if (existingIndex >= 0) {
        series.episodes[existingIndex] = episodeData;
      } else {
        series.episodes.push(episodeData);
      }

      series.episodes.sort((a, b) => a.number - b.number);
      if (isMovieTarget && epNum === 1 && episodeData.servers.length > 0) {
        series.streamingServers = episodeData.servers;
      }
      await series.save();
      invalidateCatalogCache();

      let telegramResult = null;
      // For episodes: ONLY check THIS episode's real download links (never let an older/series-level
      // field falsely mark a brand-new episode as having downloads when no download link was added to it!)
      const epHasDownload = isMovieTarget
        ? hasRealDownloadLinks(episodeData.downloadServers, series.downloadServers)
        : hasRealDownloadLinks(episodeData.downloadServers);

      if (announce) {
        try {
          const config = await getTelegramConfig();
          if (config.isConfigured) {
            telegramResult = await sendTelegramAnnouncement({
              title: series.title,
              season: episodeData.season,
              episodeNumber: episodeData.number,
              totalEpisodes: isMovieTarget ? series.episodes.length : null,
              subtitle: episodeData.subtitle,
              quality: episodeData.quality,
              posterUrl: series.cover,
              contentType: isMovieTarget ? "movie" : "series",
              seriesSlug: series.slug,
              hasDownload: epHasDownload,
            });

            if (telegramResult.success) {
              const ep = series.episodes.find((e) => e.number === epNum);
              if (ep) {
                ep.telegramAnnounced = true;
                ep.telegramMessageId = telegramResult.messageId;
                await series.save();
              }
            }
          }
        } catch (tgErr) {
          console.error("Auto Telegram announcement failed:", tgErr.message);
        }
      } else if (episodeData.telegramMessageId || existingIndex >= 0) {
        // Automatically edit the existing Telegram post in-place whenever the admin
        // later adds/removes download links (or updates subtitle/quality) without reposting!
        try {
          telegramResult = await syncExistingTelegramAnnouncement({
            messageId: episodeData.telegramMessageId,
            title: series.title,
            season: episodeData.season,
            episodeNumber: episodeData.number,
            totalEpisodes: isMovieTarget ? series.episodes.length : null,
            subtitle: episodeData.subtitle,
            quality: episodeData.quality,
            contentType: isMovieTarget ? "movie" : "series",
            seriesSlug: series.slug,
            hasDownload: epHasDownload,
          });
        } catch (syncErr) {
          console.error("Auto Telegram in-place sync failed:", syncErr.message);
        }
      }

    return NextResponse.json({
      ok: true,
      message: `Episode ${epNum} saved successfully.`,
      episodes: series.episodes,
      telegram: telegramResult,
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

export async function DELETE(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    const { seriesSlug, episodeNumber } = await request.json();

    if (!seriesSlug || episodeNumber === undefined) {
      return NextResponse.json(
        { error: "seriesSlug and episodeNumber are required" },
        { status: 400 }
      );
    }

    const series = await Series.findOne({ slug: seriesSlug });
    if (!series) return NextResponse.json({ error: "Series not found" }, { status: 404 });

    series.episodes = series.episodes.filter((e) => e.number !== Number(episodeNumber));
    await series.save();
    invalidateCatalogCache();

    return NextResponse.json({
      ok: true,
      message: `Episode ${episodeNumber} removed.`,
      episodes: series.episodes,
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
