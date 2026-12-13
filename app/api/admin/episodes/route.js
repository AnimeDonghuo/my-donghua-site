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
import { publicError } from "@/lib/public-data";
import { canonicalServerName } from "@/lib/server-names";
import { keepPlayableServers } from "@/lib/embed-url";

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
    // Keep every row that actually has a URL — an empty label must never cause a
    // valid player to be silently dropped (that used to leave the old player live).
    .filter((s) => s && String(s.embedUrl || "").trim())
    .map((s, idx) => ({
      ...s,
      name: canonicalServerName(String(s.name || "").trim() || `Server ${idx + 1}`, s.embedUrl),
    }));

  await Promise.all(
    cleaned.map(async (s) => {
      const resolved = await resolvePlayerUrl(s.embedUrl);
      // Never lose the URL if the resolver returns nothing.
      if (resolved && String(resolved).trim()) s.embedUrl = String(resolved).trim();
    })
  );
  // A player whose address has no id can never play (the "half URL" bug): it is
  // never stored, so an episode can never show a broken player.
  return keepPlayableServers(cleaned).players;
}

/**
 * Download mirrors: only rows that carry a URL are kept (a blank label must not
 * silently drop a real link), duplicates are removed, and empty placeholder rows
 * never reach the database — so the public "Download" panel only appears when a
 * link actually exists.
 */
function cleanDownloads(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const url = String(raw.url || "").trim();
    if (!url) continue;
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
        quality: episode.quality || "1080p",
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
      // Replacing an element inside a Mongoose subdocument array is not always
      // detected as a change — force it so the save can never be a no-op.
      series.markModified("episodes");
      await series.save();
      invalidateCatalogCache();

      // Re-read from MongoDB so everything below (and the response) uses the data
      // that is REALLY stored, never a stale in-memory copy.
      const savedDoc = await Series.findOne({ slug: seriesSlug }).lean();
      const savedEp = (savedDoc?.episodes || []).find((e) => Number(e.number) === epNum) || null;

      // ---- Telegram: always built from the FRESH saved episode ----
      let telegramResult = null;
      const telegramPayload = {
        title: series.title,
        season: Number(savedEp?.season || episodeData.season || 1),
        episodeNumber: epNum,
        totalEpisodes: isMovieTarget ? (savedDoc?.episodes || []).length : null,
        subtitle: savedEp?.subtitle || episodeData.subtitle,
        quality: savedEp?.quality || episodeData.quality,
        posterUrl: series.cover,
        contentType: isMovieTarget ? "movie" : "series",
        seriesSlug: series.slug,
        hasDownload: isMovieTarget
          ? hasRealDownloadLinks(savedEp?.downloadServers, savedDoc?.downloadServers)
          : hasRealDownloadLinks(savedEp?.downloadServers),
      };

      try {
        const config = await getTelegramConfig();
        if (config.isConfigured) {
          if (announce) {
            // Explicit "Broadcast" -> brand-new channel post for this episode.
            telegramResult = {
              action: "new-post",
              ...(await sendTelegramAnnouncement(telegramPayload)),
            };
            if (telegramResult.success && telegramResult.messageId) {
              await Series.updateOne(
                { slug: seriesSlug, "episodes.number": epNum },
                {
                  $set: {
                    "episodes.$.telegramAnnounced": true,
                    "episodes.$.telegramMessageId": telegramResult.messageId,
                  },
                }
              );
            }
          } else {
            // No broadcast requested -> only ever EDIT this exact episode's post.
            const ownMessageId = String(savedEp?.telegramMessageId || "").trim();
            if (ownMessageId) {
              telegramResult = {
                action: "edit-post",
                ...(await syncExistingTelegramAnnouncement({
                  ...telegramPayload,
                  messageId: ownMessageId,
                })),
              };
            } else {
              telegramResult = {
                action: "skipped",
                reason: "This episode has no channel post yet — tick “Broadcast Telegram Announcement” to create one.",
              };
            }
          }
        } else {
          telegramResult = { action: "skipped", reason: "Telegram is not configured." };
        }
      } catch (tgErr) {
        console.error("Telegram step failed:", tgErr.message);
        telegramResult = { action: "error", error: tgErr.message };
      }

    // Final re-read so the admin UI shows exactly what is stored (including the
    // Telegram message id we may have just attached).
    const finalDoc = await Series.findOne({ slug: seriesSlug }).lean();
    const finalEp = (finalDoc?.episodes || []).find((e) => Number(e.number) === epNum) || savedEp;

    return NextResponse.json({
      ok: true,
      message: `Episode ${epNum} saved successfully.`,
      episode: finalEp,
      episodes: finalDoc?.episodes || savedDoc?.episodes || series.episodes,
      telegram: telegramResult,
    });
  } catch (e) {
    console.error("Episode save error:", e?.message || e);
    return NextResponse.json({ error: publicError(e, "Could not save episode") }, { status: 500 });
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
