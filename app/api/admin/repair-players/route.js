import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { invalidateCatalogCache } from "@/data/catalog";
import { publicError } from "@/lib/public-data";
import { fetchSourcePage } from "@/lib/source-reader";
import { parseAnimexinHtml, parseAnimexinSeriesHtml } from "@/lib/animexin-scraper";
import {
  applyRepairsToServers,
  findBrokenPlayers,
  isCompletePlayerUrl,
  pickRepairUrl,
  providerOf,
} from "@/lib/player-repair";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * PLAYER REPAIR — for the episodes that were saved with half a URL.
 *
 * A stored row like `https://geo.dailymotion.com/player/` has no video id, so it
 * can never play and nothing on the row can bring the id back. The id has to be
 * read again from the page the episode was imported from — and that page is found
 * from the series title, because a page URL is not stored with the episode.
 *
 * POST modes
 *   { mode: "scan" }                                  -> what is broken, where
 *   { mode: "repair", items: [{ slug, fixes: [...] }] } -> apply chosen fixes
 *
 * Nothing is ever guessed: `pickRepairUrl` refuses an ambiguous page, and a row
 * that cannot be repaired safely is reported with the reason instead.
 */

/** Episode page names to try for a series on each supported source layout. */
function guessEpisodeUrls(series, episode) {
  const title = String(series?.title || "").trim();
  if (!title) return [];
  const slug = String(series?.slug || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) return [];

  const number = Number(episode?.episodeNumber) || 0;
  // Blocks ("Episode 1-10") keep their label; single episodes use their number.
  const label = String(episode?.label || "").trim() || `Episode ${number}`;
  const rangeMatch = label.match(/(\d+)\s*[-–]\s*(\d+)/);
  const range = rangeMatch ? `${Number(rangeMatch[1])}-${Number(rangeMatch[2])}` : "";

  const urls = [];
  const animexin = (host) => {
    if (!range) urls.push(`https://${host}/${slug}-episode-${number}/`);
    urls.push(`https://${host}/${slug}-episode-${range || number}-english-subtitles/`);
    if (range) urls.push(`https://${host}/${slug}-episode-${range}/`);
    urls.push(`https://${host}/${slug}-episode-${number}-subtitle-indonesia/`);
  };
  animexin("animexin.dev");
  animexin("animexin.vip");

  if (range) {
    urls.push(`https://anime4i.com/${slug}-episode-${range}-english-subtitles`);
    urls.push(`https://anime4i.com/${slug}-episode-${range}`);
  }
  urls.push(`https://anime4i.com/${slug}-episode-${number}-english-subtitles`);
  urls.push(`https://anime4i.com/${slug}-episode-${number}`);
  return urls;
}

/**
 * Reads the players of ONE page. Uses the same readers as the import routes, so a
 * page that imports correctly today also repairs correctly.
 */
async function readPlayers(url) {
  const fetched = await fetchSourcePage(url);
  const html = String(fetched?.text || "");
  if (!html || html.length < 200) return { ok: false, reason: "the page could not be opened", mirrors: [] };

  const parsed = parseAnimexinHtml(html, url);
  const mirrors = (parsed.allMirrors || []).filter((m) => isCompletePlayerUrl(m.embedUrl));
  if (mirrors.length) return { ok: true, mirrors, via: fetched.via || "" };

  return { ok: false, reason: "that page lists no player with a video id", mirrors: [] };
}

/**
 * The page an episode came from. The series' own page usually lists every
 * episode's real URL, which is far more reliable than guessing a slug — so it is
 * tried first, and only the guessed links are used when it lists nothing.
 */
