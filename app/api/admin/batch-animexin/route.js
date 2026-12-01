import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { scrapeAnimexinPage } from "@/lib/animexin-scraper";
import { resolvePlayerUrl } from "@/lib/player-resolver";
import { invalidateCatalogCache } from "@/data/catalog";
import {
  sendTelegramAnnouncement,
  getTelegramConfig,
  hasRealDownloadLinks,
} from "@/lib/telegram";
import { publicError } from "@/lib/public-data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** "Ancient God Sovereign Episode 39 Indonesia English Sub" -> "Ancient God Sovereign" */
function deriveSeriesTitle(pageTitle = "", url = "") {
  let t = String(pageTitle || "").trim();
  if (!t) {
    try {
      const path = new URL(url).pathname.split("/").filter(Boolean).pop() || "";
      t = path.replace(/-/g, " ");
    } catch {}
  }
  t = t
    .replace(/\s*[-–|]\s*animexin.*$/i, "")
    .replace(/\b(episode|ep)\.?\s*\d+.*$/i, "")
    .replace(/\b(subtitle\s+indonesia|indonesia|english\s+sub|sub\s*indo|subtitle\s+english)\b.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return t || "Untitled Donghua";
}

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function cleanServers(list) {
  if (!Array.isArray(list)) return [];
  const cleaned = list
    .map((s) => (s && typeof s === "object" ? { ...s } : null))
    .filter((s) => s && String(s.embedUrl || "").trim())
    .map((s, i) => ({ ...s, name: String(s.name || "").trim() || `Server ${i + 1}` }));

  await Promise.all(
    cleaned.map(async (s) => {
      const resolved = await resolvePlayerUrl(s.embedUrl);
      if (resolved && String(resolved).trim()) s.embedUrl = String(resolved).trim();
    })
  );
  return cleaned;
}

/**
 * POST /api/admin/batch-animexin
 *
 * Body:
 *   { mode: "scan",  urls: ["https://animexin.dev/...-episode-39/", ...] }
 *     -> returns one row per URL with the detected series title, episode number
 *        and scraped players. Nothing is written to the database.
 *
 *   { mode: "import", items: [{ url, seriesTitle, episodeNumber, servers,
 *                               season, subtitle, quality, createSeries, announce }],
 *     announce?: boolean }
 *     -> creates any missing series, upserts every episode, then (optionally)
 *        posts one Telegram announcement per episode, sequentially with a small
 *        delay so the Bot API rate limit is never hit.
 */
export async function POST(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    const body = await request.json();
    const mode = String(body.mode || "scan");

    /* ---------------- SCAN (dry run, no DB writes) ---------------- */
    if (mode === "scan") {
      const urls = (Array.isArray(body.urls) ? body.urls : [])
        .map((u) => String(u || "").trim())
        .filter(Boolean)
        .slice(0, 40);

      if (!urls.length) {
        return NextResponse.json({ error: "Paste at least one AnimeXin URL." }, { status: 400 });
      }

      const existing = await Series.find({}, { slug: 1, title: 1, altTitle: 1 }).lean();
      const bySlug = new Map(existing.map((s) => [s.slug, s]));

      const rows = [];
      // Sequential + small concurrency keeps the free-tier container alive.
      for (const url of urls) {
        try {
          const data = await scrapeAnimexinPage(url);
          const seriesTitle = deriveSeriesTitle(data.pageTitle, url);
          const slug = slugify(seriesTitle);
          const match = bySlug.get(slug);
          rows.push({
            ok: true,
            url,
            seriesTitle,
            seriesSlug: slug,
            seriesExists: Boolean(match),
            matchedTitle: match?.title || "",
            episodeNumber: Number(data.detectedEpisodeNumber) || null,
            pageTitle: data.pageTitle || "",
            servers: Array.isArray(data.selectedServers) ? data.selectedServers : [],
            allMirrors: Array.isArray(data.allMirrors) ? data.allMirrors : [],
            via: data.via || "",
          });
        } catch (e) {
          rows.push({
            ok: false,
            url,
            error: publicError(e, "Could not read that AnimeXin link"),
          });
        }
      }

      return NextResponse.json({ ok: true, rows });
    }

    /* ---------------- IMPORT (writes + announcements) ---------------- */
    if (mode === "import") {
      const items = (Array.isArray(body.items) ? body.items : []).slice(0, 40);
      if (!items.length) {
        return NextResponse.json({ error: "Nothing to import." }, { status: 400 });
      }

      const announceAll = body.announce !== false;
      const tgConfig = await getTelegramConfig();
      const results = [];

      for (const item of items) {
        const seriesTitle = String(item.seriesTitle || "").trim();
        const episodeNumber = Number(item.episodeNumber || 0);
        const slug = slugify(item.seriesSlug || seriesTitle);

        if (!slug || !episodeNumber) {
          results.push({
            ok: false,
            url: item.url || "",
            title: seriesTitle,
            error: "Series title and episode number are required.",
          });
          continue;
        }

        try {
          const servers = await cleanServers(item.servers);
          let series = await Series.findOne({ slug });

          if (!series) {
            series = await Series.create({
              slug,
              title: seriesTitle,
              altTitle: String(item.altTitle || "").trim(),
              contentType: "series",
              type: "3D Donghua",
              status: "Ongoing",
              cover: String(item.cover || "").trim(),
              banner: String(item.banner || item.cover || "").trim(),
              subtitle: String(item.subtitle || "English"),
              quality: String(item.quality || "4K"),
              genres: Array.isArray(item.genres) ? item.genres : [],
              synopsis: "",
              episodes: [],
            });
          }

          const season = Number(item.season || series.totalSeasons || 1);
          const existingIdx = series.episodes.findIndex(
            (e) => Number(e.number) === episodeNumber
          );
          const prev = existingIdx >= 0 ? series.episodes[existingIdx] : null;

          // Merge scraped servers with any already stored ones (dedupe by URL).
          const mergedServers = [];
          const seen = new Set();
          for (const s of [...(prev?.servers || []), ...servers]) {
            const key = String(s.embedUrl || "").toLowerCase();
            if (!key || seen.has(key)) continue;
            seen.add(key);
            mergedServers.push(s);
          }

          const episodeData = {
            number: episodeNumber,
            season,
            title: String(item.title || "").trim() || `Episode ${episodeNumber}`,
            releasedAt: String(item.releasedAt || "").trim(),
            subtitle: String(item.subtitle || series.subtitle || "English"),
            quality: String(item.quality || series.quality || "4K"),
            synopsis: String(item.synopsis || prev?.synopsis || ""),
            views: Number(prev?.views || 0),
            servers: mergedServers,
            downloadServers: Array.isArray(item.downloadServers)
              ? item.downloadServers.filter((d) => String(d?.url || "").trim())
              : prev?.downloadServers || [],
            telegramAnnounced: prev?.telegramAnnounced || false,
            telegramMessageId: prev?.telegramMessageId || "",
            addedAt: prev?.addedAt ? new Date(prev.addedAt) : new Date(),
          };

          if (existingIdx >= 0) series.episodes[existingIdx] = episodeData;
          else series.episodes.push(episodeData);

          series.episodes.sort((a, b) => Number(a.number) - Number(b.number));
          series.markModified("episodes");
          await series.save();

          let telegram = null;
          if (announceAll && tgConfig.isConfigured) {
            try {
              telegram = await sendTelegramAnnouncement({
                title: series.title,
                season,
                episodeNumber,
                totalEpisodes: null,
                subtitle: episodeData.subtitle,
                quality: episodeData.quality,
                posterUrl: series.cover,
                contentType: "series",
                seriesSlug: series.slug,
                hasDownload: hasRealDownloadLinks(episodeData.downloadServers),
              });
              if (telegram?.success && telegram.messageId) {
                await Series.updateOne(
                  { slug: series.slug, "episodes.number": episodeNumber },
                  {
                    $set: {
                      "episodes.$.telegramAnnounced": true,
                      "episodes.$.telegramMessageId": telegram.messageId,
                    },
                  }
                );
              }
            } catch (tgErr) {
              telegram = { success: false, error: tgErr.message };
            }
            // Telegram allows ~20 messages/min to a channel — stay well under it.
            await new Promise((r) => setTimeout(r, 1200));
          }

          results.push({
            ok: true,
            url: item.url || "",
            title: series.title,
            seriesSlug: series.slug,
            episodeNumber,
            createdSeries: !prev && !existingIdx,
            servers: mergedServers.length,
            telegram,
          });
        } catch (e) {
          results.push({
            ok: false,
            url: item.url || "",
            title: seriesTitle,
            error: publicError(e, "Could not import this episode"),
          });
        }
      }

      invalidateCatalogCache();
      const created = results.filter((r) => r.ok).length;
      return NextResponse.json({
        ok: true,
        created,
        failed: results.length - created,
        results,
      });
    }

    return NextResponse.json({ error: "Unknown mode" }, { status: 400 });
  } catch (e) {
    console.error("Batch AnimeXin error:", e?.message || e);
    return NextResponse.json({ error: publicError(e, "Batch import failed") }, { status: 500 });
  }
}
