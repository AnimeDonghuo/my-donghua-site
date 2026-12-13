import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { scrapeAnimexinPage } from "@/lib/animexin-scraper";
import { resolvePlayerUrl } from "@/lib/player-resolver";
import { invalidateCatalogCache } from "@/data/catalog";
import { canonicalServerName } from "@/lib/server-names";
import { publicError } from "@/lib/public-data";
import {
  fetchSourcePage,
  readSourceMetadata,
  readSourcePage,
} from "@/lib/source-reader";
import {
  readAnime4iSeries,
  resolveAnime4iSeries,
  isAnime4iUrl,
  parseAnime4iWatchUnit,
  summarizeAnime4iUnits,
} from "@/lib/anime4i-reader";
import { planUnitNumbers, unitLabel, unitRangeText } from "@/lib/scrape-units";
import { sendTelegramAnnouncement, getTelegramConfig, hasRealDownloadLinks } from "@/lib/telegram";
import { fetchBestMetadata } from "@/lib/metadata-importer";
import { readCustomSource, detectSourceKind } from "@/lib/custom-source-reader";
import { keepPlayableServers } from "@/lib/embed-url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * ANIME4I IMPORT — deliberately its own endpoint.
 *
 * The AnimeXin batch (`/api/admin/batch-animexin`) is left exactly as it is: its
 * single-episode scrape is proven and must keep working. Anime4i publishes its
 * episodes differently ("Episode 1-10" is ONE page holding ten episodes), so it
 * gets its own reader and its own route — no shared guessing, no invented
 * episode URLs, and no change to any AnimeXin behaviour.
 *
 * Modes
 *   { mode: "scan",            url }  -> the units the series really has + metadata
 *   { mode: "unit",            url }  -> the player list of ONE unit (block or single)
 *   { mode: "source-metadata", url | html } -> title/poster/blurb from a page
 *   { mode: "import", items }         -> create/merge the unit(s)
 *
 * A unit is stored as ONE episode whose title is its honest label ("Episode 1-10"
 * or "Episode 43") and whose players are that page's players.
 */

const MAX_ITEMS = 40;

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

/** "Episode 1-10" -> { start: 1, end: 10 }; anything else -> null. */
function blockRangeOf(title) {
  const m = String(title || "").trim().match(/^episodes?\s+(\d{1,4})\s*[-–~]\s*(\d{1,4})$/i);
  return m ? { start: Number(m[1]), end: Number(m[2]) } : null;
}

/**
 * A title reduced to what actually identifies the show: no year, no "Season 2",
 * no subtitles line, no punctuation. "God of Eternity (2024)" and "God of
 * Eternity Season 2" both become "god of eternity".
 */
function titleKey(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\b(19|20)\d{2}\b/g, " ")
    .replace(/\bseason\s*\d+\b/g, " ")
    .replace(/\bs\d+\b/g, " ")
    .replace(/\b(english|indo|indonesian|sub|subtitle|subtitles|dub|hd|full|episode|ep)\b/g, " ")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const serverKeyOf = (s) => String(s?.embedUrl || "").trim().toLowerCase();
const downloadKeyOf = (d) => `${String(d?.url || "").trim().toLowerCase()}|${String(d?.quality || "").trim().toLowerCase()}`;

