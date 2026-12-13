import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import {
  scrapeAnimexinPage,
  scrapeAnimexinSeriesPage,
  resolveEpisodeUrlsByNumber,
} from "@/lib/animexin-scraper";
import { resolvePlayerUrl } from "@/lib/player-resolver";
import { invalidateCatalogCache } from "@/data/catalog";
import {
  sendTelegramAnnouncement,
  getTelegramConfig,
  hasRealDownloadLinks,
} from "@/lib/telegram";
import { publicError } from "@/lib/public-data";
import { canonicalServerName } from "@/lib/server-names";
import { fetchBestMetadata, searchMetadata } from "@/lib/metadata-importer";
import { readAnySourcePage } from "@/lib/generic-page-reader";
import { keepPlayableServers } from "@/lib/embed-url";

/** [1,2,3,60] -> "1-3, 60" (compact label used by the range announcement). */
function formatEpisodeRange(numbers = []) {
  const nums = [...new Set((numbers || []).map((n) => Number(n)).filter((n) => n > 0))].sort(
    (a, b) => a - b
  );
  if (!nums.length) return "";
  const parts = [];
  let start = nums[0];
  let prev = nums[0];
  for (let i = 1; i <= nums.length; i += 1) {
    const current = nums[i];
    if (current === prev + 1) {
      prev = current;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = current;
    prev = current;
  }
  return parts.join(", ");
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** "1, 20, 500-505" -> Set{1, 20, 500, 501, 502, 503, 504, 505} */
function parseEpisodeSelector(raw) {
  const out = new Set();
  String(raw || "")
    .split(/[,\s;]+/)
    .filter(Boolean)
    .forEach((token) => {
      const range = token.match(/^(\d{1,4})\s*[-–~]\s*(\d{1,4})$/);
      if (range) {
        const a = Number(range[1]);
        const b = Number(range[2]);
        const start = Math.min(a, b);
        const end = Math.max(a, b);
        if (end - start > 300) return; // sanity guard
        for (let i = start; i <= end; i++) out.add(i);
        return;
      }
      const n = Number(token);
      if (Number.isFinite(n) && n > 0) out.add(n);
    });
  return out;
}

/**
 * "https://animexin.dev/ancient-god-sovereign-episode-40-end-indonesia-english-sub/"
 *   -> "https://animexin.dev/ancient-god-sovereign/"
 *
 * The series page is the only place that lists every episode, so a pasted episode
 * link is reduced to it. A link that is already a details page is returned as is.
 */
function animexinSeriesUrlFromEpisode(rawUrl = "") {
  let u;
  try {
    u = new URL(String(rawUrl || "").trim());
  } catch {
    return "";
  }
  // Only AnimeXin has a slug->series convention we can rely on. Any other site
  // is handed back untouched and read as a page (its own episode links).
  if (!/animexin/i.test(u.hostname)) return "";
  let path = u.pathname;
  // Strip the episode part, keeping the show's own (possibly unusual) slug.
  const m = path.match(/^(.*?)-episode-\d{1,4}(?:-end)?(?:-[^/]*)?\/?$/i) || path.match(/^(.*?)-ep\d{1,4}\/?$/i);
  if (m) path = `${m[1]}/`;
  else if (!path.endsWith("/")) path = `${path}/`;
  return `https://${u.hostname}${path.replace(/\/{2,}/g, "/")}`;
}

/**
 * A details page from ANY site -> its episode list.
 *
 * The site's own links are the truth: every anchor that carries an episode
 * marker ("-episode-12", "/ep-7", "?ep=12") and sits on the same host is kept
 * with its REAL URL, so renamed episodes and unusual slugs both survive. Nothing
 * is built by guessing. Returns null when the page cannot be read at all.
 */
async function readGenericSeriesPage(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) return null;
  const { fetchSourcePage } = await import("@/lib/source-reader");
  const generic = await import("@/lib/generic-page-reader");

  const page = await fetchSourcePage(url);
  const html = String(page?.text || "");
  if (!html || html.length < 200) return null;

  let origin = "";
  try {
    origin = new URL(url).origin;
  } catch {
    return null;
  }

  // Pass 1 accepts only an EXPLICIT episode marker in the link, so a date-based
  // URL ("/2026/01/show/") can never be read as "episode 2026". Pass 2, used only
  // when pass 1 found nothing, allows a bare trailing number.
  const collect = (strict) => {
    const episodes = [];
    const seen = new Set();
    const linkRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,300}?)<\/a>/gi;
    let m;
    while ((m = linkRe.exec(html)) !== null) {
      let abs = "";
      try {
        abs = new URL(m[1], `${origin}/`).toString();
      } catch {
        continue;
      }
      if (new URL(abs).origin !== origin) continue;
      const number = generic.readEpisodeNumber("", abs, { strict });
      if (!number || number <= 0 || number > 5000) continue;
      if (seen.has(number)) continue;
      seen.add(number);
      episodes.push({ number, url: abs, title: `Episode ${number}` });
    }
    return episodes;
  };

  let episodes = collect(true);
  if (!episodes.length) episodes = collect(false);

  if (!episodes.length) return null;
  episodes.sort((a, b) => a.number - b.number);
  return {
    pageTitle: generic.readSeriesTitle(html, url),
    episodes,
    url,
    via: page?.via || "",
  };
}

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