async function findEpisodePageUrl(series, episode) {
  const origin = guessEpisodeUrls(series, episode);
  const tried = [];

  const seriesUrls = [];
  if (/animexin\./i.test(origin[0] || "")) {
    seriesUrls.push(`https://animexin.dev/series/${series.slug}/`, `https://animexin.dev/${series.slug}/`);
  }
  seriesUrls.push(`https://anime4i.com/anime/${series.slug}`);

  for (const seriesUrl of seriesUrls) {
    // eslint-disable-next-line no-await-in-loop
    const page = await fetchSourcePage(seriesUrl);
    const html = String(page?.text || "");
    if (!html || html.length < 200) {
      tried.push(`${seriesUrl} (no page)`);
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const list = parseAnimexinSeriesHtml(html, seriesUrl).episodes || [];
    const hit = list.find((ep) => Number(ep.number) === Number(episode.episodeNumber));
    if (hit?.url) return { url: hit.url, fromSeriesPage: true, tried };
    tried.push(`${seriesUrl} (no episode ${episode.episodeNumber})`);
  }

  return { url: origin[0] || "", candidates: origin, tried };
}

/** Tries every candidate page until one yields a player that can replace the row. */
async function repairOne(broken, series, episode) {
  const located = await findEpisodePageUrl(series, episode);
  const candidates = [located.url, ...(located.candidates || [])].filter(Boolean);
  const tried = [...located.tried];

  for (const url of candidates) {
    // eslint-disable-next-line no-await-in-loop
    const read = await readPlayers(url);
    if (!read.ok) {
      tried.push(`${url} (${read.reason})`);
      continue;
    }
    const choice = pickRepairUrl(broken, read.mirrors);
    if (choice.url) {
      return { ok: true, url: choice.url, via: url, reason: choice.reason, tried };
    }
    tried.push(`${url} (${choice.reason})`);
  }

  return { ok: false, url: "", reason: "no page could supply a video id", tried };
}

export async function POST(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    const body = await request.json().catch(() => ({}));
    const mode = String(body.mode || "scan").toLowerCase();

    /* ---------------- SCAN: where are the broken players? ---------------- */
    if (mode === "scan") {
      const docs = await Series.find({}, { slug: 1, title: 1, episodes: 1 }).lean();
      const broken = findBrokenPlayers(docs);
      return NextResponse.json({ ok: true, broken, count: broken.length });
    }

    /* ---------------- REPAIR: re-read the page and swap in the real id ---------------- */
    //
    // The replacement is worked out HERE, from the page itself — the browser
    // never sends a URL to write, so a mistyped or stale link cannot be stored.
    // `dryRun: true` returns the same plan without saving anything.
    if (mode === "repair" || mode === "propose") {
      const dryRun = mode === "propose" || body.dryRun === true;
      const requested = Array.isArray(body.items) ? body.items : [];
      if (!requested.length) {
        return NextResponse.json({ error: "Nothing selected to repair." }, { status: 400 });
      }

      const results = [];
      const touchedSlugs = new Set();

      for (const item of requested.slice(0, 40)) {
        const slug = String(item?.slug || "").trim();
        const episodeNumber = Number(item?.episodeNumber);
        if (!slug || !Number.isFinite(episodeNumber)) continue;

        // eslint-disable-next-line no-await-in-loop
        const series = await Series.findOne({ slug });
        if (!series) {
          results.push({ slug, episodeNumber, ok: false, error: "Series not found." });
          continue;
        }
        const episode = (series.episodes || []).find((e) => Number(e.number) === episodeNumber);
        if (!episode) {
          results.push({ slug, episodeNumber, ok: false, error: "Episode not found." });
          continue;
        }

        const servers = Array.isArray(episode.servers) ? episode.servers : [];
        const brokenRows = servers
          .map((server, serverIndex) => ({ server, serverIndex }))
          .filter(({ server }) => {
            const url = String(server?.embedUrl || "").trim();
            return url && !isCompletePlayerUrl(url);
          });
        if (!brokenRows.length) {
          results.push({ slug, title: series.title, episodeNumber, ok: true, alreadyOk: true, applied: 0 });
          continue;
        }

        const replacements = {};
        const planned = [];
        const skipped = [];
        for (const { server, serverIndex } of brokenRows) {
          const broken = {
            embedUrl: String(server?.embedUrl || ""),
            serverName: String(server?.name || ""),
            provider: providerOf(String(server?.embedUrl || ""), String(server?.name || "")),
          };
          // eslint-disable-next-line no-await-in-loop
          const fix = await repairOne(broken, series, {
            episodeNumber,
            label: String(episode.title || ""),
          });
          if (fix.ok) {
            replacements[serverIndex] = fix.url;
            planned.push({
              serverIndex,
              name: broken.serverName,
              from: broken.embedUrl,
              to: fix.url,
              via: fix.via,
              reason: fix.reason,
            });
          } else {
            skipped.push({
              serverIndex,
              name: broken.serverName,
              from: broken.embedUrl,
              reason: fix.reason,
              tried: (fix.tried || []).slice(0, 6),
            });
          }
        }

        if (!planned.length) {
          results.push({
            slug,
            title: series.title,
            episodeNumber,
            ok: false,
            applied: 0,
            repaired: [],
            skipped,
            error: skipped[0]?.reason || "Nothing could be repaired.",
          });
          continue;
        }

        if (!dryRun) {
          const applied = applyRepairsToServers(servers, replacements);
          episode.servers = applied.servers;
          series.markModified("episodes");
          // eslint-disable-next-line no-await-in-loop
          await series.save();
          touchedSlugs.add(slug);
        }

        results.push({
          slug,
          title: series.title,
          episodeNumber,
          ok: true,
          applied: dryRun ? 0 : planned.length,
          planned,
          repaired: planned,
          skipped,
          dryRun,
        });
      }

      if (touchedSlugs.size) invalidateCatalogCache();
      const plannedCount = results.reduce((sum, r) => sum + (r.planned?.length || 0), 0);
      const repairedCount = results.reduce((sum, r) => sum + (r.applied || 0), 0);
      return NextResponse.json({
        ok: true,
        dryRun,
        planned: plannedCount,
        repaired: repairedCount,
        needsManual: results.reduce((sum, r) => sum + (r.skipped?.length || 0), 0),
        results,
        message: dryRun
          ? plannedCount
            ? `Found a replacement for ${plannedCount} player(s). Nothing saved yet.`
            : "No replacement could be found automatically."
          : repairedCount
          ? `Repaired ${repairedCount} player(s) in ${results.filter((r) => r.applied > 0).length} episode(s).`
          : "Nothing was repaired.",
      });
    }

    return NextResponse.json({ error: "Unknown mode" }, { status: 400 });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: publicError(e, "The player repair could not run") },
      { status: 500 }
    );
  }
}