function uniqueServers(list) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(list) ? list : []) {
    const key = serverKeyOf(s);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

function uniqueDownloads(list) {
  const out = [];
  const seen = new Set();
  for (const d of Array.isArray(list) ? list : []) {
    const key = downloadKeyOf(d);
    if (key === "|" || seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/** Copies every player of `from` that `into` does not already have. */
function absorbEpisode(into, from) {
  if (!into) return 0;
  const have = new Set(uniqueServers(into.servers).map(serverKeyOf));
  let added = 0;
  for (const s of Array.isArray(from?.servers) ? from.servers : []) {
    const key = serverKeyOf(s);
    if (!key || have.has(key)) continue;
    have.add(key);
    into.servers.push(s);
    added += 1;
  }
  const haveDl = new Set(uniqueDownloads(into.downloadServers).map(downloadKeyOf));
  for (const d of Array.isArray(from?.downloadServers) ? from.downloadServers : []) {
    const key = downloadKeyOf(d);
    if (key === "|" || haveDl.has(key)) continue;
    haveDl.add(key);
    into.downloadServers.push(d);
  }
  return added;
}

/**
 * Makes a series' episode list honest again.
 *
 * Two things went wrong in earlier imports and both are fixed here:
 *  1. The same episode number could be saved more than once (one entry per run),
 *     so "God of Eternity" showed up 14 times. Duplicates are merged into one
 *     entry, keeping every player and never losing a download link.
 *  2. A grouped page ("Episode 1-10") and its ten singles could both exist. The
 *     singles inside a group are folded into the group, so the list reads like
 *     the source really publishes it.
 *
 * Returns how much it changed, so the admin can be told the truth.
 */
function compactEpisodes(series) {
  const list = Array.isArray(series.episodes) ? series.episodes : [];
  const groups = new Map();
  let duplicateCopies = 0;

  for (const ep of list) {
    const n = Number(ep?.number);
    if (!Number.isFinite(n) || n <= 0) continue;
    ep.servers = uniqueServers(ep.servers);
    ep.downloadServers = uniqueDownloads(ep.downloadServers);
    const bucket = groups.get(n);
    if (bucket) bucket.push(ep);
    else groups.set(n, [ep]);
  }

  // One entry per number. The keeper is the most complete copy: a grouped page
  // ("Episode 1-10") always wins the title over a single, then the entry with the
  // most players, then the oldest — so cleaning can never downgrade a real entry.
  const byNumber = new Map();
  for (const [n, bucket] of groups) {
    if (bucket.length > 1) duplicateCopies += bucket.length - 1;
    bucket.sort((a, b) => {
      const aBlock = blockRangeOf(a?.title) ? 0 : 1;
      const bBlock = blockRangeOf(b?.title) ? 0 : 1;
      if (aBlock !== bBlock) return aBlock - bBlock;
      const aServers = (a?.servers || []).length;
      const bServers = (b?.servers || []).length;
      if (aServers !== bServers) return bServers - aServers;
      return new Date(a?.addedAt || 0) - new Date(b?.addedAt || 0);
    });
    const kept = bucket[0];
    for (const extra of bucket.slice(1)) {
      absorbEpisode(kept, extra);
      if (!String(kept.title || "").trim() && String(extra.title || "").trim()) kept.title = extra.title;
      if (!String(kept.releasedAt || "").trim() && String(extra.releasedAt || "").trim()) kept.releasedAt = extra.releasedAt;
      if (!String(kept.synopsis || "").trim() && String(extra.synopsis || "").trim()) kept.synopsis = extra.synopsis;
      kept.views = Math.max(Number(kept.views) || 0, Number(extra.views) || 0);
      kept.hiddenFromLatest = Boolean(kept.hiddenFromLatest && extra.hiddenFromLatest);
    }
    byNumber.set(n, kept);
  }

  const blocks = [];
  for (const ep of byNumber.values()) {
    const r = blockRangeOf(ep?.title);
    if (r) blocks.push(r);
  }

  let foldedSingles = 0;
  if (blocks.length) {
    for (const [n, ep] of [...byNumber.entries()]) {
      if (blockRangeOf(ep?.title)) continue;
      const covering = blocks.filter((b) => n > b.start && n <= b.end);
      if (!covering.length) continue;
      const targetNumber = Math.min(...covering.map((b) => b.start));
      const target = byNumber.get(targetNumber);
      if (!target) continue;
      absorbEpisode(target, ep);
      byNumber.delete(n);
      foldedSingles += 1;
    }
  }

  const ordered = [...byNumber.values()].sort((a, b) => Number(a.number) - Number(b.number));
  series.episodes = ordered;
  const changed = duplicateCopies > 0 || foldedSingles > 0;
  if (changed) series.markModified("episodes");
  return { duplicateCopies, foldedSingles, changed, episodeCount: ordered.length };
}

/**
 * The numbers a set of labels really covers: "Episode 1-10" covers 1..10 (the one
 * page is ten episodes), "Episode 43" covers 43. Nothing outside those is added,
 * so a gap in the source stays a gap in the announcement.
 */
function numbersFromLabels(labels = []) {
  const out = new Set();
  for (const raw of Array.isArray(labels) ? labels : []) {
    const text = String(raw || "").trim().replace(/^episodes?\s*/i, "");
    const range = text.match(/^(\d{1,4})\s*[-–~]\s*(\d{1,4})$/);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      const start = Math.min(a, b);
      const end = Math.max(a, b);
      if (end - start > 300) continue; // sanity guard
      for (let n = start; n <= end; n += 1) out.add(n);
      continue;
    }
    const n = Number(text.replace(/\D.*$/, ""));
    if (Number.isFinite(n) && n > 0) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** [1, 2, 3, 60] -> "1-3, 60" (fallback when only numbers are supplied). */
function formatNumbers(numbers = []) {
  const nums = [...new Set(numbers.map(Number).filter((n) => n > 0))].sort((a, b) => a - b);
  if (!nums.length) return "";
  const parts = [];
  let start = nums[0];
  let prev = nums[0];
  for (let i = 1; i <= nums.length; i += 1) {
    const cur = nums[i];
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = cur;
    prev = cur;
  }
  return parts.join(", ");
}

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

/**
 * Reads ONE Anime4i page and returns its players.
 *
 * The player extraction is the proven engine the single-episode scrape already
 * uses (`scrapeAnimexinPage`), so Anime4i's `Dailymotion / Okru` select is read
 * exactly the way it works today. What is Anime4i-specific is only the label:
 * the players belong to "Episode 1-10" when the page is a grouped one.
 *
 * Never throws — returns `{ ok:false, error }` so a batch can report per-row.
 */
async function readOneUnit(url, html = "") {
  const cleanUrl = String(url || "").trim();
  try {
    if (cleanUrl && !isAnime4iUrl(cleanUrl)) {
      return { ok: false, url: cleanUrl, error: "That is not an Anime4i page." };
    }

    let pageHtml = String(html || "");
    let via = html ? "pasted" : "";
    if (!pageHtml) {
      const fetched = await fetchSourcePage(cleanUrl);
      pageHtml = fetched.text;
      via = fetched.via || "";
    }
    if (!pageHtml) {
      return {
        ok: false,
        url: cleanUrl,
        error:
          "That page could not be opened from here. Open it in your browser, view-source, and paste the HTML.",
      };
    }

    const unit = parseAnime4iWatchUnit(pageHtml, cleanUrl) || null;

    let scraped = null;
    let scrapeError = "";
    try {
      scraped = await scrapeAnimexinPage(cleanUrl || "", pageHtml);
    } catch (e) {
      scrapeError = publicError(e, "Could not read that Anime4i page");
    }

    const mirrors = Array.isArray(scraped?.allMirrors) ? scraped.allMirrors : [];
    const selected =
      Array.isArray(scraped?.selectedServers) && scraped.selectedServers.length
        ? scraped.selectedServers
        : mirrors.map((m) => ({
            name: m.name,
            originalLabel: m.originalLabel,
            embedUrl: m.embedUrl,
            provider: m.provider,
            language: m.language,
          }));

    if (!selected.length) {
      return {
        ok: false,
        url: cleanUrl,
        via,
        unit,
        error: scrapeError || "No player was found on that page.",
      };
    }

    return {
      ok: true,
      url: cleanUrl,
      via,
      unit: unit ? { ...unit, label: unitLabel(unit), range: unitRangeText(unit) } : null,
      label: unit ? unitLabel(unit) : "",
      servers: selected.map((s) => ({
        name: String(s.name || "").trim(),
        embedUrl: String(s.embedUrl || "").trim(),
        type: "embed",
      })),
      allMirrors: mirrors,
    };
  } catch (e) {
    return { ok: false, url: cleanUrl, error: publicError(e, "Could not read that page") };
  }
}

export async function POST(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const mode = String(body.mode || "scan");

    /* ------------------------------------------------------------------ SCAN */
    /**
     * Reads the series and returns every unit it publishes. Nothing is written.
     * `units` is the truth: blocks stay blocks.
     */
    if (mode === "scan") {
      const url = String(body.url || "").trim();
      const html = String(body.html || "").trim();
      if (!url && !html) {
        return NextResponse.json(
          { error: "Paste the Anime4i series page, e.g. https://anime4i.com/anime/i-am-the-fated-villain" },
          { status: 400 }
        );
      }
      const target = url || "https://anime4i.com/anime/i-am-the-fated-villain";
      if (!isAnime4iUrl(target) && !html) {
        return NextResponse.json(
          { error: "That is not an Anime4i link. Use https://anime4i.com/anime/<series-name>" },
          { status: 400 }
        );
      }

      const read = await readAnime4iSeries(target, html);
      if (!read.units.length) {
        return NextResponse.json(
          {
            error:
              "No episode was found on that series page. Open the details page (the one listing every episode) and try again.",
            debug: { via: read.via, pageTitle: read.pageTitle, seriesUrl: read.seriesUrl },
          },
          { status: 422 }
        );
      }

      const summary = summarizeAnime4iUnits(read.units);

      // Match the site post this series belongs to (never guess by position).
      // A catalogue read that fails must never hide the episode list: the scan
      // still returns every unit, it just cannot tell what is already stored.
      let docs = [];
      try {
        await connectDB();
        docs = await Series.find({}, { slug: 1, title: 1, altTitle: 1, episodes: 1 }).lean();
      } catch {
        docs = [];
      }
      const norm = (v) =>
        String(v || "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .trim();
      const candidates = [read.metadata?.title, read.metadata?.altTitle, read.seriesSlug.replace(/-/g, " ")]
        .map(norm)
        .filter(Boolean);
      const match =
        docs.find((d) => d.slug === read.seriesSlug) ||
        docs.find((d) => norm(d.title) === norm(read.metadata?.title)) ||
        docs.find((d) => norm(d.altTitle) === norm(read.metadata?.title)) ||
        docs.find((d) => {
          const t = norm(d.title);
          return t && candidates.some((c) => c && (t === c || t.includes(c) || c.includes(t)));
        }) ||
        null;

      const existingEpisodes = (match?.episodes || []).map((e) => ({
        number: Number(e.number),
        title: e.title || "",
      }));
      const planned = planUnitNumbers(read.units, existingEpisodes);
      const existingByNumber = new Map(existingEpisodes.map((e) => [e.number, e]));

      return NextResponse.json({
        ok: true,
        source: "anime4i",
        seriesUrl: read.seriesUrl,
        seriesSlug: match?.slug || read.seriesSlug,
        seriesTitle: read.metadata?.title || read.pageTitle || read.seriesSlug.replace(/-/g, " "),
        seriesExists: Boolean(match),
        via: read.via,
        ...summary,
        // Totals printed on the page — never inferred from our own numbers.
        totalEpisodes: Number(read.totals?.totalEpisodes) || Number(read.metadata?.totalEpisodes) || null,
        releasedEpisodes:
          Number(read.totals?.releasedEpisodes) || Number(read.metadata?.releasedEpisodes) || null,
        currentRange: read.totals?.currentRange || read.metadata?.currentRange || "",
        metadata: {
          title: read.metadata?.title || "",
          altTitle: read.metadata?.altTitle || "",
          cover: read.metadata?.cover || "",
          banner: read.metadata?.banner || "",
          synopsis: read.metadata?.synopsis || "",
          genres: read.metadata?.genres || [],
          status: read.metadata?.status || "",
          studio: read.metadata?.studio || "",
          releaseYear: read.metadata?.releaseYear || null,
          rating: read.metadata?.rating || "",
          contentType: read.metadata?.contentType || "series",
          type: read.metadata?.typeRaw || "",
        },
        units: planned.map((u) => ({
          number: u.number,
          label: u.label || unitLabel(u),
          range: unitRangeText(u),
          start: Number(u.start) || 0,
          end: Number(u.end ?? u.start) || 0,
          isBlock: Boolean(u.isBlock),
          reusedNumber: Boolean(u.reusedNumber),
          url: u.url,
          exists: existingByNumber.has(Number(u.number)),
          existingTitle: existingByNumber.get(Number(u.number))?.title || "",
        })),
      });
    }

    /* ------------------------------------------------------------------ UNIT */
    /**
     * Scrapes ONE unit page and returns its players.
     *
     * The player extraction itself is the proven one (the same function the
     * single-episode scrape uses), so Anime4i's `Dailymotion / Okru` select is
     * read exactly the way it already works today. What is Anime4i-specific here
     * is only the labelling: the players belong to "Episode 1-10", not to a
     * single episode number.
     */
    /**
     * Reads ONE unit page. Also accepts `urls: []` so the admin panel can fetch a
     * whole run in a single request instead of one round-trip per episode.
     */
    if (mode === "unit") {
      const url = String(body.url || "").trim();
      const html = String(body.html || "").trim();
      // Accept plain URLs or { url, html } pairs so a whole run can also be read
      // from pasted pages when the host refuses server-side requests.
      const targets = (Array.isArray(body.urls) ? body.urls : Array.isArray(body.items) ? body.items : [])
        .map((u) => (typeof u === "string" ? { url: u, html: "" } : { url: String(u?.url || ""), html: String(u?.html || "") }))
        .filter((u) => u.url || u.html)
        .slice(0, 40);

      if (targets.length) {
        const results = [];
        for (const target of targets) {
          // eslint-disable-next-line no-await-in-loop
          const one = await readOneUnit(target.url, target.html);
          results.push(one);
        }
        return NextResponse.json({
          ok: true,
          source: "anime4i",
          results: results.map((r) => ({
            url: r.url,
            ok: r.ok,
            error: r.error || "",
            label: r.label || "",
            unit: r.unit || null,
            servers: r.servers || [],
            via: r.via || "",
          })),
          ready: results.filter((r) => r.ok).length,
        });
      }

      if (!url && !html) {
        return NextResponse.json({ error: "A unit page URL is required." }, { status: 400 });
      }
      if (url && !isAnime4iUrl(url)) {
        return NextResponse.json({ error: "That is not an Anime4i page." }, { status: 400 });
      }

      let pageHtml = html;
      let via = html ? "pasted" : "";
      if (!pageHtml) {
        const fetched = await fetchSourcePage(url);
        pageHtml = fetched.text;
        via = fetched.via || "";
      }
      if (!pageHtml) {
        return NextResponse.json(
          {
            error:
              "That Anime4i page could not be opened from here. Open it in your browser, view-source, and paste the HTML into the box below.",
          },
          { status: 422 }
        );
      }

      const one = await readOneUnit(url, html);
      if (!one.ok) {
        return NextResponse.json(
          { error: one.error, debug: { via: one.via, unit: one.unit || null } },
          { status: 422 }
        );
      }
      return NextResponse.json({ ok: true, source: "anime4i", ...one });
    }

    /* -------------------------------------------------------- SOURCE METADATA */
    /**
     * The fallback the free APIs cannot give us.
     *
     * AniList / MAL / Kitsu / Shikimori / Bangumi are all built around anime
     * catalogues, so a brand-new donghua or a streaming-only release (WeTV, iQIYI,
     * Youku …) frequently returns nothing at all — while the page itself clearly
     * shows the poster, the title, the alternative names, the blurb and the
     * episode count. This reads exactly those facts off the page.
     *
     * Inputs
     *   { url }         -> the server fetches it (direct, then public readers)
     *   { url, html }   -> the pasted page is used as-is (instant, works offline)
     *
     * Nothing is ever invented: a field the page does not print stays empty.
     */
    if (mode === "source-metadata") {
      const url = String(body.url || "").trim();
      const html = String(body.html || "").trim();
      if (!url && !html) {
        return NextResponse.json(
          { error: "Paste a page URL (or its HTML)." },
          { status: 400 }
        );
      }

      const tried = [];
      let raw = html;
      let via = html ? "pasted" : "";

      if (!raw && url) {
        // 1. Direct, 2. the site's own WordPress JSON (Themesia sites), 3. public
        //    readers that render the page for us. First usable answer wins.
        const routes = [
          { name: "direct", url },
          { name: "text-reader", url: `https://r.jina.ai/${url}` },
          { name: "allorigins", url: `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}` },
          { name: "codetabs", url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}` },
          { name: "corsproxy", url: `https://corsproxy.io/?url=${encodeURIComponent(url)}` },
        ];
        for (const route of routes) {
          // eslint-disable-next-line no-await-in-loop
          const fetched = await fetchSourcePage(route.url);
          const text = String(fetched.text || "");
          if (text.trim().length < 60) {
            tried.push(`${route.name}: empty`);
            continue;
          }
          const probe = readCustomSource(text, url);
          if (probe && (probe.title || probe.cover || probe.synopsis)) {
            raw = text;
            via = route.name;
            break;
          }
          tried.push(`${route.name}: readable but no title/poster found`);
        }
      }

      if (!raw) {
        return NextResponse.json(
          {
            error:
              "That page could not be read from the server. Open it in your browser, choose view-source, and paste the HTML into the box below — artwork is never guessed.",
            tried,
          },
          { status: 422 }
        );
      }

      // Anime4i has a richer reader (Themesia info block); everything else goes
      // through the universal one.
      const kind = detectSourceKind(url);
      let meta = null;
      if (kind.kind === "anime4i") {
        const themed = readSourceMetadata(raw, url);
        meta = {
          source: themed.source || kind.host,
          provider: kind.label,
          title: themed.title || "",
          altTitle: themed.altTitle || "",
          cover: themed.cover || "",
          banner: themed.banner || themed.cover || "",
          synopsis: themed.synopsis || "",
          genres: themed.genres || [],
          releaseYear: themed.releaseYear || null,
          rating: themed.rating || "",
          status: themed.status || "",
          studio: themed.studio || "",
          type: themed.typeRaw || "",
          contentType: themed.contentType || "series",
          totals: {
            totalEpisodes: themed.totalEpisodes || null,
            releasedEpisodes: themed.releasedEpisodes || null,
            currentRange: themed.currentRange || "",
          },
          units: [],
          via: via || "pasted",
        };
      }
      const generic = readCustomSource(raw, url);
      if (!meta) meta = generic;
      else {
        // Fill anything the Themesia reader missed from the universal reader.
        for (const key of ["altTitle", "cover", "banner", "synopsis", "rating", "releaseYear", "studio", "status"]) {
          if (!meta[key] && generic?.[key]) meta[key] = generic[key];
        }
        if (!(meta.genres || []).length && generic?.genres?.length) meta.genres = generic.genres;
        if (!meta.totals?.totalEpisodes && generic?.totals?.totalEpisodes) {
          meta.totals = { ...(meta.totals || {}), ...generic.totals };
        }
        if (!(meta.units || []).length && generic?.units?.length) meta.units = generic.units;
      }

      if (!meta || (!meta.title && !meta.cover)) {
        return NextResponse.json(
          {
            error:
              "That page was fetched but no title or artwork could be found in it. Paste its HTML (view-source) to read it exactly.",
            tried,
          },
          { status: 422 }
        );
      }

      return NextResponse.json({
        ok: true,
        url,
        via: meta.via || via,
        kind: kind.kind,
        provider: meta.provider || kind.label,
        unit: null,
        totals: meta.totals || null,
        units: meta.units || [],
        results: [
          {
            source: meta.source || "",
            provider: meta.provider || "",
            title: meta.title || "",
            altTitle: meta.altTitle || "",
            cover: meta.cover || "",
            banner: meta.banner || meta.cover || "",
            synopsis: meta.synopsis || "",
            genres: meta.genres || [],
            releaseYear: meta.releaseYear || null,
            rating: meta.rating || "",
            studio: meta.studio || "",
            status: meta.status || "",
            type: meta.type || "",
            contentType: meta.contentType || "series",
            totalEpisodes: meta.totals?.totalEpisodes || null,
            releasedEpisodes: meta.totals?.releasedEpisodes || null,
          },
        ],
      });
    }

    /* -------------------------------------------------------------- ANNOUNCE */
    /**
     * ONE Telegram post for the whole run — "Episodes: 1-10, 11-20, 21-30, 31,
     * 43" — linking to the series page, instead of one post per episode. Same
     * idea as the AnimeXin range post, built from the real unit ranges so the
     * label can never claim episodes that do not exist.
     */
    if (mode === "announce-range") {
      const slug = String(body.slug || "").trim();
      const labels = (Array.isArray(body.labels) ? body.labels : [])
        .map((l) => String(l || "").trim())
        .filter(Boolean);
      const numbers = (Array.isArray(body.numbers) ? body.numbers : [])
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);

      if (!slug || (!labels.length && !numbers.length)) {
        return NextResponse.json(
          { error: "A series slug and at least one episode label are required." },
          { status: 400 }
        );
      }

      await connectDB();
      const series = await Series.findOne({ slug }).lean();
      if (!series) return NextResponse.json({ error: "Series not found." }, { status: 404 });

      // The range line, exactly like the AnimeXin mass post: "1-41", not
      // "1-10, 11-20, 21-30, 31, 32 … 41". A grouped page counts as the episodes
      // it really holds, and a hole in the source stays a hole.
      const covered = [...new Set([...numbersFromLabels(labels), ...numbers])].sort((a, b) => a - b);
      const range = formatNumbers(covered.length ? covered : numbers);

      const announced = Array.isArray(series.episodes)
        ? series.episodes.filter((ep) => covered.includes(Number(ep?.number)))
        : [];
      const hasDownload =
        announced.length > 0 && announced.every((ep) => hasRealDownloadLinks(ep?.downloadServers));

      const telegram = await sendTelegramAnnouncement({
        title: series.title,
        season: series.totalSeasons || 1,
        totalEpisodes: covered.length || numbers.length || announced.length,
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

    /* ---------------------------------------------------------------- IMPORT */
    /**
     * Cleans a series that earlier re-imports left messy: duplicate copies of the
     * same episode become one entry (all players kept), and singles covered by a
     * grouped page are folded into it. Movies are left completely alone.
     */
    if (mode === "repair") {
      const slug = String(body.slug || "").trim();
      const all = body.all === true;
      if (!slug && !all) {
        return NextResponse.json({ error: "A slug (or all:true) is required." }, { status: 400 });
      }
      await connectDB();

      const targets = all
        ? await Series.find({ contentType: { $ne: "movie" }, type: { $ne: "Movie" } }).select("slug title")
        : await Series.find({ slug });
      if (!targets.length) return NextResponse.json({ error: "Series not found." }, { status: 404 });

      const fixed = [];
      for (const target of targets) {
        // Re-read as a full document: `.save()` is what persists the fix.
        // eslint-disable-next-line no-await-in-loop
        const series = await Series.findById(target._id);
        if (!series) continue;
        const before = Array.isArray(series.episodes) ? series.episodes.length : 0;
        const cleaned = compactEpisodes(series);
        if (cleaned.changed) {
          // eslint-disable-next-line no-await-in-loop
          await series.save();
        }
        if (cleaned.changed) {
          fixed.push({
            slug: series.slug,
            title: series.title,
            before,
            after: cleaned.episodeCount,
            duplicateCopies: cleaned.duplicateCopies,
            foldedSingles: cleaned.foldedSingles,
          });
        }
      }

      try {
        invalidateCatalogCache();
      } catch {
        // cache invalidation is best-effort
      }
      return NextResponse.json({ ok: true, checked: targets.length, fixed });
    }

    if (mode === "import") {
      const items = (Array.isArray(body.items) ? body.items : []).slice(0, MAX_ITEMS);
      if (!items.length) {
        return NextResponse.json({ error: "Nothing to import." }, { status: 400 });
      }

      await connectDB();
      const hideFromLatest = body.hideFromLatest !== false;

      // Only fill empty fields on an existing post; never overwrite the admin.
      let meta = body.metadata && typeof body.metadata === "object" ? body.metadata : null;

      // The page is the first source of truth; when it has no poster or blurb
      // (some themes hide them behind JavaScript) the free APIs are asked as a
      // back-fill — the same lookup the AnimeXin batch uses. Never overwrites
      // anything the page or the admin already provided.
      const wantsApiFallback =
        Boolean(body.autoMetadata !== false) &&
        (!meta || !String(meta.cover || "").trim() || !String(meta.synopsis || "").trim());
      if (wantsApiFallback) {
        const query = String(meta?.title || items[0]?.seriesTitle || "").trim();
        if (query) {
          try {
            const best = await fetchBestMetadata(query);
            if (best) {
              meta = {
                ...(meta || {}),
                altTitle: meta?.altTitle || best.altTitle || "",
                cover: meta?.cover || best.cover || "",
                banner: meta?.banner || best.banner || meta?.cover || best.cover || "",
                synopsis: meta?.synopsis || best.synopsis || "",
                genres: (meta?.genres || []).length ? meta.genres : best.genres || [],
                status: meta?.status || best.status || "",
                studio: meta?.studio || best.studio || "",
                releaseYear: meta?.releaseYear || best.releaseYear || null,
                rating: meta?.rating || best.rating || "",
                contentType: meta?.contentType || best.contentType || "series",
                typeRaw: meta?.typeRaw || best.type || "",
              };
            }
          } catch {
            // the page data stays as it is
          }
        }
      }
      const cover = String(meta?.cover || "").trim();
      const banner = String(meta?.banner || "").trim() || cover;
      const synopsis = String(meta?.synopsis || "").trim();
      const genres = Array.isArray(meta?.genres) ? meta.genres.filter(Boolean).slice(0, 12) : [];
      const altTitle = String(meta?.altTitle || "").trim();
      const studio = String(meta?.studio || "").trim();
      const releaseYear = Number(meta?.releaseYear) || null;
      const status = ["Ongoing", "Completed", "Upcoming"].includes(meta?.status) ? meta.status : "";
      const type = meta?.contentType === "movie" ? "Movie" : "3D Donghua";

      const results = [];
      // How much junk an earlier run left behind and this run cleaned up.
      const cleanup = { duplicateCopies: 0, foldedSingles: 0 };

      for (const item of items) {
        const unitUrl = String(item.url || "").trim();
        const label = String(item.label || "").trim();
        const seriesTitle = String(item.seriesTitle || "").trim();
        const targetSlug = String(item.targetSlug || "").trim();
        const servers = await cleanServers(item.servers);
        const downloads = cleanDownloads(item.downloadServers);
        const number = Number(item.number) || 0;
        const isBlock = Boolean(item.isBlock);
        const start = Number(item.start) || number || 0;
        const end = Number(item.end) || start;

        if (!seriesTitle || !number) {
          results.push({
            ok: false,
            error: "A series name and a unit number are required.",
            url: unitUrl,
          });
          continue;
        }
        if (!servers.length) {
          results.push({
            ok: false,
            error: "No player was scraped for this unit — it was not imported.",
            url: unitUrl,
            label,
          });
          continue;
        }

        try {
          let series = null;
          if (targetSlug) series = await Series.findOne({ slug: targetSlug });
          if (!series) {
            const bySlug = await Series.findOne({ slug: slugify(seriesTitle) });
            const byTitle = bySlug
              ? bySlug
              : await Series.findOne({
                  $or: [{ title: seriesTitle }, { altTitle: seriesTitle }],
                });
            series = byTitle || null;
            // Last resort: a fuzzy match on the normalised title. Without this, a
            // page title that gains "Season 2" or "(2026)" silently created a
            // SECOND post for the same show — which is how one series ended up
            // imported again and again.
            if (!series) {
              const key = titleKey(seriesTitle);
              if (key.length >= 4) {
                const candidates = await Series.find({ published: { $ne: false } })
                  .select("slug title altTitle")
                  .lean();
                const match = candidates.find((c) => {
                  const a = titleKey(c.title);
                  const b = titleKey(c.altTitle);
                  return a === key || (b && b === key);
                });
                if (match) series = await Series.findOne({ slug: match.slug });
              }
            }
          }

          if (!series) {
            series = await Series.create({
              slug: slugify(seriesTitle),
              title: seriesTitle,
              altTitle,
              contentType: meta?.contentType === "movie" ? "movie" : "series",
              type,
              status: status || "Ongoing",
              cover,
              banner,
              subtitle: "English",
              quality: "1080p",
              genres,
              synopsis,
              releaseYear: releaseYear || new Date().getFullYear(),
              rating: String(meta?.rating || "9.0"),
              studio,
              totalSeasons: 1,
              episodes: [],
            });
          } else if (meta) {
            const patch = {};
            if (!String(series.cover || "").trim() && cover) patch.cover = cover;
            if (!String(series.banner || "").trim() && banner) patch.banner = banner;
            if (!String(series.synopsis || "").trim() && synopsis) patch.synopsis = synopsis;
            if (!(series.genres || []).length && genres.length) patch.genres = genres;
            if (!String(series.altTitle || "").trim() && altTitle) patch.altTitle = altTitle;
            if (!String(series.studio || "").trim() && studio) patch.studio = studio;
            if (!series.releaseYear && releaseYear) patch.releaseYear = releaseYear;
            if (Object.keys(patch).length) Object.assign(series, patch);
          }

          // An earlier run may have left duplicate copies (or singles that a
          // grouped page already covers). Clean the list before adding to it so a
          // re-run can never make the episode list longer than the real one.
          const cleaned = compactEpisodes(series);
          if (cleaned.changed) {
            cleanup.duplicateCopies += cleaned.duplicateCopies;
            cleanup.foldedSingles += cleaned.foldedSingles;
          }
          const action = String(item.action || "auto").toLowerCase();
          const idx = (series.episodes || []).findIndex((e) => Number(e.number) === number);
          const prev = idx >= 0 ? series.episodes[idx] : null;
          const existingAction = prev
            ? action === "merge" || action === "overwrite"
              ? action
              : "skip"
            : "create";

          if (existingAction === "skip") {
            results.push({
              ok: true,
              skipped: true,
              label: label || `Episode ${number}`,
              episodeNumber: number,
              seriesSlug: series.slug,
              reason: prev ? "Already added — left untouched." : "Skipped.",
            });
            continue;
          }

          // Merge players by URL: the same embed is never stored twice.
          const merged = [];
          const seen = new Set();
          for (const s of [...(prev?.servers || []), ...servers]) {
            const key = String(s.embedUrl || "").toLowerCase();
            if (!key || seen.has(key)) continue;
            seen.add(key);
            merged.push(s);
          }

          const overwriting = existingAction === "overwrite";
          const episodeData = {
            number,
            season: Number(item.season) || 1,
            // The honest title: "Episode 1-10" for a block, "Episode 43" for one.
            title: label || prev?.title || `Episode ${number}`,
            releasedAt: String(item.releasedAt || "").trim(),
            subtitle: String(item.subtitle || "English"),
            quality: String(item.quality || "1080p"),
            synopsis: String(item.synopsis || prev?.synopsis || ""),
            views: Number(prev?.views || 0),
            servers: uniqueServers(overwriting ? servers : merged),
            downloadServers: uniqueDownloads(
              downloads.length
                ? cleanDownloads([...(overwriting ? [] : prev?.downloadServers || []), ...downloads])
                : cleanDownloads(overwriting ? [] : prev?.downloadServers)
            ),
            telegramAnnounced: false,
            telegramMessageId: prev?.telegramMessageId || "",
            // A block covers several episodes at once, so it is never pushed to
            // Latest Releases as if a single new episode had aired.
            hiddenFromLatest: isBlock ? true : hideFromLatest,
            addedAt: prev?.addedAt ? new Date(prev.addedAt) : new Date(),
          };

          if (idx >= 0) series.episodes[idx] = episodeData;
          else series.episodes.push(episodeData);
          series.episodes.sort((a, b) => Number(a.number) - Number(b.number));
          series.markModified("episodes");
          await series.save();

          results.push({
            ok: true,
            label: episodeData.title,
            episodeNumber: number,
            seriesSlug: series.slug,
            seriesTitle: series.title,
            range: isBlock ? `${start}-${end}` : `${start}`,
            players: episodeData.servers.length,
            created: !prev,
          });
        } catch (e) {
          results.push({
            ok: false,
            error: publicError(e, "Could not import that unit"),
            url: unitUrl,
            label,
          });
        }
      }

      try {
        invalidateCatalogCache();
      } catch {
        // catalog cache is best-effort
      }

      const created = results.filter((r) => r.ok && !r.skipped).length;
      const skipped = results.filter((r) => r.ok && r.skipped).length;
      const failed = results.filter((r) => !r.ok).length;
      const cleanupNote =
        cleanup.duplicateCopies || cleanup.foldedSingles
          ? [
              cleanup.duplicateCopies
                ? `${cleanup.duplicateCopies} duplicate episode cop${cleanup.duplicateCopies === 1 ? "y" : "ies"} merged`
                : "",
              cleanup.foldedSingles
                ? `${cleanup.foldedSingles} single episode(s) folded into their grouped page`
                : "",
            ]
              .filter(Boolean)
              .join(" · ")
          : "";

      return NextResponse.json({ ok: true, created, skipped, failed, results, cleanup, cleanupNote });
    }

    return NextResponse.json({ error: "Unknown mode." }, { status: 400 });
  } catch (e) {
    return NextResponse.json(
      { error: publicError(e, "The Anime4i import failed") },
      { status: 500 }
    );
  }
}