/**
 * Download mirrors for batch rows: only real URLs survive, duplicates removed.
 * An empty list stays empty — the batch NEVER invents download links.
 */
function cleanDownloads(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const url = String(raw.url || "").trim();
    if (!/^https?:\/\/|^tg:\/\//i.test(url)) continue;
    const key = url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name: String(raw.name || "").trim() || "Download",
      url,
      quality: String(raw.quality || "1080p").trim(),
      type: raw.type || "telegram",
      format: raw.format || "MKV",
      size: String(raw.size || "").trim(),
    });
    if (out.length >= 10) break;
  }
  return out;
}

async function cleanServers(list) {
  if (!Array.isArray(list)) return [];
  const cleaned = list
    .map((s) => (s && typeof s === "object" ? { ...s } : null))
    .filter((s) => s && String(s.embedUrl || "").trim())
    .map((s, i) => ({
      ...s,
      name: canonicalServerName(String(s.name || "").trim() || `Server ${i + 1}`, s.embedUrl),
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
      // Each entry is either a plain URL or { url, altUrls, number } so a built
      // URL can fall back to its alternative spellings before being reported.
      const inputs = (Array.isArray(body.urls) ? body.urls : [])
        .map((u) => (typeof u === "string" ? { url: u.trim() } : u && typeof u === "object" ? u : null))
        .filter((u) => u && String(u.url || "").trim())
        .slice(0, 100);

      if (!inputs.length) {
        return NextResponse.json({ error: "Paste at least one AnimeXin URL." }, { status: 400 });
      }

      const existing = await Series.find(
        {},
        { slug: 1, title: 1, altTitle: 1, episodes: 1 }
      ).lean();
      const bySlug = new Map(existing.map((s) => [s.slug, s]));

      const rows = [];
      // Time budget: never let one request run past the platform limit. Whatever
      // is left is reported so the admin can simply run the next batch.
      const deadline = Date.now() + 200 * 1000;
      // Sequential + small concurrency keeps the free-tier container alive.
      for (const input of inputs) {
        if (Date.now() > deadline) {
          rows.push({
            ok: false,
            url: String(input.url || ""),
            episodeNumber: Number(input.number) || null,
            error:
            "Skipped — this run reached its time budget. Publish the remaining episodes in the next chunk.",
          });
          continue;
        }
        const url = String(input.url || "").trim();
        const candidates = [url, ...(Array.isArray(input.altUrls) ? input.altUrls : [])]
          .map((c) => String(c || "").trim())
          .filter(Boolean);
        try {
          let data = null;
          let usedUrl = url;
          let lastError = null;
          // 1. The AnimeXin reader first — it understands that site best.
          if (/animexin\./i.test(url)) {
            for (const candidate of candidates) {
              try {
                // eslint-disable-next-line no-await-in-loop
                const attempt = await scrapeAnimexinPage(candidate);
                if (Array.isArray(attempt.selectedServers) && attempt.selectedServers.length > 0) {
                  data = attempt;
                  usedUrl = candidate;
                  break;
                }
                lastError = new Error("No player found on that page.");
              } catch (err) {
                lastError = err;
              }
            }
          }

          // 2. Any other site (or an AnimeXin page that yielded nothing): read the
          //    page generically. A pasted link may come from ANY source, so the
          //    batch must not depend on one site's markup.
          if (!data) {
            for (const candidate of candidates) {
              try {
                // eslint-disable-next-line no-await-in-loop
                const generic = await readAnySourcePage(candidate);
                if (generic.ok && generic.servers.length) {
                  data = {
                    pageTitle: generic.title ? `${generic.title} Episode ${generic.episodeNumber || ""}`.trim() : "",
                    seriesTitle: generic.title || "",
                    detectedEpisodeNumber: generic.episodeNumber || null,
                    selectedServers: generic.servers,
                    allMirrors: generic.servers,
                    via: `generic (${generic.via || "page"})`,
                  };
                  usedUrl = candidate;
                  break;
                }
                lastError = new Error(generic.error || "No player found on that page.");
              } catch (err) {
                lastError = err;
              }
            }
          }
          if (!data) throw lastError || new Error("Could not read that episode page.");
          const seriesTitle =
            deriveSeriesTitle(data.pageTitle, usedUrl) ||
            String(data.seriesTitle || "").trim() ||
            deriveSeriesTitle("", usedUrl);
          const slug = slugify(seriesTitle);
          const match = bySlug.get(slug);
          const detectedEp =
            Number(data.detectedEpisodeNumber) || Number(input.number) || null;
          const existingEp =
            match && detectedEp
              ? (match.episodes || []).find((e) => Number(e.number) === Number(detectedEp))
              : null;
          rows.push({
            ok: true,
            url: usedUrl,
            requestedUrl: url,
            seriesTitle,
            seriesSlug: slug,
            seriesExists: Boolean(match),
            matchedTitle: match?.title || "",
            episodeNumber: detectedEp,
            // Duplicate detection — the admin decides what happens to it.
            episodeExists: Boolean(existingEp),
            existingEpisode: existingEp
              ? {
                  title: existingEp.title || "",
                  servers: Array.isArray(existingEp.servers) ? existingEp.servers.length : 0,
                  downloads: Array.isArray(existingEp.downloadServers)
                    ? existingEp.downloadServers.length
                    : 0,
                  telegramMessageId: existingEp.telegramMessageId || "",
                }
              : null,
            pageTitle: data.pageTitle || "",
            servers: Array.isArray(data.selectedServers) ? data.selectedServers : [],
            allMirrors: Array.isArray(data.allMirrors) ? data.allMirrors : [],
            via: data.via || "",
          });
        } catch (e) {
          rows.push({
            ok: false,
            url,
            episodeNumber: Number(input.number) || null,
            error: publicError(e, "Could not read that AnimeXin link"),
          });
        }
      }

      return NextResponse.json({ ok: true, rows });
    }

    /* ---------------- SERIES SCAN (one details page -> episode links) ---------------- */
    if (mode === "series-scan") {
      let url = String(body.url || "").trim();
      if (!url) {
        return NextResponse.json({ error: "Paste the AnimeXin series (details) page URL." }, { status: 400 });
      }

      const fromNum = Math.max(1, Number(body.from) || 1);
      const toNum = Number(body.to) || 0;
      // A run is capped for the container's sake, but "no limit given" now means
      // "everything the page has" (up to 100) instead of a silent 12 — a show
      // with 40 episodes used to come back with a third of them.
      const limit = Math.min(Math.max(Number(body.limit) || 100, 1), 100);
      // Optional explicit list: "1, 20, 500-505" -> only those episodes.
      const onlySet = parseEpisodeSelector(body.only);

      // Read the series page. AnimeXin has a dedicated reader (it lazy-loads older
      // episodes, so several pages are read); any OTHER site is read generically,
      // because a mass batch may start from any source.
      let page;
      if (/animexin\./i.test(url)) {
        page = await scrapeAnimexinSeriesPage(url, { extraPages: 3 });
      } else {
        const generic = await readGenericSeriesPage(url);
        if (!generic) {
          return NextResponse.json(
            {
              error:
                "That page could not be opened or lists no episodes. Paste an episode link instead (the batch can read any site), or check the URL.",
            },
            { status: 422 }
          );
        }
        page = generic;
        url = generic.url || url;
      }
      const parsedByNumber = new Map((page.episodes || []).map((ep) => [Number(ep.number), ep]));
      const latestKnown = page.episodes?.length
        ? Math.max(...page.episodes.map((ep) => Number(ep.number)))
        : null;

      // Which episode numbers does the admin want?
      let wanted = [];
      if (onlySet.size > 0) {
        wanted = [...onlySet].sort((a, b) => a - b).slice(0, limit);
      } else {
        const upper = toNum > 0 ? toNum : latestKnown;
        if (!upper) {
          return NextResponse.json(
            {
              error:
                "Could not find any episode on that page. Put the episodes you want in “Only these episodes” (e.g. 1, 20) or set a “To episode” number.",
            },
            { status: 422 }
          );
        }
        // Prefer the numbers the page ACTUALLY links to. Walking 1..latest used
        // to invent a URL for every gap (and missed every renamed episode), so a
        // 40-episode show came back as 7. The page's own list is the truth; the
        // sequential walk is only used when the page hides its list entirely.
        const onPage = [...parsedByNumber.keys()]
          .map(Number)
          .filter((n) => Number.isFinite(n) && n >= fromNum && n <= upper)
          .sort((a, b) => a - b);
        if (onPage.length) {
          wanted = onPage.slice(0, limit);
        } else {
          for (let n = fromNum; n <= upper && wanted.length < limit; n += 1) wanted.push(n);
        }
      }

      // Use the page's own links where available…
      const episodes = [];
      const missingNumbers = [];
      for (const n of wanted) {
        const hit = parsedByNumber.get(Number(n));
        if (hit) episodes.push({ ...hit, constructed: false });
        else missingNumbers.push(Number(n));
      }

      // …and build the URLs directly for the rest (works with lazy-loaded lists).
      let unresolved = [];
      if (missingNumbers.length > 0) {
        const resolved = resolveEpisodeUrlsByNumber(url, missingNumbers);
        episodes.push(...resolved.found);
        unresolved = resolved.missing;
      }

      episodes.sort((a, b) => a.number - b.number);

      if (episodes.length === 0) {
        return NextResponse.json(
          {
            error:
              "No episode could be found for that selection. Check the series URL, or write the episode numbers in “Only these episodes”.",
            missing: unresolved,
            totalOnPage: page.episodes?.length || 0,
            debug: {
              pageOpened: page.via !== "none",
              pageVia: page.via,
              pageTitle: page.pageTitle || "",
              wanted,
            },
          },
          { status: 422 }
        );
      }

      const seriesTitle = deriveSeriesTitle(page.pageTitle, page.url || url);
      const slug = slugify(seriesTitle);

      const existingDocs = await Series.find(
        {},
        { slug: 1, title: 1, altTitle: 1, episodes: 1 }
      ).lean();
      const bySlug = new Map(existingDocs.map((doc) => [doc.slug, doc]));
      const norm = (v) =>
        String(v || "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .trim();
      const match =
        bySlug.get(slug) ||
        existingDocs.find(
          (doc) => norm(doc.title) === norm(seriesTitle) || norm(doc.altTitle) === norm(seriesTitle)
        ) ||
        null;
      const existingNumbers = new Set((match?.episodes || []).map((e) => Number(e.number)));

      return NextResponse.json({
        ok: true,
        url: page.url || url,
        seriesTitle,
        seriesSlug: match?.slug || slug,
        seriesExists: Boolean(match),
        via: page.via || "",
        totalOnPage: page.episodes?.length || 0,
        latestEpisode: latestKnown,
        inRange: wanted.length,
        truncated: false,
        limit,
        only: [...onlySet],
        missing: unresolved,
        episodes: episodes.map((ep) => ({
          number: ep.number,
          url: ep.url,
          altUrls: Array.isArray(ep.altUrls) ? ep.altUrls : [],
          label: ep.title || `Episode ${ep.number}`,
          fromPage: !ep.constructed,
          episodeExists: existingNumbers.has(Number(ep.number)),
        })),
      });
    }

    /**
     * EXPAND — the fix for "I gave 5 links and it only found 7 episodes".
     *
     * A pasted episode link says which SHOW it belongs to; the show's details page
     * is what lists every episode. So each pasted link is reduced to its series
     * page, the real episode list is read there (with the real URLs, including
     * renamed ones), and the chosen range is returned as ready-to-scan rows.
     *
     * The same 5-link cap still applies to pasted links; the episodes found for
     * them are capped by `limit`.
     */
    if (mode === "expand") {
      const inputs = (Array.isArray(body.urls) ? body.urls : [])
        .map((u) => String(u || "").trim())
        .filter(Boolean)
        .slice(0, 20);
      if (!inputs.length) {
        return NextResponse.json({ error: "Paste at least one AnimeXin episode link." }, { status: 400 });
      }
      const limit = Math.min(Math.max(Number(body.limit) || 100, 1), 100);

      const rows = [];
      const failed = [];
      for (const input of inputs) {
        // One series per pasted link, deduplicated, so 5 links of the same show
        // do not become 5 identical scans.
        // eslint-disable-next-line no-await-in-loop
        // AnimeXin links are reduced to the show's slug; any other site is asked
        // for its own episode list on the SAME page (the links it really prints).
        const seriesUrl = animexinSeriesUrlFromEpisode(input) || String(input).trim();
        if (!/^https?:\/\//i.test(seriesUrl)) {
          failed.push({ url: input, error: "That is not a link." });
          continue;
        }
        if (rows.some((r) => r.seriesUrl === seriesUrl)) continue;
        try {
          // eslint-disable-next-line no-await-in-loop
          const page = /animexin\./i.test(seriesUrl)
            ? await scrapeAnimexinSeriesPage(seriesUrl, { extraPages: 5 })
            : await readGenericSeriesPage(seriesUrl);
          if (!page?.episodes?.length) {
            failed.push({ url: input, seriesUrl, error: "No episode list on that page." });
            continue;
          }
          const from = Math.max(1, Number(body.from) || 1);
          const to = Number(body.to) || 0;
          const episodes = page.episodes
            .filter((ep) => ep.number >= from && (!to || ep.number <= to))
            .slice(0, limit)
            .map((ep) => ({
              number: ep.number,
              url: ep.url,
              altUrls: Array.isArray(ep.altUrls) ? ep.altUrls : [],
              label: ep.title || `Episode ${ep.number}`,
            }));
          rows.push({
            ok: true,
            seriesUrl,
            seriesTitle: deriveSeriesTitle(page.pageTitle, seriesUrl),
            via: page.via || "",
            totalOnPage: page.episodes.length,
            episodes,
          });
        } catch (e) {
          failed.push({ url: input, seriesUrl, error: publicError(e, "Could not read that series page") });
        }
      }

      return NextResponse.json({
        ok: rows.length > 0,
        rows,
        failed,
        totalEpisodes: rows.reduce((sum, r) => sum + r.episodes.length, 0),
      });
    }

    /* ---------------- IMPORT (writes + announcements) ---------------- */
    /**
     * Finds the post a batch belongs to. Returns a small, fast list the admin can
     * click instead of typing a slug.
     */
    if (mode === "series-find") {
      const query = String(body.query || "").trim();
      await connectDB();
      const filter = query
        ? {
            $or: [
              { title: { $regex: query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } },
              { altTitle: { $regex: query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } },
              { slug: { $regex: query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } },
            ],
          }
        : {};
      const rows = await Series.find(filter, {
        slug: 1,
        title: 1,
        altTitle: 1,
        cover: 1,
        episodes: 1,
        quality: 1,
      })
        .sort({ updatedAt: -1 })
        .limit(Math.min(Number(body.limit) || 25, 50))
        .lean();
      return NextResponse.json({
        ok: true,
        total: rows.length,
        series: rows.map((row) => ({
          slug: row.slug,
          title: row.title || "",
          altTitle: row.altTitle || "",
          cover: row.cover || "",
          quality: row.quality || "",
          episodeCount: Array.isArray(row.episodes) ? row.episodes.length : 0,
        })),
      });
    }

    /** Free metadata lookup (AniList / MyAnimeList / Kitsu / Shikimori / Bangumi). */
    if (mode === "metadata-search") {
      const query = String(body.query || "").trim();
      if (!query) return NextResponse.json({ ok: true, results: [] });
      let list = [];
      try {
        list = await searchMetadata(String(body.provider || "all"), query);
      } catch {
        list = [];
      }
      const seen = new Set();
      const results = (Array.isArray(list) ? list : [])
        .filter((row) => row && row.title)
        .filter((row) => {
          const key = String(row.title).toLowerCase();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, 12)
        .map((row) => ({
          source: row.source || "",
          title: row.title || "",
          altTitle: row.altTitle || "",
          synopsis: row.synopsis || "",
          cover: row.cover || "",
          banner: row.banner || row.cover || "",
          genres: Array.isArray(row.genres) ? row.genres : [],
          releaseYear: Number(row.releaseYear) || null,
          rating: row.rating || "",
          studio: row.studio || "",
          type: row.type || "",
          status: row.status || "",
          contentType: row.contentType === "movie" ? "movie" : "series",
        }));
      return NextResponse.json({ ok: true, results });
    }

    /**
     * ONE Telegram post for a whole batch: "Episodes: 1-60" linking to the series
     * page (not 60 separate episode posts).
     */
    if (mode === "announce-range") {
      const slug = String(body.slug || "").trim();
      const numbers = Array.isArray(body.numbers) ? body.numbers : [];
      if (!slug || !numbers.length) {
        return NextResponse.json({ error: "slug and numbers are required." }, { status: 400 });
      }
      await connectDB();
      const series = await Series.findOne({ slug }).lean();
      if (!series) return NextResponse.json({ error: "Series not found." }, { status: 404 });

      const range = formatEpisodeRange(numbers);
      if (!range) return NextResponse.json({ error: "No episode numbers supplied." }, { status: 400 });

      const isMovieContent = series.contentType === "movie" || series.type === "Movie";
      // Honest download line: a range post only claims a Download Link when every
      // episode it advertises really has one (template links included). Series-level
      // downloads only count for a movie; they are never inherited by episodes.
      const announced = Array.isArray(series.episodes)
        ? series.episodes.filter((ep) => numbers.map(Number).includes(Number(ep?.number)))
        : [];
      const hasDownload = isMovieContent
        ? hasRealDownloadLinks(
            series.downloadServers,
            ...(Array.isArray(series.episodes) ? series.episodes.map((ep) => ep?.downloadServers) : [])
          )
        : announced.length > 0 && announced.every((ep) => hasRealDownloadLinks(ep?.downloadServers));
      const telegram = await sendTelegramAnnouncement({
        title: series.title,
        season: series.totalSeasons || 1,
        totalEpisodes: numbers.length,
        subtitle: series.subtitle || "English",
        quality: series.quality || "1080p",
        posterUrl: series.cover,
        contentType: series.contentType === "movie" ? "movie" : "series",
        seriesSlug: series.slug,
        hasDownload,
        episodeRange: range,
        linkLabel: "Watch the full series",
      });
      return NextResponse.json({ ok: true, range, telegram });
    }

    if (mode === "import") {
      const items = (Array.isArray(body.items) ? body.items : []).slice(0, 100);
      if (!items.length) {
        return NextResponse.json({ error: "Nothing to import." }, { status: 400 });
      }

      const announceAll = body.announce !== false;
      // Opt-in: mass-batch / backfill runs keep their episodes out of Latest
      // Releases. A normal single-episode publish stays visible by default.
      const hideFromLatest = body.hideFromLatest === true;
      const autoMetadata = body.autoMetadata !== false;
      const tgConfig = await getTelegramConfig();
      const results = [];
      // One metadata lookup per DISTINCT series per batch (not per episode).
      const metaByTitle = new Map();
      // Cached catalog so renamed rows can be re-attached without extra queries.
      const knownBySlug = new Map();
      (await Series.find({}, { cover: 1, banner: 1, slug: 1, title: 1, altTitle: 1 }).lean()).forEach(
        (row) => knownBySlug.set(row.slug, row)
      );
      const normTitle = (value) =>
        String(value || "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      const findByTitle = (value) => {
        const norm = normTitle(value);
        if (!norm) return null;
        for (const row of knownBySlug.values()) {
          if (normTitle(row.title) === norm || normTitle(row.altTitle) === norm) return row;
        }
        return null;
      };

      for (const item of items) {
        // The target series is ALWAYS derived from the (possibly edited) series
        // title — never from whatever series happened to be selected in the
        // Episode Manager — so renaming or clearing a row can never silently
        // attach an episode to a different donghua.
        const typedTitle = String(item.seriesTitle || "").trim();
        const targetSlug = String(item.targetSlug || "").trim();
        const seriesTitle = typedTitle || deriveSeriesTitle("", item.url);
        const episodeNumber = Number(item.episodeNumber || 0);
        let slug = slugify(seriesTitle);

        if (targetSlug && knownBySlug.has(targetSlug)) {
          // Admin explicitly picked an existing show for this row.
          slug = targetSlug;
        } else if (!knownBySlug.has(slug)) {
          const byTitle = findByTitle(seriesTitle);
          if (byTitle) slug = byTitle.slug;
        }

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

          // ---- Metadata auto-fill (Shikimori -> AniList -> Bangumi) ----
          // Fetched once per distinct series in the batch; only fills what the
          // admin has not provided, so later manual edits are never overwritten.
          let meta = null;
          if (autoMetadata) {
            const metaKey = seriesTitle.toLowerCase();
            if (metaByTitle.has(metaKey)) {
              meta = metaByTitle.get(metaKey);
            } else {
              try {
                meta = await fetchBestMetadata(seriesTitle);
              } catch {
                meta = null;
              }
              metaByTitle.set(metaKey, meta);
            }
          }

          if (!series) {
            const cover = String(item.cover || "").trim() || meta?.cover || "";
            const banner =
              String(item.banner || "").trim() ||
              meta?.banner ||
              cover;
            series = await Series.create({
              slug,
              title: seriesTitle,
              altTitle: String(item.altTitle || "").trim() || meta?.altTitle || "",
              contentType: meta?.contentType === "movie" ? "movie" : "series",
              type:
                meta?.type ||
                (meta?.contentType === "movie" ? "Movie" : "3D Donghua"),
              status: meta?.status || "Ongoing",
              cover,
              banner,
              subtitle: String(item.subtitle || "English"),
              quality: String(item.quality || body.quality || "1080p"),
              genres:
                Array.isArray(item.genres) && item.genres.length
                  ? item.genres
                  : meta?.genres || [],
              synopsis: String(item.synopsis || "").trim() || meta?.synopsis || "",
              releaseYear: Number(item.releaseYear) || Number(meta?.releaseYear) || new Date().getFullYear(),
              rating: String(item.rating || meta?.rating || "9.0"),
              studio: String(item.studio || "").trim() || meta?.studio || "",
              totalSeasons: Number(item.totalSeasons) || 1,
              episodes: [],
            });
            knownBySlug.set(series.slug, {
              slug: series.slug,
              title: series.title,
              altTitle: series.altTitle,
            });
          } else if (meta) {
            // Existing series: only fill genuinely empty fields, never overwrite.
            const patch = {};
            if (!String(series.cover || "").trim() && meta.cover) patch.cover = meta.cover;
            if (!String(series.banner || "").trim() && (meta.banner || meta.cover)) {
              patch.banner = meta.banner || meta.cover;
            }
            if (!String(series.synopsis || "").trim() && meta.synopsis) patch.synopsis = meta.synopsis;
            if (!(series.genres || []).length && meta.genres?.length) patch.genres = meta.genres;
            if (!String(series.altTitle || "").trim() && meta.altTitle) patch.altTitle = meta.altTitle;
            if (!String(series.studio || "").trim() && meta.studio) patch.studio = meta.studio;
            if (Object.keys(patch).length) {
              Object.assign(series, patch);
            }
          }

          const season = Number(item.season || series.totalSeasons || 1);
          const existingIdx = series.episodes.findIndex(
            (e) => Number(e.number) === episodeNumber
          );
          const prev = existingIdx >= 0 ? series.episodes[existingIdx] : null;

          // The admin decides what happens to an episode that already exists:
          //   create    -> never touch an existing episode (skipped if present)
          //   merge     -> keep it, add the scraped players/downloads that are missing
          //   overwrite -> replace players/downloads/title with what is in the row
          //   skip      -> leave the row out entirely
          const action = String(item.action || "auto").toLowerCase();
          // An episode that is already stored is left completely untouched unless
          // the admin explicitly asks for "merge" or "overwrite" — never silently
          // re-written, never re-posted.
          const existingAction = prev
            ? action === "merge" || action === "overwrite"
              ? action
              : "skip"
            : "create";

          if (existingAction === "skip") {
            results.push({
              ok: true,
              skipped: true,
              title: prev?.title || seriesTitle,
              seriesTitle: series.title || seriesTitle,
              seriesSlug: series.slug || slug,
              episodeNumber,
              reason: "Already added — skipped, nothing was changed.",
              telegram: { action: "skipped", success: false, reason: "Row skipped" },
            });
            continue;
          }
          if (existingAction === "create" && prev) {
            results.push({
              ok: true,
              skipped: true,
              title: prev?.title || seriesTitle,
              seriesTitle: series.title || seriesTitle,
              seriesSlug: series.slug || slug,
              episodeNumber,
              reason: "Already exists — kept the existing episode (no duplicate created).",
              telegram: { action: "skipped", success: false, reason: "Already exists" },
            });
            continue;
          }

          // Merge scraped servers with any already stored ones (dedupe by URL).
          const mergedServers = [];
          const seen = new Set();
          for (const s of [...(prev?.servers || []), ...servers]) {
            const key = String(s.embedUrl || "").toLowerCase();
            if (!key || seen.has(key)) continue;
            seen.add(key);
            mergedServers.push(s);
          }

          const overwriting = existingAction === "overwrite";
          const rowDownloads = cleanDownloads(item.downloadServers);

          // Backfill stamp: an OLDER episode number added to a show that is already
          // further ahead is not a new release. Give it the show's latest existing
          // upload time instead of "now" so its age (and the catalogue ordering)
          // stays truthful.
          const existingNumbers = (series.episodes || [])
            .filter((e) => !prev || Number(e.number) !== Number(episodeNumber))
            .map((e) => Number(e.number) || 0);
          const isBackfill = existingNumbers.some((n) => n > episodeNumber);
          const existingTimes = (series.episodes || [])
            .map((e) => (e?.addedAt ? new Date(e.addedAt).getTime() : NaN))
            .filter((t) => Number.isFinite(t));
          const seriesLatestAddedAt = existingTimes.length
            ? new Date(Math.max(...existingTimes))
            : null;

          const episodeData = {
            number: episodeNumber,
            season,
            title:
              String(item.title || "").trim() ||
              (overwriting ? "" : prev?.title) ||
              `Episode ${episodeNumber}`,
            releasedAt: String(item.releasedAt || "").trim(),
            subtitle: String(item.subtitle || series.subtitle || "English"),
            quality: String(item.quality || series.quality || "1080p"),
            synopsis: String(item.synopsis || prev?.synopsis || ""),
            views: Number(prev?.views || 0),
            servers: overwriting ? servers : mergedServers,
            // No downloads in the row => keep whatever the episode already had
            // (or nothing at all). Never a placeholder, never a duplicate.
            downloadServers: overwriting
              ? rowDownloads
              : rowDownloads.length
              ? cleanDownloads([...(prev?.downloadServers || []), ...rowDownloads])
              : cleanDownloads(prev?.downloadServers),
            telegramAnnounced: prev?.telegramAnnounced || false,
            telegramMessageId: prev?.telegramMessageId || "",
            hiddenFromLatest:
              prev?.hiddenFromLatest !== undefined && prev?.hiddenFromLatest !== null
                ? Boolean(prev.hiddenFromLatest)
                : hideFromLatest,
            addedAt: prev?.addedAt
              ? new Date(prev.addedAt)
              : isBackfill && seriesLatestAddedAt
              ? seriesLatestAddedAt
              : new Date(),
          };

          if (existingIdx >= 0) series.episodes[existingIdx] = episodeData;
          else series.episodes.push(episodeData);

          series.episodes.sort((a, b) => Number(a.number) - Number(b.number));
          series.markModified("episodes");
          await series.save();

          let telegram = null;
          const nothingNew =
            existingAction === "merge" &&
            Boolean(prev) &&
            mergedServers.length <= (prev?.servers?.length || 0);
          if (announceAll && tgConfig.isConfigured && !nothingNew) {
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
            metadataSource: meta?.source || "",
            metadataTitle: meta?.title || "",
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
