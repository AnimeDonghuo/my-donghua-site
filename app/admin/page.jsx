"use client";

import { isIncompletePlayerUrl } from "@/lib/embed-url";
import { useState, useEffect, useId, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  toDatetimeLocalValue,
  resolveEpisodeReleaseInfo,
  formatLiveReleaseTime,
} from "@/lib/release-time";

// Hosts a proxy sweep may run against — mirrors isOwnInfrastructureUrl() on the server.
const LC_SWEEP_HOSTS = [
  "animedonghua.nx.kg",
  "dailymotion.com",
  "animexin.dev",
  "animexin.vip",
  "animexin.top",
  "animexin.xyz",
  "animexin.co",
  "animexinax.com",
];

function lcHostOf(url = "") {
  try {
    return new URL(String(url)).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function lcCanSweep(url = "") {
  const host = lcHostOf(url);
  if (!host) return false;
  return LC_SWEEP_HOSTS.some((base) => host === base || host.endsWith(`.${base}`));
}

function lcIsDailymotion(url = "") {
  const host = lcHostOf(url);
  return host === "dailymotion.com" || host.endsWith(".dailymotion.com");
}

const BLANK_FORM = {
  contentType: "series",
  title: "",
  altTitle: "",
  slug: "",
  cover: "",
  banner: "",
  status: "Ongoing",
  type: "3D Donghua",
  releaseYear: new Date().getFullYear(),
  studio: "",
  genres: ["Action", "Cultivation", "Fantasy"],
  rating: "9.5",
  featured: false,
  published: true,
  subtitle: "English",
  quality: "1080p",
  totalSeasons: 1,
  synopsis: "",
  streamingServers: [{ name: "Dailymotion (Fast HD)", embedUrl: "", type: "embed" }],
  downloadServers: [],
  announceTelegram: false,
};

const BLANK_EPISODE = {
  number: 1,
  season: 1,
  title: "",
  releasedAt: "",
  releaseDate: "",
  subtitle: "English",
  quality: "1080p",
  servers: [{ name: "Dailymotion (Fast HD)", embedUrl: "", type: "embed" }],
  downloadServers: [],
  announce: false,
};

/** [1,2,3,4,15] -> "1-4, 15" (compact episode range used for broadcast summaries). */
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

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export default function AdminPage() {
  const router = useRouter();
  const [logged, setLogged] = useState(false);
  const [password, setPassword] = useState("");
  const [activeTab, setActiveTab] = useState("overview"); // overview, content, add, episodes, telegram, settings
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ text: "", type: "" });

  // Data states
  const [stats, setStats] = useState(null);
  const [seriesList, setSeriesList] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterType, setFilterType] = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");

  // Form states
  const [form, setForm] = useState(BLANK_FORM);
  const [isEditing, setIsEditing] = useState(false);
  const [editingOriginalSlug, setEditingOriginalSlug] = useState("");
  const [genreInput, setGenreInput] = useState("Action, Cultivation, Fantasy");
  const [confirmDeleteSlug, setConfirmDeleteSlug] = useState(null);
  const [confirmDeleteEp, setConfirmDeleteEp] = useState(null);

  // Metadata import states
  const [importProvider, setImportProvider] = useState("all");
  const [importQuery, setImportQuery] = useState("");
  const [importResults, setImportResults] = useState([]);
  const [importLoading, setImportLoading] = useState(false);

  // Episode manager states
  const [selectedSeriesSlug, setSelectedSeriesSlug] = useState("");
  const [currentEpisodeForm, setCurrentEpisodeForm] = useState(BLANK_EPISODE);
  const [editingEpIndex, setEditingEpIndex] = useState(-1);

  // Telegram states
  const [tgConfig, setTgConfig] = useState(null);
  const [tgBotToken, setTgBotToken] = useState("");
  const [tgChannelId, setTgChannelId] = useState("");
  const [tgAutoAnnounce, setTgAutoAnnounce] = useState(true);
  const [tgDefaultSub, setTgDefaultSub] = useState("English");
  const [tgApkUrl, setTgApkUrl] = useState("");
  const [tgCommandInput, setTgCommandInput] = useState("");
  const [tgPreviewHasDownload, setTgPreviewHasDownload] = useState(false);

  // Dailymotion proxy pool states
  const [dmStatus, setDmStatus] = useState(null); // { direct, proxies, webhook, webhookSecretSet, siteUrl }

  // ---- Link checker (admin utility: open a link, follow its redirects) ----
  const [lcUrl, setLcUrl] = useState("");
  const [lcProxy, setLcProxy] = useState("");
  const [lcBusy, setLcBusy] = useState(false);
  const [lcResult, setLcResult] = useState(null);
  const [lcAllBusy, setLcAllBusy] = useState(false);
  const [lcAll, setLcAll] = useState([]);
  const [lcDest, setLcDest] = useState(null);
  const [lcSweepNote, setLcSweepNote] = useState("");
  const [lcPicked, setLcpicked] = useState("");
  const [lcMultiAllowed, setLcMultiAllowed] = useState(null);
  const [lcHold, setLcHold] = useState(true);
  const [lcCount, setLcCount] = useState(""); // blank = every saved proxy
  const [lcHosts, setLcHosts] = useState([]);
  const [lcTotal, setLcTotal] = useState(0);
  const [lcRunning, setLcRunning] = useState("");
  const lcAbortRef = useRef(false);

  async function lcRunSweep(targetUrl) {
    if (!targetUrl || lcAllBusy || lcBusy) return;
    const pool = dmStatus?.proxies || [];
    const saved = pool.map((p) => p.url).filter(Boolean);
    if (saved.length === 0) return;
    const wanted = Number(lcCount);
    // Fastest first, so a long sweep finds a working route early. EVERY proxy is
    // swept unless a count is typed — offline ones included, because an offline
    // "Dailymotion probe" result says nothing about whether it can open this link.
    const ordered = [...pool]
      .filter((p) => p.url)
      .sort((a, b) => (a.status === "online" ? 0 : 1) - (b.status === "online" ? 0 : 1) || (a.latencyMs || 9999) - (b.latencyMs || 9999));
    const list = wanted > 0 ? ordered.slice(0, wanted).map((p) => p.url) : ordered.map((p) => p.url);
    lcAbortRef.current = false;
    setLcAllBusy(true);
    setLcAll([]);
    setLcDest(null);
    setLcSweepNote("");
    setLcTotal(list.length);
    const rows = [];
    try {
      for (const proxy of list) {
        if (lcAbortRef.current) break;
        setLcRunning(proxy);
        try {
          const res = await fetch("/api/admin/link-check", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: targetUrl, proxy, mode: "all", hold: lcHold ? 4000 : 0 }),
          });
          const data = await res.json().catch(() => ({}));
          if (data?.sweepBlocked) {
            setLcSweepNote(data.error || "Proxy sweep is not allowed for this link.");
            break;
          }
          // A skipped proxy is still a result: it is listed with the reason so the
          // sweep never looks like it "did nothing".
          rows.push({
            proxy,
            ...(res.ok
              ? data
              : { ok: false, skipped: Boolean(data?.proxySkipped), error: data?.error || `HTTP ${res.status}` }),
          });
        } catch (err) {
          rows.push({ proxy, ok: false, error: err.message });
        }
        setLcAll([...rows]);
        if (!lcAbortRef.current) await new Promise((resolve) => setTimeout(resolve, 1200));
      }
    } finally {
      setLcAllBusy(false);
      setLcRunning("");
    }
  }
  const [whInfo, setWhInfo] = useState(null); // getWebhookInfo result from Telegram
  const [proxyInput, setProxyInput] = useState("");
  const [dmBusy, setDmBusy] = useState(false);
  const [ownerInput, setOwnerInput] = useState("");
  const [loginCodeInput, setLoginCodeInput] = useState("");
  const [pasteInput, setPasteInput] = useState("");
  const [dmResults, setDmResults] = useState([]);
  // Progress of a big proxy check: a 25k-line file finishes over many parts.
  const [dmProgress, setDmProgress] = useState(null);
  // Which saved proxies to show: a big pool must be browsable, and the counts
  // must add up to the whole pool (offline ones included).
  const [dmFilter, setDmFilter] = useState("all");
  const [dmShowAll, setDmShowAll] = useState(false);
  const [dmFailOnly, setDmFailOnly] = useState(false);
  // A toast disappears after six seconds, which made "Re-check" and "Tidy offline"
  // look like they did nothing. This stays on screen until the next action.
  const [dmNote, setDmNote] = useState(null);
  const [adminComments, setAdminComments] = useState([]);
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState(null);
  const [reports, setReports] = useState([]);
  const [reportCounts, setReportCounts] = useState({ open: 0, fixed: 0, dismissed: 0, total: 0 });
  const [reportFilter, setReportFilter] = useState("open");
  const [reportBusyId, setReportBusyId] = useState(null);

  // AnimeXin Scraper states (Episode Manager + Movie Add/Edit)
  const [epAnimexinUrl, setEpAnimexinUrl] = useState("");
  const [epAnimexinBusy, setEpAnimexinBusy] = useState(false);
  const [epAnimexinMirrors, setEpAnimexinMirrors] = useState([]);
  const [epShowAllMirrors, setEpShowAllMirrors] = useState(false);
  const [epAnimexinStatus, setEpAnimexinStatus] = useState(null);
  // Batch multi-post importer: paste many AnimeXin URLs -> scan -> edit -> post all
  const [batchUrls, setBatchUrls] = useState("");
  const [batchRows, setBatchRows] = useState([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchAnnounce, setBatchAnnounce] = useState(true);
  const [batchMeta, setBatchMeta] = useState(true);
  const [batchReport, setBatchReport] = useState(null);
  const [batchCursor, setBatchCursor] = useState(0);
  const [batchMode, setBatchMode] = useState("links"); // links | series
  const [seriesUrl, setSeriesUrl] = useState("");
  const [seriesFrom, setSeriesFrom] = useState("1");
  const [seriesTo, setSeriesTo] = useState("");
  const [seriesLimit, setSeriesLimit] = useState("100");
  const [seriesOnly, setSeriesOnly] = useState("");
  const [seriesInfo, setSeriesInfo] = useState(null);
  const [seriesEpisodes, setSeriesEpisodes] = useState([]);
  // Which post these episodes belong to (search an existing show or create one).
  const [seriesShowInLatest, setSeriesShowInLatest] = useState(false);
  const [seriesRangeAnnounce, setSeriesRangeAnnounce] = useState(true);
  // Optional download link applied to every episode of a run. `{ep}` is replaced
  // with the episode number, so 100 episodes need one template instead of 100 rows.
  const [seriesDlTemplate, setSeriesDlTemplate] = useState("");
  const [seriesDlLabel, setSeriesDlLabel] = useState("1080p");
  const [seriesTarget, setSeriesTarget] = useState(null); // { slug, title }
  const [seriesTargetQuery, setSeriesTargetQuery] = useState("");
  const [seriesTargetMatches, setSeriesTargetMatches] = useState([]);
  const [seriesTargetBusy, setSeriesTargetBusy] = useState(false);
  // ---------------- ANIME4I (own source, completely separate from AnimeXin) ----------------
  // Anime4i publishes some episodes as BLOCKS ("Episode 1-10" is ONE page holding
  // ten episodes). The mass run imports each block as one entry, so nothing that
  // does not exist is ever invented. AnimeXin code is not touched by any of this.
  const [a4iUrl, setA4iUrl] = useState("");
  const [a4iInfo, setA4iInfo] = useState(null);
  const [a4iUnits, setA4iUnits] = useState([]);
  const [a4iMeta, setA4iMeta] = useState(null);
  const [a4iBusy, setA4iBusy] = useState(false);
  const [a4iReport, setA4iReport] = useState(null);
  const [a4iSelectedSlug, setA4iSelectedSlug] = useState("");
  const [a4iPasteHtml, setA4iPasteHtml] = useState("");
  const [a4iShowInLatest, setA4iShowInLatest] = useState(false);
  const [a4iAnnounce, setA4iAnnounce] = useState(true);
  const [a4iOnePost, setA4iOnePost] = useState(true);
  const [a4iAutoMeta, setA4iAutoMeta] = useState(true);
  // One-click cleanup for posts an earlier version of this panel over-filled.
  const [a4iRepairBusy, setA4iRepairBusy] = useState(false);
  const [a4iRepairNote, setA4iRepairNote] = useState("");
  const [a4iSourceQuery, setA4iSourceQuery] = useState("");
  const [a4iSourceBusy, setA4iSourceBusy] = useState(false);
  const [a4iSourceResult, setA4iSourceResult] = useState(null);
  const [a4iSourceHtml, setA4iSourceHtml] = useState("");
  const [a4iSourceShowPaste, setA4iSourceShowPaste] = useState(false);

  const [postMakerOpen, setPostMakerOpen] = useState(false);
  const [postForm, setPostForm] = useState(null);
  const [postFormBusy, setPostFormBusy] = useState(false);
  const [postMetaResults, setPostMetaResults] = useState([]);
  const [postMetaBusy, setPostMetaBusy] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeSource, setMergeSource] = useState("");
  const [mergeTarget, setMergeTarget] = useState("");
  const [mergeBusy, setMergeBusy] = useState(false);
  // Player repair: episodes already saved with a player that has no video id.
  const [repairBusy, setRepairBusy] = useState(false);
  const [repairScan, setRepairScan] = useState(null); // { count, broken: [...] }
  const [repairResult, setRepairResult] = useState(null);
  const [epShowPasteHtml, setEpShowPasteHtml] = useState(false);
  const [epPasteHtml, setEpPasteHtml] = useState("");

  const [movieAnimexinUrl, setMovieAnimexinUrl] = useState("");
  const [movieAnimexinBusy, setMovieAnimexinBusy] = useState(false);
  const [movieAnimexinMirrors, setMovieAnimexinMirrors] = useState([]);
  const [movieShowAllMirrors, setMovieShowAllMirrors] = useState(false);
  const [movieAnimexinStatus, setMovieAnimexinStatus] = useState(null);
  const [movieShowPasteHtml, setMovieShowPasteHtml] = useState(false);
  const [moviePasteHtml, setMoviePasteHtml] = useState("");

  // Multi-Part Movie states (split oversized feature films into Part 1, Part 2, Part 3... across any platform)
  const createDefaultMovieParts = (part1Servers = null) => [
    {
      number: 1,
      title: "Part 1",
      servers:
        Array.isArray(part1Servers) && part1Servers.length > 0
          ? part1Servers.map((s) => ({ ...s }))
          : [{ name: "Dailymotion (Fast HD)", embedUrl: "", type: "embed" }],
      downloadServers: [],
    },
    {
      number: 2,
      title: "Part 2",
      servers: [{ name: "Dailymotion (Fast HD)", embedUrl: "", type: "embed" }],
      downloadServers: [],
    },
  ];
  const [moviePartMode, setMoviePartMode] = useState("single"); // "single" | "multipart"
  const [movieParts, setMovieParts] = useState(() => createDefaultMovieParts());
  const [activeMoviePartIndex, setActiveMoviePartIndex] = useState(0);

  // Site settings states (full white-label customization across the entire site)
  const [siteSettings, setSiteSettings] = useState({
    siteName: "Anime Donghuo",
    siteTagline: "Original Streaming",
    siteUrl: "https://app.animedonghua.nx.kg",
    description: "",
    footerDescription: "",
    copyrightText: "© {year} {siteName}. All rights reserved.",
    footerSubtext: "Cinematic Donghua Streaming • Mobile First • Ultra HD Quality",
    contactEmail: "contact@animedonghua.nx.kg",
    telegramChannelUrl: "https://t.me/AnimeDonghuo",
    telegramBotUrl: "",
    telegramButtonLabel: "Join Official Telegram",
    telegramCardTitle: "{siteName} Telegram",
    telegramAnnouncementFooter: "Stream original Donghua in Ultra HD on {siteName}!",
    apkDownloadUrl: "/download",
    apkFileUrl: "",
    apkButtonLabel: "⬇ Download Android APK",
    antiInspectEnabled: true,
    hasPublishKey: false,
    publishApiKey: "",
    publishKeySource: "none",
  });
  const [showPublishKey, setShowPublishKey] = useState(false);
  const [customPublishKeyInput, setCustomPublishKeyInput] = useState("");
  const [publishKeyBusy, setPublishKeyBusy] = useState(false);

  // Live site URL used in the announcement preview (mirrors the backend logic)
  const previewSiteUrl = (siteSettings.siteUrl || "https://app.animedonghua.nx.kg").replace(/\/+$/, "");

  const notify = (text, type = "info") => {
    setMessage({ text, type });
    setTimeout(() => setMessage({ text: "", type: "" }), 6000);
  };

  // While a check is running, re-read the pool by itself so the rows and the
  // counters update on their own — the panel must never look frozen. This is the
  // behaviour the link checker already has.
  const runActive = dmBusy || dmStatus?.run?.phase === "running";
  useEffect(() => {
    if (!runActive) return undefined;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      try {
        const res = await fetch("/api/admin/proxies", { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (!cancelled && Array.isArray(data.proxies)) {
            setDmStatus((prev) => ({ ...(prev || {}), ...data }));
          }
        }
      } catch {
        // a failed poll is harmless; the next one retries
      }
    };
    const id = setInterval(tick, 4000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [runActive]);

  /**
   * A check keeps its progress in the database. When the panel opens (or the page
   * was reloaded, or a request was killed), the last run is shown instead of a
   * blank box — so "nothing shows" cannot happen again.
   */
  useEffect(() => {
    const run = dmStatus?.run;
    if (!run || dmBusy) return;
    if (dmProgress && dmProgress.total) return;
    if (!run.total) return;
    const checked = run.kind === "check_file" ? Number(run.nextIndex) || 0 : Number(run.checkedSoFar) || 0;
    setDmProgress({
      checked,
      total: Number(run.total) || 0,
      saved: Number(run.online) || 0,
      failed: Math.max(0, (Number(run.total) || 0) - (Number(run.online) || 0)),
      added: 0,
      done: Boolean(run.done),
      error: run.phase === "timeout" ? "the last part was stopped by its deadline" : "",
    });
  }, [dmStatus?.run, dmBusy, dmProgress]);

  // Load all initial admin data
  async function loadData() {
    try {
      const [rStats, rSeries, rTg, rSite, rDm, rComments, rReports] = await Promise.all([
        fetch("/api/admin/stats"),
        fetch("/api/admin/series"),
        fetch("/api/admin/telegram"),
        fetch("/api/admin/settings"),
        fetch("/api/admin/proxies"),
        fetch("/api/comments?all=1"),
        fetch("/api/admin/reports?status=" + (reportFilter || "open")),
      ]);

      if (rSite.ok) {
        const loaded = await rSite.json();
        setSiteSettings((prev) => ({ ...prev, ...loaded }));
      }

      if (rSeries.status === 401) {
        setLogged(false);
        return;
      }

      setLogged(true);

      if (rStats.ok) setStats(await rStats.json());
      if (rSeries.ok) {
        const rows = await rSeries.json();
        setSeriesList(rows);
        if (rows.length > 0 && !selectedSeriesSlug) {
          setSelectedSeriesSlug(rows[0].slug);
        }
      }
      if (rTg.ok) {
        const tgData = await rTg.json();
        setTgConfig(tgData);
        setTgChannelId(tgData.channelId || "");
        setTgAutoAnnounce(tgData.autoAnnounce !== false);
        setTgDefaultSub(tgData.defaultSubtitle || "English");
        setTgApkUrl(tgData.apkUrl || "");
      }
      if (rDm.ok) setDmStatus(await rDm.json());
      if (rComments && rComments.ok) {
        const cData = await rComments.json();
        setAdminComments(Array.isArray(cData?.comments) ? cData.comments : []);
      }
      if (rReports && rReports.ok) {
        const repData = await rReports.json();
        setReports(Array.isArray(repData?.reports) ? repData.reports : []);
        if (repData?.counts) setReportCounts(repData.counts);
      }
    } catch (e) {
      console.error("Data load error:", e);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  // Visitor stream reports (from the ⚠️ Report button in the player)
  async function loadReports(status = reportFilter) {
    try {
      const res = await fetch(`/api/admin/reports?status=${status}`);
      if (!res.ok) return;
      const data = await res.json();
      setReports(Array.isArray(data?.reports) ? data.reports : []);
      if (data?.counts) setReportCounts(data.counts);
    } catch (e) {
      console.error("Reports load error:", e);
    }
  }

  async function handleReportStatus(id, status) {
    setReportBusyId(id);
    try {
      const res = await fetch("/api/admin/reports", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.error || "Could not update the report", "error");
        return;
      }
      notify(status === "fixed" ? "Marked as fixed ✅" : status === "dismissed" ? "Report dismissed" : "Report re-opened", "success");
      await loadReports();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setReportBusyId(null);
    }
  }

  async function handleDeleteReport(id) {
    setReportBusyId(id);
    try {
      const res = await fetch(`/api/admin/reports?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        notify(data.error || "Could not delete the report", "error");
        return;
      }
      setReports((prev) => prev.filter((r) => r._id !== id));
      notify("Report deleted", "success");
      await loadReports();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setReportBusyId(null);
    }
  }

  // Auth functions
  async function handleLogin(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      setBusy(false);
      if (res.ok) {
        setPassword("");
        setLogged(true);
        notify(`Welcome to ${siteSettings.siteName || "Admin"} Dashboard!`, "success");
        await loadData();
      } else {
        notify(data.error || "Login failed", "error");
      }
    } catch (e) {
      setBusy(false);
      notify(e.message, "error");
    }
  }

  async function handleLogout() {
    await fetch("/api/admin/logout", { method: "POST" });
    setLogged(false);
    notify("Logged out successfully");
  }

  // Content form actions
  function handleTitleChange(val) {
    setForm((prev) => {
      const updated = { ...prev, title: val };
      if (!isEditing) {
        updated.slug = slugify(val);
      }
      return updated;
    });
  }

  function startEdit(item) {
    const isItemMovie = item.contentType === "movie" || item.type === "Movie";
    const existingEps = Array.isArray(item.episodes)
      ? [...item.episodes].sort((a, b) => Number(a.number || 0) - Number(b.number || 0))
      : [];
    const isItemMultiPartMovie = isItemMovie && existingEps.length > 1;

    setIsEditing(true);
    setEditingOriginalSlug(item.slug || "");
    setMovieAnimexinUrl("");
    setMovieAnimexinMirrors([]);
    setMovieShowAllMirrors(false);
    setMovieAnimexinStatus(null);
    setMovieShowPasteHtml(false);
    setMoviePasteHtml("");

    if (isItemMultiPartMovie) {
      setMoviePartMode("multipart");
      setMovieParts(
        existingEps.map((ep, idx) => ({
          ...ep,
          number: Number(ep.number || idx + 1),
          title: ep.title || `Part ${Number(ep.number || idx + 1)}`,
          servers:
            Array.isArray(ep.servers) && ep.servers.length > 0
              ? ep.servers.map((s) => ({ ...s }))
              : [{ name: "Dailymotion (Fast HD)", embedUrl: "", type: "embed" }],
          downloadServers: Array.isArray(ep.downloadServers)
            ? ep.downloadServers.map((d) => ({ ...d }))
            : [],
        }))
      );
      setActiveMoviePartIndex(0);
    } else {
      setMoviePartMode("single");
      setMovieParts(createDefaultMovieParts(item.streamingServers));
      setActiveMoviePartIndex(0);
    }

    setForm({
      ...BLANK_FORM,
      ...item,
      contentType: isItemMovie ? "movie" : "series",
      type: isItemMovie ? "Movie" : item.type || "3D Donghua",
      streamingServers: item.streamingServers?.length ? item.streamingServers : BLANK_FORM.streamingServers,
      downloadServers: Array.isArray(item.downloadServers) ? item.downloadServers : [],
      announceTelegram: false,
    });
    setGenreInput((item.genres || []).join(", "));
    setActiveTab("add");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function resetForm() {
    setIsEditing(false);
    setEditingOriginalSlug("");
    setForm(BLANK_FORM);
    setMoviePartMode("single");
    setMovieParts(createDefaultMovieParts());
    setActiveMoviePartIndex(0);
    setMovieAnimexinUrl("");
    setMovieAnimexinMirrors([]);
    setMovieAnimexinStatus(null);
    setGenreInput("Action, Cultivation, Fantasy");
  }

  function handleSwitchMoviePartMode(nextMode) {
    if (nextMode === moviePartMode) return;
    if (nextMode === "multipart") {
      setMovieParts((prev) => {
        if (Array.isArray(prev) && prev.length >= 2) {
          const p0HasFilled = (prev[0]?.servers || []).some((s) => String(s?.embedUrl || "").trim());
          const singleFilled = cleanServers(form.streamingServers);
          if (!p0HasFilled && singleFilled.length > 0) {
            const copy = prev.map((p) => ({ ...p }));
            copy[0] = {
              ...copy[0],
              servers: singleFilled.map((s) => ({ ...s })),
            };
            return copy;
          }
          return prev;
        }
        return createDefaultMovieParts(form.streamingServers);
      });
      setActiveMoviePartIndex(0);
    } else {
      // Switching back to single full movie: copy Part 1 servers into streamingServers if empty
      const p1Filled = cleanServers(movieParts?.[0]?.servers);
      const curSingleFilled = cleanServers(form.streamingServers);
      if (curSingleFilled.length === 0 && p1Filled.length > 0) {
        setForm((p) => ({
          ...p,
          streamingServers: p1Filled.map((s) => ({ ...s })),
        }));
      }
    }
    setMoviePartMode(nextMode);
  }

  function handleAddMoviePart() {
    setMovieParts((prev) => {
      const maxNum = prev.reduce((m, p) => Math.max(m, Number(p?.number || 0)), 0);
      const nextNum = maxNum + 1;
      const nextList = [
        ...prev,
        {
          number: nextNum,
          title: `Part ${nextNum}`,
          servers: [{ name: "Dailymotion (Fast HD)", embedUrl: "", type: "embed" }],
          downloadServers: [],
        },
      ];
      setActiveMoviePartIndex(nextList.length - 1);
      return nextList;
    });
    setMovieAnimexinUrl("");
    setMovieAnimexinMirrors([]);
    setMovieAnimexinStatus(null);
  }

  function handleRemoveMoviePart(idxToRemove) {
    setMovieParts((prev) => {
      if (prev.length <= 2) return prev;
      const filtered = prev
        .filter((_, idx) => idx !== idxToRemove)
        .map((part, idx) => {
          const newNum = idx + 1;
          const wasDefaultTitle = !part.title || /^Part\s+\d+$/i.test(part.title.trim());
          return {
            ...part,
            number: newNum,
            title: wasDefaultTitle ? `Part ${newNum}` : part.title,
          };
        });
      setActiveMoviePartIndex((cur) => Math.min(cur, filtered.length - 1));
      return filtered;
    });
  }

  // Drop placeholder player/download rows that are still empty so a series or
  // movie can be saved first and players added later without errors.
  // Keep any row that actually has a URL (an empty label must never delete a real
  // link) and drop duplicates, so no fake/duplicated player or download survives.
  const cleanServers = (list) => {
    const seen = new Set();
    const out = [];
    (Array.isArray(list) ? list : []).forEach((raw, idx) => {
      const embedUrl = String(raw?.embedUrl || "").trim();
      if (!embedUrl) return;
      const key = embedUrl.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ ...raw, embedUrl, name: String(raw?.name || "").trim() || `Server ${idx + 1}` });
    });
    return out;
  };

  const cleanDownloads = (list) => {
    const seen = new Set();
    const out = [];
    (Array.isArray(list) ? list : []).forEach((raw) => {
      const url = String(raw?.url || "").trim();
      if (!url) return;
      const key = url.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ ...raw, url, name: String(raw?.name || "").trim() || "Download" });
    });
    return out;
  };

  // Strip `episodes` on series metadata edits unless explicitly requested,
  // because `PUT /api/admin/series` should update series metadata without
  // re-instantiating Mongoose subdocuments and resetting `addedAt: Date.now()`
  // on every older episode (which turned Ep 1..N into identical timestamps!).
  async function handleSaveContent(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const genres = genreInput.split(",").map((g) => g.trim()).filter(Boolean);
      const isMovieForm = form.contentType === "movie" || form.type === "Movie";
      const isMultiPartMovieSave = isMovieForm && moviePartMode === "multipart";

      const { episodes: _omitEpisodesOnEdit, ...formWithoutEpisodes } = form;
      const baseForm = isEditing || isMovieForm ? formWithoutEpisodes : form;

      let finalStreamingServers = cleanServers(form.streamingServers);
      let finalMovieEpisodesPayload = undefined;

      if (isMovieForm) {
        if (isMultiPartMovieSave) {
          const normalizedParts = movieParts.map((part, idx) => {
            const num = Number(part?.number || idx + 1);
            return {
              ...(part || {}),
              number: num,
              season: 1,
              title: String(part?.title || "").trim() || `Part ${num}`,
              subtitle: form.subtitle || "English",
              quality: form.quality || "4K",
              servers: cleanServers(part?.servers),
              downloadServers: cleanDownloads(part?.downloadServers),
            };
          });
          finalMovieEpisodesPayload = normalizedParts;
          // Mirror Part 1's servers into `streamingServers` for seamless compatibility
          finalStreamingServers = normalizedParts[0]?.servers || [];
        } else {
          // Single Full Movie mode: clear any old multi-part `episodes` array so it plays as 1 film
          finalMovieEpisodesPayload = [];
        }
      }

      const payload = {
        ...baseForm,
        contentType: isMovieForm ? "movie" : "series",
        type: isMovieForm ? "Movie" : (form.type && form.type !== "Movie" ? form.type : "3D Donghua"),
        genres,
        slug: slugify(form.slug || form.title),
        ...(isEditing && editingOriginalSlug ? { originalSlug: editingOriginalSlug } : {}),
        streamingServers: finalStreamingServers,
        downloadServers: cleanDownloads(form.downloadServers),
        ...(finalMovieEpisodesPayload !== undefined ? { episodes: finalMovieEpisodesPayload } : {}),
      };

      const method = isEditing ? "PUT" : "POST";
      const res = await fetch("/api/admin/series", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      setBusy(false);

      if (!res.ok) throw new Error(data.error || "Failed to save content");

      notify(isEditing ? "Content updated successfully!" : "Content created successfully!", "success");
      resetForm();
      await loadData();
      setActiveTab("content");
    } catch (err) {
      setBusy(false);
      notify(err.message, "error");
    }
  }

  async function handleDelete(slug, title) {
    try {
      const res = await fetch("/api/admin/series", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Delete failed");
      setConfirmDeleteSlug(null);
      notify(`"${title}" was deleted.`, "success");
      await loadData();
    } catch (e) {
      notify(e.message, "error");
    }
  }

  /** Removes empty placeholder / duplicate download rows from the whole database. */
  async function handleCleanDownloads() {
    setMergeBusy(true);
    try {
      const res = await fetch("/api/admin/series/clean-downloads", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Cleanup failed");
      notify(data.message || "Download links cleaned", "success");
      await loadData();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setMergeBusy(false);
    }
  }

  /**
   * Finds every stored player whose address has no video id (the "half URL"
   * rows). Nothing is written here — it is a list the admin can act on.
   */
  async function handleRepairScan() {
    setRepairBusy(true);
    setRepairResult(null);
    try {
      const res = await fetch("/api/admin/repair-players", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "scan" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not check the players");
      setRepairScan({ count: data.count || 0, broken: data.broken || [] });
      notify(
        data.count
          ? `${data.count} stored player(s) have no video id. Press Repair to re-read their pages.`
          : "Every stored player has a video id. Nothing to repair.",
        data.count ? "info" : "success"
      );
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setRepairBusy(false);
    }
  }

  /**
   * Re-reads the page each broken episode came from and, when the id can be known
   * for certain, saves it. A page with several possible players is reported
   * instead of guessed, so a wrong episode can never be attached.
   */
  async function handleRepairRun() {
    const broken = repairScan?.broken || [];
    if (!broken.length) {
      notify("Press Scan first — there is nothing to repair yet.", "error");
      return;
    }
    setRepairBusy(true);
    try {
      const items = broken.map((row) => ({
        slug: row.slug,
        episodeNumber: row.episodeNumber,
      }));
      const res = await fetch("/api/admin/repair-players", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "repair", items }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Repair failed");
      setRepairResult(data);
      notify(data.message || "Repair finished", data.repaired > 0 ? "success" : "info");
      await loadData();
      // Rescan so the list only shows what is still broken.
      await handleRepairScan();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setRepairBusy(false);
    }
  }

  /** Merges a duplicate series into another one (episodes + players de-duplicated). */
  async function handleMergeSeries() {
    if (!mergeSource || !mergeTarget) {
      notify("Pick the series to merge and the series to keep.", "error");
      return;
    }
    if (mergeSource === mergeTarget) {
      notify("Pick two different series.", "error");
      return;
    }
    setMergeBusy(true);
    try {
      const res = await fetch("/api/admin/series/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceSlug: mergeSource, targetSlug: mergeTarget, deleteSource: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Merge failed");
      notify(
        `Merged into "${data.targetTitle}" — ${data.moved} moved, ${data.merged} combined, ${data.totalEpisodes} episode(s) now.`,
        "success"
      );
      setMergeSource("");
      setMergeTarget("");
      setMergeOpen(false);
      await loadData();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setMergeBusy(false);
    }
  }

  /** Clears the poster and/or banner of a series straight from the list. */
  async function handleClearImage(slug, field, label) {
    try {
      const res = await fetch("/api/admin/series", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, [field]: "" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not remove the image");
      notify(`${label} removed`, "success");
      await loadData();
    } catch (e) {
      notify(e.message, "error");
    }
  }

  /** Deletes the Telegram channel post(s) for a series / episode. */
  async function handleDeleteChannelPost({ slug, episodeNumber, all, label }) {
    try {
      const res = await fetch("/api/admin/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_post", seriesSlug: slug, episodeNumber, all }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not delete the post");
      notify(
        data.deletedCount
          ? `${label}: deleted ${data.deletedCount} channel post(s)`
          : `${label}: no channel post was stored`,
        data.deletedCount ? "success" : "info"
      );
      await loadData();
    } catch (e) {
      notify(e.message, "error");
    }
  }

  async function handleTogglePatch(slug, field, value) {
    try {
      const res = await fetch("/api/admin/series", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, [field]: value }),
      });
      if (res.ok) {
        await loadData();
        notify(`Updated ${field}`, "success");
      }
    } catch (e) {
      notify(e.message, "error");
    }
  }

  // Metadata Import (Fast parallel race: Browser-direct Jikan + Multi-source Server API)
  async function fetchMalClientSide(q) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    try {
      // Do NOT pass `&sfw=true` — Jikan's sfw filter hides Chinese Donghua ONAs whose age rating is pending/null!
      const malIdMatch = String(q).match(/myanimelist\.net\/anime\/(\d+)/i);
      const endpoint = malIdMatch
        ? `https://api.jikan.moe/v4/anime/${malIdMatch[1]}/full`
        : `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(q)}&limit=12`;
      const res = await fetch(endpoint, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return null;
      const data = await res.json();
      const rawItems = malIdMatch
        ? data?.data
          ? [data.data]
          : []
        : Array.isArray(data?.data)
        ? data.data
        : [];
      if (rawItems.length === 0) return null;

      return rawItems.map((item) => {
        const eng =
          item.title_english ||
          (Array.isArray(item.titles) ? item.titles.find((t) => t.type === "English")?.title : "") ||
          item.title ||
          "Untitled";
        const alt =
          (item.title && item.title !== eng ? item.title : "") ||
          item.title_japanese ||
          "";
        const isMovie = String(item.type || "").toLowerCase() === "movie";
        const year =
          item.year ||
          (item.aired?.from ? new Date(item.aired.from).getFullYear() : new Date().getFullYear());
        const genres = [
          ...(item.genres || []).map((g) => g?.name),
          ...(item.explicit_genres || []).map((g) => g?.name),
          ...(item.themes || []).map((t) => t?.name),
          ...(item.demographics || []).map((d) => d?.name),
        ].filter(Boolean);
        return {
          source: "MyAnimeList",
          sourceId: item.mal_id,
          title: eng,
          altTitle: alt !== eng ? alt : "",
          synopsis: String(item.synopsis || "")
            .replace(/\[Written by MAL Rewrite\]/gi, "")
            .trim(),
          cover:
            item.images?.webp?.large_image_url ||
            item.images?.jpg?.large_image_url ||
            item.images?.jpg?.image_url ||
            "",
          banner:
            item.trailer?.images?.maximum_image_url ||
            item.images?.webp?.large_image_url ||
            item.images?.jpg?.large_image_url ||
            "",
          genres: genres.length ? Array.from(new Set(genres)).slice(0, 7) : ["Action", "Adventure", "Fantasy"],
          releaseYear: year,
          rating: item.score ? Number(item.score).toFixed(1) : "9.0",
          studio: item.studios?.[0]?.name || item.producers?.[0]?.name || "",
          contentType: isMovie ? "movie" : "series",
          type: isMovie ? "Movie" : "3D Donghua",
          status:
            item.status === "Finished Airing"
              ? "Completed"
              : item.status === "Not yet aired"
              ? "Upcoming"
              : "Ongoing",
          episodesCount: item.episodes || 0,
        };
      });
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function handleImportSearch(e) {
    e.preventDefault();
    const q = importQuery.trim();
    if (!q) return;
    setImportLoading(true);
    try {
      // Run browser-direct Jikan AND our parallel server endpoint at the EXACT SAME TIME
      // so MyAnimeList never stalls on a 5-second timeout and merges MAL direct autocomplete + pinyin aliases!
      const serverPromise = fetch(
        `/api/admin/import?provider=${encodeURIComponent(importProvider)}&q=${encodeURIComponent(q)}`
      ).then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) }));

      if (importProvider === "mal") {
        const [directResults, serverRes] = await Promise.all([
          fetchMalClientSide(q),
          serverPromise.catch(() => ({ ok: false, data: {} })),
        ]);
        const serverResults = Array.isArray(serverRes?.data?.results) ? serverRes.data.results : [];
        const combined = [];
        const seenIds = new Set();
        for (const item of [...(directResults || []), ...serverResults]) {
          if (!item) continue;
          const k = `${item.source || "MAL"}::${item.sourceId || item.title}`;
          if (seenIds.has(k)) continue;
          seenIds.add(k);
          combined.push(item);
        }
        setImportLoading(false);
        setImportResults(combined);
        if (!combined.length) {
          notify("No MyAnimeList entry found — try 'All Sources' to search AniList, Kitsu, Shikimori & Bangumi together!", "info");
        }
        return;
      }

      const { ok, data } = await serverPromise;
      setImportLoading(false);
      if (ok) {
        setImportResults(data.results || []);
        if (!data.results?.length) notify("No anime or Donghua found matching your query.", "info");
      } else {
        notify(data.error || "Import search failed", "error");
      }
    } catch (e) {
      setImportLoading(false);
      notify(e.message, "error");
    }
  }

  function applyImportResult(item) {
    // Parse clean genres (e.g. Action, Adventure, Cultivation, Fantasy, Martial Arts)
    const importedGenres = Array.isArray(item.genres)
      ? item.genres.map((g) => String(g || "").trim()).filter(Boolean)
      : typeof item.genres === "string"
      ? item.genres
          .split(",")
          .map((g) => g.trim())
          .filter(Boolean)
      : [];

    // Detect season number from title if present (e.g. "Battle Through the Heavens Season 5" -> 5)
    const seasonMatch = String(item.title || "").match(/\b(?:season|part|cour)\s*(\d+)\b/i);
    const detectedSeasons = seasonMatch ? Math.max(1, Number(seasonMatch[1])) : null;

    const parsedScore = Number(item.rating);
    const cleanRating =
      Number.isFinite(parsedScore) && parsedScore > 0
        ? parsedScore.toFixed(1)
        : String(item.rating || "").trim();

    setForm((prev) => {
      // Preserve "movie" selection ONLY if the imported item itself is a Movie, OR if creating
      // a brand-new standalone movie and the admin explicitly selected Movie beforehand.
      const itemIsMovie = item.contentType === "movie" || String(item.type || "").toLowerCase() === "movie";
      const keepMovie = itemIsMovie || (!isEditing && prev.contentType === "movie");
      const nextGenres = importedGenres.length > 0 ? importedGenres : prev.genres;

      return {
        ...prev,
        title: item.title || prev.title,
        altTitle: item.altTitle !== undefined && item.altTitle !== "" ? item.altTitle : prev.altTitle,
        slug: isEditing ? prev.slug : slugify(item.title || prev.title),
        synopsis: item.synopsis || prev.synopsis,
        cover: item.cover || prev.cover,
        banner: item.banner || item.cover || prev.banner,
        genres: nextGenres,
        releaseYear: Number(item.releaseYear) || prev.releaseYear,
        studio: item.studio || prev.studio,
        rating: cleanRating || prev.rating,
        totalSeasons: detectedSeasons || Number(item.totalSeasons) || prev.totalSeasons || 1,
        contentType: keepMovie ? "movie" : "series",
        type: keepMovie ? "Movie" : item.type || prev.type || "3D Donghua",
        status: keepMovie ? "Completed" : item.status || prev.status,
      };
    });

    // Always update the visible Genres / Categories input (`Action, Adventure, ...`) immediately!
    if (importedGenres.length > 0) {
      setGenreInput(importedGenres.join(", "));
    }

    setImportResults([]);
    notify(
      `Imported "${item.title}" from ${item.source || "Database"} — Rating ★ ${
        cleanRating || "9.0"
      } & Categories (${(importedGenres.length ? importedGenres : form.genres).join(", ")}) applied!`,
      "success"
    );
  }

  // Episode management
  const selectedSeries = seriesList.find((s) => s.slug === selectedSeriesSlug);

  function startAddEpisode() {
    setEditingEpIndex(-1);
    setEpAnimexinUrl("");
    setEpAnimexinMirrors([]);
    setEpShowAllMirrors(false);
    setEpAnimexinStatus(null);
    setEpShowPasteHtml(false);
    setEpPasteHtml("");
    const maxExistingEpNum = (selectedSeries?.episodes || []).reduce(
      (max, e) => Math.max(max, Number(e?.number || 0)),
      0
    );
    const nextEpNum = maxExistingEpNum + 1;
    setCurrentEpisodeForm({
      ...BLANK_EPISODE,
      number: nextEpNum,
      season: selectedSeries?.totalSeasons || 1,
      title: `Episode ${nextEpNum}`,
      subtitle: selectedSeries?.subtitle || "English",
      quality: selectedSeries?.quality || "1080p",
      servers: [{ name: "Dailymotion (Fast HD)", embedUrl: "", type: "embed" }],
      downloadServers: [],
      announce: tgAutoAnnounce,
    });
  }

  function startEditEpisode(ep, idx) {
    setEditingEpIndex(idx);
    const { timestampMs, customLabel } = resolveEpisodeReleaseInfo(ep);
    setCurrentEpisodeForm({
      ...BLANK_EPISODE,
      ...ep,
      // Show custom label only if admin intentionally entered non-date text;
      // otherwise prefill `releaseDate` with the episode's real timestamp so
      // you can inspect or edit the exact release date/time anytime!
      releasedAt: customLabel || "",
      releaseDate: timestampMs ? toDatetimeLocalValue(timestampMs) : "",
      servers: ep.servers?.length ? ep.servers : BLANK_EPISODE.servers,
      downloadServers: Array.isArray(ep.downloadServers) ? ep.downloadServers : [],
      announce: false,
    });
  }

  // ==========================================================================
  // ANIME4I IMPORT (separate source, separate endpoint, separate readers)
  // ==========================================================================

  /** Reads the Anime4i series page and lists the units it really publishes. */
  async function handleA4iScan() {
    if (!a4iUrl.trim() && !a4iPasteHtml.trim()) {
      notify("Paste the Anime4i series page link first.", "error");
      return;
    }
    setA4iBusy(true);
    setA4iReport(null);
    setA4iInfo(null);
    setA4iUnits([]);
    notify("Reading the Anime4i series page…", "info");
    try {
      const res = await fetch("/api/admin/anime4i", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "scan",
          url: a4iUrl.trim(),
          html: a4iPasteHtml.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not read that series page");

      setA4iInfo(data);
      setA4iMeta(data.metadata || null);
      setA4iSelectedSlug(data.seriesSlug || "");
      setA4iUnits(
        (data.units || []).map((u) => ({
          ...u,
          include: !u.exists,
          action: u.exists ? "skip" : "create",
        }))
      );
      notify(
        `Found ${data.pages || 0} page(s) covering ${data.coveredEpisodes || 0} episode(s)${data.blocks ? ` · ${data.blocks} grouped` : ""}`,
        "success"
      );
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setA4iBusy(false);
    }
  }

  function toggleA4iUnit(idx) {
    setA4iUnits((prev) =>
      prev.map((u, i) => {
        if (i !== idx) return u;
        const include = !u.include;
        return { ...u, include, action: include ? (u.exists ? "merge" : "create") : "skip" };
      })
    );
  }

  function setA4iAction(idx, action) {
    setA4iUnits((prev) =>
      prev.map((u, i) => (i === idx ? { ...u, action, include: action !== "skip" } : u))
    );
  }

  /** Scrapes the selected units and writes them (one entry per real page). */
  async function handleA4iPublish() {
    const chosen = a4iUnits.filter((u) => u.include && u.action !== "skip");
    if (!chosen.length) {
      notify("Tick at least one episode group to import.", "error");
      return;
    }
    setA4iBusy(true);
    setA4iReport(null);
    notify(`Reading players from ${chosen.length} page(s)…`, "info");

    const seriesTitle = a4iInfo?.seriesTitle || a4iMeta?.title || "";
    const targetSlug = a4iSelectedSlug || a4iInfo?.seriesSlug || "";
    const items = [];
    const failures = [];

    try {
      // ONE request reads every chosen page (the server fetches them one after
      // another internally), so a 20-entry run is a single round-trip instead of
      // 20. That is what makes this as quick as the AnimeXin batch.
      notify(`Reading players from ${chosen.length} page(s)…`, "info");
      const readRes = await fetch("/api/admin/anime4i", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "unit", urls: chosen.map((u) => u.url) }),
      });
      const readData = await readRes.json().catch(() => ({}));
      if (!readRes.ok) throw new Error(readData.error || "Could not read those pages");

      const byUrl = new Map((readData.results || []).map((r) => [r.url, r]));
      for (const unit of chosen) {
        const row = byUrl.get(unit.url);
        if (!row || !row.ok || !Array.isArray(row.servers) || !row.servers.length) {
          failures.push({ label: unit.label, error: row?.error || "no player found" });
          continue;
        }
        items.push({
          url: unit.url,
          label: row.label || unit.label,
          number: unit.number,
          start: unit.start,
          end: unit.end,
          isBlock: Boolean(unit.isBlock),
          action: unit.action,
          seriesTitle,
          targetSlug,
          servers: row.servers,
          downloadServers: [],
          quality: "1080p",
          subtitle: "English",
        });
      }

      if (!items.length) {
        setA4iBusy(false);
        notify(
          failures[0]?.error || "No player could be read from those pages.",
          "error"
        );
        setA4iReport({ created: 0, skipped: 0, failed: failures.length, results: failures });
        return;
      }

      const res = await fetch("/api/admin/anime4i", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "import",
          items,
          metadata: a4iMeta || null,
          autoMetadata: a4iAutoMeta,
          hideFromLatest: !a4iShowInLatest,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Import failed");

      const report = {
        created: Number(data.created) || 0,
        skipped: Number(data.skipped) || 0,
        failed: (Number(data.failed) || 0) + failures.length,
        cleanupNote: data.cleanupNote || "",
        results: [...(data.results || []), ...failures.map((f) => ({ ok: false, ...f }))],
      };
      setA4iReport(report);

      // ---- ONE Telegram post for the whole run (like the AnimeXin range post) ----
      const createdRows = (data.results || []).filter((r) => r.ok && !r.skipped && r.episodeNumber);
      if (a4iAnnounce && createdRows.length) {
        const slug =
          createdRows[0]?.seriesSlug || targetSlug || data.results?.find((r) => r.seriesSlug)?.seriesSlug || "";
        if (a4iOnePost) {
          // A single message listing the real ranges: "1-10, 11-20, 21-30, 31, 43"
          try {
            const res2 = await fetch("/api/admin/anime4i", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                mode: "announce-range",
                slug,
                labels: createdRows.map((r) => r.label || `Episode ${r.episodeNumber}`),
                numbers: createdRows.map((r) => Number(r.episodeNumber)),
              }),
            });
            const ann = await res2.json().catch(() => ({}));
            if (ann?.telegram?.success) {
              notify(`Announced Episodes ${ann.range} in one post.`, "success");
            } else if (ann?.error || ann?.telegram?.error) {
              notify(ann.error || ann.telegram.error, "info");
            }
          } catch {
            // the episodes are already live; only the announcement failed
          }
        } else {
          notify(
            `${createdRows.length} episode post(s) announced — “One post for the range” was off.`,
            "info"
          );
        }
      }

      setA4iUnits((prev) => prev.map((u) => (u.include ? { ...u, exists: true, include: false, action: "skip" } : u)));
      notify(
        `Done — ${report.created} import(s)${report.failed ? `, ${report.failed} failed` : ""}.`,
        report.failed ? "info" : "success"
      );
      await loadData();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setA4iBusy(false);
    }
  }

  /**
   * Cleans posts that an earlier import left with the same episode copied many
   * times. Only duplicates are merged and singles folded into their grouped page
   * — no episode is deleted, no player is dropped, movies are not touched.
   */
  async function handleA4iRepair(target) {
    const scope = target === "all" ? "every series" : "this series";
    if (!window.confirm(`Tidy duplicate episodes in ${scope}? Every player is kept; nothing is deleted.`)) {
      return;
    }
    setA4iRepairBusy(true);
    setA4iRepairNote("");
    try {
      const body =
        target === "all"
          ? { mode: "repair", all: true }
          : { mode: "repair", slug: a4iSelectedSlug || a4iInfo?.seriesSlug || "" };
      if (target !== "all" && !body.slug) {
        throw new Error("Read the series first, then tidy it.");
      }
      const res = await fetch("/api/admin/anime4i", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not tidy the episodes");
      const fixed = Array.isArray(data.fixed) ? data.fixed : [];
      const note = fixed.length
        ? `${fixed.length} series tidied — ${fixed
            .slice(0, 4)
            .map((f) => `${f.title} (${f.before} → ${f.after})`)
            .join(", ")}${fixed.length > 4 ? " …" : ""}`
        : "Nothing to tidy — these posts already match the source.";
      setA4iRepairNote(note);
      notify(note, "success");
      await loadData();
    } catch (e) {
      setA4iRepairNote(e.message);
      notify(e.message, "error");
    } finally {
      setA4iRepairBusy(false);
    }
  }

  /** The API fallback: reads title/poster/blurb straight from a source page. */
  async function searchA4iSourceMetadata() {
    const url = a4iSourceQuery.trim();
    const html = a4iSourceHtml.trim();
    if (!url && !html) {
      notify("Paste the series page link (Anime4i, WeTV, …) first.", "error");
      return;
    }
    setA4iSourceBusy(true);
    setA4iSourceResult(null);
    try {
      const res = await fetch("/api/admin/anime4i", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "source-metadata", url, html }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // The server could not open it: offer the paste route instead of failing.
        setA4iSourceShowPaste(true);
        throw new Error(
          `${data.error || "Could not read that page"}${
            Array.isArray(data.tried) && data.tried.length ? ` (tried: ${data.tried.join(", ")})` : ""
          }`
        );
      }
      const row = (data.results || [])[0];
      if (!row) {
        setA4iSourceShowPaste(true);
        notify("Nothing readable on that page — paste its HTML instead.", "info");
        return;
      }
      setA4iSourceResult({ ...row, units: data.units || [], totals: data.totals || null, via: data.via });
      notify(
        `Read from ${row.provider || row.source}${data.units?.length ? ` · ${data.units.length} episode(s)` : ""}`,
        "success"
      );
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setA4iSourceBusy(false);
    }
  }

  /** Fills the post form with the page's own facts (only empty fields). */
  function applyA4iMetadata(row) {
    if (!row) return;
    setPostForm((prev) => {
      const base = prev || {
        title: "",
        altTitle: "",
        cover: "",
        banner: "",
        synopsis: "",
        type: "3D Donghua",
        status: "Ongoing",
        releaseYear: String(new Date().getFullYear()),
        rating: "",
        quality: "1080p",
        subtitle: "English",
        genres: "",
      };
      return {
        ...base,
        title: base.title || row.title || "",
        altTitle: base.altTitle || row.altTitle || "",
        cover: base.cover || row.cover || "",
        banner: base.banner || row.banner || row.cover || "",
        synopsis: base.synopsis || row.synopsis || "",
        status: row.status || base.status,
        releaseYear: base.releaseYear || (row.releaseYear ? String(row.releaseYear) : ""),
        rating: base.rating || (row.rating ? String(row.rating) : ""),
        studio: base.studio || row.studio || "",
        genres: base.genres || (Array.isArray(row.genres) ? row.genres.join(", ") : ""),
        quality: base.quality || "1080p",
      };
    });
    setA4iMeta((prev) => ({
      ...(prev || {}),
      title: prev?.title || row.title || "",
      altTitle: prev?.altTitle || row.altTitle || "",
      cover: prev?.cover || row.cover || "",
      banner: prev?.banner || row.banner || row.cover || "",
      synopsis: prev?.synopsis || row.synopsis || "",
      genres: (prev?.genres || []).length ? prev.genres : row.genres || [],
      status: prev?.status || row.status || "",
      studio: prev?.studio || row.studio || "",
      releaseYear: prev?.releaseYear || row.releaseYear || null,
      rating: prev?.rating || row.rating || "",
      contentType: row.contentType || prev?.contentType || "series",
    }));
    setPostMakerOpen(true);
    notify(`Filled from ${row.source || "the source page"} — check the fields, then save.`, "success");
  }

  // ---------------- BATCH ANIMEXIN MULTI-POST ----------------
  const BATCH_MAX_LINKS = 5;

  /** Maps a /api/admin/batch-animexin scan response into editable rows. */
  function mapScanRows(dataRows = []) {
    return (dataRows || []).map((r) => ({
      url: r.url,
      ok: r.ok,
      error: r.error || "",
      seriesTitle: r.seriesTitle || "",
      seriesSlug: r.seriesSlug || "",
      seriesExists: Boolean(r.seriesExists),
      episodeNumber: r.episodeNumber || 1,
      title: "",
      season: 1,
      quality: "",
      subtitle: "",
      servers: (r.servers || []).map((sv) => ({
        name: String(sv?.name || "").trim(),
        embedUrl: String(sv?.embedUrl || "").trim(),
        type: sv?.type || "embed",
      })),
      downloadServers: [],
      allMirrors: r.allMirrors || [],
      via: r.via || "",
      targetSlug: "",
      episodeExists: Boolean(r.episodeExists),
      existingEpisode: r.existingEpisode || null,
      // Already in the site? Left completely alone: not ticked, nothing changed.
      action: r.episodeExists ? "skip" : "create",
      include: Boolean(r.ok) && !r.episodeExists,
    }));
  }

  async function handleBatchScan() {
    const urls = batchUrls
      .split(/[\n,\s]+/)
      .map((u) => u.trim())
      .filter((u) => /^https?:\/\//i.test(u) || /animexin\./i.test(u));

    if (!urls.length) {
      notify("Paste one AnimeXin episode link per line first.", "error");
      return;
    }
    if (urls.length > BATCH_MAX_LINKS) {
      notify(
        `A batch takes at most ${BATCH_MAX_LINKS} links — you pasted ${urls.length}. Split the rest into the next batch.`,
        "error"
      );
      return;
    }

    setBatchBusy(true);
    setBatchReport(null);
    notify(`Scanning ${urls.length} AnimeXin link(s)…`, "info");

    try {
      const rows = await fetchScanRows(urls);
      setBatchRows(rows);
      setBatchCursor(0);
      const okCount = rows.filter((r) => r.ok).length;
      notify(`Scanned ${rows.length} link(s) — ${okCount} ready to post.`, okCount ? "success" : "error");
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setBatchBusy(false);
    }
  }

  /**
   * "I pasted 5 links but only got 7 episodes": a pasted episode link only says
   * which SHOW it is. This reads that show's details page and returns its real
   * episode list (with the real URLs, including renamed episodes), so a whole
   * season can be queued from one link.
   */
  async function handleBatchExpand() {
    const urls = batchUrls
      .split(/[\n,\s]+/)
      .map((u) => u.trim())
      .filter((u) => /^https?:\/\//i.test(u) || /animexin\./i.test(u));
    if (!urls.length) {
      notify("Paste at least one episode (or series) link first — any site works.", "error");
      return;
    }
    if (urls.length > BATCH_MAX_LINKS) {
      notify(
        `A batch takes at most ${BATCH_MAX_LINKS} links — you pasted ${urls.length}. Split the rest into the next batch.`,
        "error"
      );
      return;
    }
    setBatchBusy(true);
    setBatchReport(null);
    notify(`Reading the episode list for ${urls.length} link(s)…`, "info");
    try {
      const res = await fetch("/api/admin/batch-animexin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "expand",
          urls,
          from: Number(seriesFrom) || 1,
          to: Number(seriesTo) || 0,
          limit: Number(seriesLimit) || 100,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not read those series pages");

      const queued = [];
      for (const row of data.rows || []) {
        for (const ep of row.episodes || []) {
          queued.push({
            url: ep.url,
            altUrls: ep.altUrls || [],
            seriesNumber: ep.number,
            seriesTitle: row.seriesTitle,
          });
        }
      }
      if (!queued.length) {
        const first = (data.failed || [])[0];
        throw new Error(first?.error || "No episode was found on those pages.");
      }

      // The scan wants a small batch at a time (the container has to fetch each
      // page), so the first slice is scanned now and the rest is reported, ready
      // for the next click.
      const perScan = Number(seriesLimit) > 0 ? Math.min(queued.length, 25) : queued.length;
      const slice = queued.slice(0, perScan);
      const rows = await fetchScanRows(
        slice.map((q) => ({ url: q.url, number: q.seriesNumber, altUrls: q.altUrls }))
      );
      setBatchRows(rows);
      setBatchCursor(0);
      setSeriesInfo({
        seriesTitle: data.rows?.[0]?.seriesTitle || "",
        totalEpisodes: data.totalEpisodes || queued.length,
        queued: queued.length,
        scanned: slice.length,
        remaining: Math.max(0, queued.length - slice.length),
        seriesUrl: data.rows?.[0]?.seriesUrl || "",
      });
      notify(
        `Found ${queued.length} episode(s)${data.totalEpisodes > queued.length ? "" : ""} — ${rows.filter((r) => r.ok).length} ready to post now${
          queued.length > slice.length ? `, ${queued.length - slice.length} still queued for the next scan.` : "."
        }`,
        "success"
      );
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setBatchBusy(false);
    }
  }

  /** Fetches player links for a list of episode URLs and returns editable rows. */
  async function fetchScanRows(urls) {
    // Items may be plain URLs or { url, number, altUrls } when a whole show was
    // expanded — the route accepts both.
    const res = await fetch("/api/admin/batch-animexin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "scan", urls }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Scan failed");
    return mapScanRows(data.rows || []);
  }

  // ---------------- MASS BATCH (one series/details page, with a range) ----------------
  async function handleSeriesScan() {
    if (!seriesUrl.trim()) {
      notify("Paste the series (details) page URL — any site works.", "error");
      return;
    }
    setBatchBusy(true);
    setBatchReport(null);
    setSeriesInfo(null);
    setSeriesEpisodes([]);
    setSeriesTarget(null);
    setSeriesTargetMatches([]);
    setPostMakerOpen(false);
    notify("Reading the series page…", "info");

    try {
      const res = await fetch("/api/admin/batch-animexin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "series-scan",
          url: seriesUrl.trim(),
          from: Number(seriesFrom) || 1,
          to: Number(seriesTo) || 0,
          limit: Number(seriesLimit) || 100,
          only: seriesOnly.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const dbg = data?.debug;
        const extra = dbg && !dbg.pageOpened ? " (the series page could not be opened)" : "";
        throw new Error(`${data.error || "Could not read that series page"}${extra}`);
      }

      setSeriesInfo(data);
      setSeriesEpisodes(
        (data.episodes || []).map((ep) => ({
          ...ep,
          // Existing episodes start unticked so a mass run never duplicates them.
          include: !ep.episodeExists,
        }))
      );
      setSeriesTargetQuery(data.seriesTitle || "");
      notify(
        `Found ${data.episodes?.length || 0} episode(s) in range${data.seriesExists ? " · series exists" : " · series will be created"}`,
        "success"
      );
      // Show the matching posts straight away so the admin only has to click one.
      if (data.seriesTitle) findSeriesPosts(data.seriesTitle);
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setBatchBusy(false);
    }
  }

  function toggleSeriesEpisode(index) {
    setSeriesEpisodes((prev) =>
      prev.map((ep, i) => (i === index ? { ...ep, include: !ep.include } : ep))
    );
  }

  async function handleSeriesPublish() {
    // Episodes that already exist are never sent to the importer at all.
    const chosen = seriesEpisodes.filter((ep) => ep.include && !ep.episodeExists);
    if (!chosen.length) {
      notify("Tick at least one episode to publish.", "error");
      return;
    }

    setBatchBusy(true);
    setBatchReport(null);
    notify(`Extracting players from ${chosen.length} episode(s)…`, "info");

    // Publish in small chunks: a 100-episode run would otherwise hold one HTTP
    // request open for several minutes and could hit the platform limit. Each
    // chunk is independent, so a slow episode can never stall the whole run.
    const CHUNK = 10;
    const picked = seriesTarget;
    const title = picked?.title || seriesInfo?.seriesTitle || "";
    let created = 0;
    let failed = 0;
    const allResults = [];

    try {
      for (let start = 0; start < chosen.length; start += CHUNK) {
        const slice = chosen.slice(start, start + CHUNK);
        notify(
          `Extracting players… ${Math.min(start + slice.length, chosen.length)}/${chosen.length}`,
          "info"
        );
        // eslint-disable-next-line no-await-in-loop
        const rows = await fetchScanRows(
          slice.map((ep) => ({ url: ep.url, altUrls: ep.altUrls || [], number: ep.number }))
        );
        const dlTemplate = seriesDlTemplate.trim();
        const prepared = rows.map((row) => {
          const epNumber = Number(row.episodeNumber) || 0;
          const dlUrl = dlTemplate
            ? dlTemplate.replace(/\{ep\}/gi, String(epNumber))
            : "";
          return {
            ...row,
            seriesTitle: title || row.seriesTitle,
            seriesSlug: picked?.slug || seriesInfo?.seriesSlug || row.seriesSlug,
            targetSlug: picked?.slug || "",
            quality: row.quality || "1080p",
            subtitle: row.subtitle || "English",
            // Only real links: no placeholder row is ever invented.
            downloadServers:
              dlUrl && /^https?:\/\/|^tg:\/\//i.test(dlUrl)
                ? [
                    {
                      name: seriesDlLabel.trim() || "Download",
                      url: dlUrl,
                      quality: seriesDlLabel.trim() || "1080p",
                      type: /^tg:\/\//i.test(dlUrl) ? "telegram" : "direct",
                      format: "MKV",
                      size: "",
                    },
                  ]
                : [],
          };
        });
        setBatchRows(prepared);
        setBatchCursor(0);
        // eslint-disable-next-line no-await-in-loop
        const report = await handleBatchImport(prepared, {
          hideFromLatest: !seriesShowInLatest,
          // One post for the whole run instead of a post per episode.
          announce: batchAnnounce && !seriesRangeAnnounce,
          // Keep the running total: a 40-episode run is published in chunks of
          // 10, and each chunk used to replace the report instead of adding to it.
          accumulate: true,
        });
        created += Number(report?.created || 0);
        failed += Number(report?.failed || 0);
        if (Array.isArray(report?.results)) allResults.push(...report.results);
      }
      // ONE Telegram post covering the whole run, linked to the series page.
      const announcedSlug =
        picked?.slug ||
        allResults.find((r) => r?.ok && r?.seriesSlug)?.seriesSlug ||
        seriesInfo?.seriesSlug ||
        "";
      const createdNumbers = allResults.filter((r) => r?.ok).map((r) => Number(r.episodeNumber));
      if (batchAnnounce && seriesRangeAnnounce && announcedSlug && createdNumbers.length) {
        try {
          const res = await fetch("/api/admin/batch-animexin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "announce-range",
              slug: announcedSlug,
              numbers: createdNumbers,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (data?.telegram?.success) {
            notify(`Announced Episodes ${data.range} in one post.`, "success");
          } else if (data?.error || data?.telegram?.error) {
            notify(data.error || data.telegram.error, "info");
          }
        } catch {
          // the episodes are already live; only the announcement failed
        }
      }

      // One combined report for the whole run (not just the last chunk).
      setBatchReport({ created, failed, results: allResults });
      notify(
        `Done — ${created} episode(s) created${failed ? `, ${failed} failed` : ""}.`,
        failed ? "info" : "success"
      );
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setBatchBusy(false);
    }
  }

  /** Searches the existing posts by name (title / alt title / slug). */
  async function findSeriesPosts(query) {
    setSeriesTargetBusy(true);
    try {
      const res = await fetch("/api/admin/batch-animexin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "series-find", query: query || "", limit: 25 }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Search failed");
      setSeriesTargetMatches(data.series || []);
      if (!(data.series || []).length) {
        notify("No post found with that name — create it with “➕ Create post”.", "info");
      }
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setSeriesTargetBusy(false);
    }
  }

  function pickSeriesTarget(row) {
    setSeriesTarget({ slug: row.slug, title: row.title, episodeCount: row.episodeCount || 0 });
    setSeriesTargetQuery(row.title || "");
    setSeriesTargetMatches([]);
    setPostMakerOpen(false);
    notify(`Episodes will be published to “${row.title}”.`, "success");
  }

  function openPostMaker() {
    const baseTitle = seriesInfo?.seriesTitle || seriesTargetQuery || "";
    setPostForm({
      title: baseTitle,
      altTitle: "",
      cover: "",
      banner: "",
      synopsis: "",
      type: "3D Donghua",
      status: "Ongoing",
      releaseYear: String(new Date().getFullYear()),
      rating: "",
      quality: "1080p",
      subtitle: "English",
      genres: "",
    });
    setPostMetaResults([]);
    setPostMakerOpen(true);
  }

  /** Free APIs (AniList / MAL / Kitsu / Shikimori / Bangumi) — poster, synopsis, genres… */
  async function searchPostMetadata() {
    const query = String(postForm?.title || seriesTargetQuery || seriesInfo?.seriesTitle || "").trim();
    if (!query) {
      notify("Type the name first, then search.", "error");
      return;
    }
    setPostMetaBusy(true);
    try {
      const res = await fetch("/api/admin/batch-animexin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "metadata-search", query }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Search failed");
      setPostMetaResults(data.results || []);
      if (!(data.results || []).length) notify("Nothing found — fill the fields yourself.", "info");
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setPostMetaBusy(false);
    }
  }

  function applyPostMetadata(row) {
    setPostForm((prev) => ({
      ...prev,
      title: prev.title || row.title || "",
      altTitle: prev.altTitle || row.altTitle || "",
      cover: prev.cover || row.cover || "",
      banner: prev.banner || row.banner || row.cover || "",
      synopsis: prev.synopsis || row.synopsis || "",
      type: prev.type || row.type || "3D Donghua",
      status: row.status || prev.status,
      releaseYear: prev.releaseYear || (row.releaseYear ? String(row.releaseYear) : ""),
      rating: prev.rating || (row.rating ? String(row.rating) : ""),
      genres: prev.genres || (Array.isArray(row.genres) ? row.genres.join(", ") : ""),
      quality: prev.quality || "1080p",
    }));
    setPostMetaResults([]);
    notify(`Filled from ${row.source || "free API"} — check the fields, then save.`, "success");
  }

  async function saveNewPost() {
    if (!postForm?.title?.trim()) {
      notify("The post needs a name.", "error");
      return;
    }
    setPostFormBusy(true);
    try {
      const res = await fetch("/api/admin/series", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: postForm.title.trim(),
          slug: slugify(postForm.title),
          altTitle: postForm.altTitle || "",
          cover: postForm.cover || "",
          banner: postForm.banner || postForm.cover || "",
          synopsis: postForm.synopsis || "",
          type: postForm.type || "3D Donghua",
          contentType: postForm.type === "Movie" ? "movie" : "series",
          status: postForm.status || "Ongoing",
          releaseYear: Number(postForm.releaseYear) || new Date().getFullYear(),
          rating: postForm.rating || "9.0",
          genres: String(postForm.genres || "")
            .split(",")
            .map((g) => g.trim())
            .filter(Boolean),
          quality: postForm.quality || "1080p",
          subtitle: postForm.subtitle || "English",
          studio: postForm.studio || "",
          published: true,
          totalSeasons: 1,
          streamingServers: [],
          downloadServers: [],
          episodes: [],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not create the post");
      setSeriesTarget({ slug: data.slug, title: data.title, episodeCount: 0 });
      setSeriesTargetQuery(data.title || "");
      setPostMakerOpen(false);
      notify(`“${data.title}” is live — episodes will be added to it.`, "success");
      await loadData();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setPostFormBusy(false);
    }
  }

  function updateBatchRow(index, patch) {
    setBatchRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  }

  function updateBatchServer(index, serverIndex, patch) {
    setBatchRows((prev) =>
      prev.map((r, i) =>
        i === index
          ? {
              ...r,
              servers: r.servers.map((sv, si) => (si === serverIndex ? { ...sv, ...patch } : sv)),
            }
          : r
      )
    );
  }

  function addBatchServer(index) {
    setBatchRows((prev) =>
      prev.map((r, i) =>
        i === index
          ? { ...r, servers: [...r.servers, { name: `Server ${r.servers.length + 1}`, embedUrl: "", type: "embed" }] }
          : r
      )
    );
  }

  function removeBatchServer(index, serverIndex) {
    setBatchRows((prev) =>
      prev.map((r, i) =>
        i === index ? { ...r, servers: r.servers.filter((_, si) => si !== serverIndex) } : r
      )
    );
  }

  function updateBatchDownload(index, dIdx, patch) {
    setBatchRows((prev) =>
      prev.map((r, i) =>
        i === index
          ? {
              ...r,
              downloadServers: r.downloadServers.map((d, di) => (di === dIdx ? { ...d, ...patch } : d)),
            }
          : r
      )
    );
  }

  function addBatchDownload(index) {
    setBatchRows((prev) =>
      prev.map((r, i) =>
        i === index
          ? {
              ...r,
              downloadServers: [
                ...r.downloadServers,
                { name: "Telegram", url: "", quality: "1080p" },
              ],
            }
          : r
      )
    );
  }

  function removeBatchDownload(index, dIdx) {
    setBatchRows((prev) =>
      prev.map((r, i) =>
        i === index
          ? { ...r, downloadServers: r.downloadServers.filter((_, di) => di !== dIdx) }
          : r
      )
    );
  }

  function removeBatchRow(index) {
    setBatchRows((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleBatchImport(rowsOverride = null, options = {}) {
    const source = Array.isArray(rowsOverride) ? rowsOverride : batchRows;
    const chosen = source.filter((r) => r.include && r.ok !== false && r.action !== "skip");
    const items = chosen.map((r) => ({
      url: r.url,
      seriesTitle: r.seriesTitle,
      seriesSlug: r.seriesSlug,
      episodeNumber: Number(r.episodeNumber) || 1,
      title: r.title,
      season: Number(r.season) || 1,
      quality: r.quality || "1080p",
      subtitle: r.subtitle || "English",
      servers: (r.servers || []).filter((sv) => String(sv.embedUrl || "").trim()),
      downloadServers: (r.downloadServers || []).filter((d) => String(d.url || "").trim()),
      targetSlug: r.targetSlug || "",
      action: r.action || "auto",
    }));

    if (!items.length) {
      notify("Nothing to publish — every row is unchecked or set to Skip.", "error");
      return;
    }

    setBatchBusy(true);
    setBatchReport(null);
    notify(`Creating ${items.length} episode(s) and posting… please wait.`, "info");

    try {
      const res = await fetch("/api/admin/batch-animexin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "import",
          items,
          announce: options.announce !== undefined ? options.announce : batchAnnounce,
          autoMetadata: batchMeta,
          hideFromLatest: options.hideFromLatest === true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Import failed");

      // Accumulate across chunks so the report shows the whole run, not just the
      // last 10 links (which made a 40-episode publish look like 4 created).
      setBatchReport((prev) => {
        if (!prev || options.accumulate !== true) return data;
        return {
          ...data,
          created: (Number(prev.created) || 0) + (Number(data.created) || 0),
          failed: (Number(prev.failed) || 0) + (Number(data.failed) || 0),
          results: [...(prev.results || []), ...(data.results || [])],
        };
      });
      setSeriesInfo((prev) => prev); // keep the mass-batch summary visible
      notify(
        `Chunk done — ${data.created} created, ${data.failed} failed${data.skipped ? `, ${data.skipped} already added` : ""}.`,
        data.failed ? "info" : "success"
      );
      // Only the rows that were actually published leave the editor.
      setBatchRows((prev) => prev.filter((r) => !(r.include && r.ok !== false && r.action !== "skip")));
      await loadData();
      return data;
    } catch (e) {
      notify(e.message, "error");
      return null;
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleSaveEpisode(e) {
    e.preventDefault();
    if (!selectedSeriesSlug) return notify("Please select a series first", "error");
    setBusy(true);

    try {
      // Convert browser-local datetime picker value ("YYYY-MM-DDTHH:mm") into a full
      // ISO string (`2026-11-29T12:18:00.000Z`) so server & client timezones match 100%!
      const epPayload = { ...currentEpisodeForm };
      if (epPayload.releaseDate) {
        const d = new Date(epPayload.releaseDate);
        if (Number.isFinite(d.getTime())) {
          epPayload.releaseDate = d.toISOString();
        }
      }

      const res = await fetch("/api/admin/episodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seriesSlug: selectedSeriesSlug,
          episode: epPayload,
          announce: currentEpisodeForm.announce,
        }),
      });

      const data = await res.json();
      setBusy(false);

      if (!res.ok) throw new Error(data.error || "Failed to save episode");

      const tg = data.telegram || null;
      let tgNote = "";
      if (tg) {
        if (tg.action === "new-post" && tg.success) tgNote = " · Telegram post created 🚀";
        else if (tg.action === "new-post" && !tg.success) tgNote = ` · Telegram failed: ${tg.error || "unknown"}`;
        else if (tg.action === "edit-post" && tg.updated) tgNote = " · Telegram post updated ✏️";
        else if (tg.action === "edit-post" && !tg.updated) tgNote = ` · Telegram edit failed: ${tg.error || "unknown"}`;
        else if (tg.action === "skipped" && tg.reason) tgNote = ` · ${tg.reason}`;
      }
      notify(
        `Episode ${currentEpisodeForm.number} saved successfully!${tgNote} (${(data.episode?.servers || []).length} player(s) stored)`,
        tg && tg.action === "error" ? "info" : "success"
      );
      await loadData();
      startAddEpisode();
    } catch (e) {
      setBusy(false);
      notify(e.message, "error");
    }
  }

  async function handleDeleteEpisode(number) {
    try {
      const res = await fetch("/api/admin/episodes", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seriesSlug: selectedSeriesSlug, episodeNumber: number }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to delete episode");
      setConfirmDeleteEp(null);
      notify(`Episode ${number} deleted.`, "success");
      await loadData();
    } catch (e) {
      notify(e.message, "error");
    }
  }

  async function handleAdminDeleteComment(commentId) {
    try {
      const res = await fetch(`/api/comments?id=${encodeURIComponent(commentId)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to delete comment");
      setConfirmDeleteCommentId(null);
      setAdminComments((prev) => prev.filter((c) => c._id !== commentId));
      notify("Comment removed.", "success");
    } catch (e) {
      notify(e.message, "error");
    }
  }

  /**
   * Scrapes an AnimeXin link (e.g. `https://animexin.dev/ancient-god-sovereign-episode-39-indonesia-english-sub/`)
   * and automatically populates ONLY the 3 target English players into Video Player Servers:
   *   1. Hardsub English Dailymotion AX
   *   2. Hardsub English Odysee AX
   *   3. Hardsub English Rumble AX
   * Preserves any existing manually filled servers and exposes all other mirrors from
   * "Select Video Server" for optional 1-click addition!
   */
  function mergeScrapedServers(existingList, incomingList) {
    const existingFilled = (Array.isArray(existingList) ? existingList : []).filter(
      (s) => String(s?.embedUrl || "").trim()
    );
    const seen = new Set(existingFilled.map((s) => String(s.embedUrl).trim()));
    const added = [];
    for (const s of incomingList) {
      const url = String(s?.embedUrl || "").trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      added.push({
        name: s.name || s.originalLabel || "Server",
        embedUrl: url,
        type: "embed",
      });
    }
    const merged = [...existingFilled, ...added];
    return merged.length > 0
      ? merged
      : [{ name: "Dailymotion (Fast HD)", embedUrl: "", type: "embed" }];
  }

  async function fetchAnimexinViaBrowserRelay(targetUrl, signal) {
    let origin = "https://animexin.dev";
    let pathnameAndSearch = "/";
    let slug = "";
    try {
      const u = new URL(targetUrl);
      origin = u.origin;
      pathnameAndSearch = `${u.pathname}${u.search}`;
      const parts = u.pathname.split("/").filter(Boolean);
      slug = parts.length > 0 ? parts[parts.length - 1] : "";
    } catch {}
    const vipUrl = `https://animexin.vip${pathnameAndSearch}`;
    const wpApiUrl = slug
      ? `${origin}/wp-json/wp/v2/posts?slug=${encodeURIComponent(slug)}`
      : "";

    const relays = [
      {
        name: "browser-direct",
        url: targetUrl,
        extract: async (r) => await r.text(),
      },
      ...(wpApiUrl
        ? [
            {
              name: "browser-wp-json",
              url: wpApiUrl,
              extract: async (r) => await r.text(),
            },
          ]
        : []),
      {
        name: "browser-codetabs",
        url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`,
        extract: async (r) => await r.text(),
      },
      {
        name: "browser-allorigins-raw",
        url: `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
        extract: async (r) => await r.text(),
      },
      {
        name: "browser-allorigins-json",
        url: `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`,
        extract: async (r) => {
          const j = await r.json();
          return j?.contents || "";
        },
      },
      {
        name: "browser-corsproxy",
        url: `https://corsproxy.io/?url=${encodeURIComponent(targetUrl)}`,
        extract: async (r) => await r.text(),
      },
      {
        name: "browser-corslol",
        url: `https://api.cors.lol/?url=${encodeURIComponent(targetUrl)}`,
        extract: async (r) => await r.text(),
      },
      {
        name: "browser-codetabs-vip",
        url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(vipUrl)}`,
        extract: async (r) => await r.text(),
      },
    ];

    const tasks = relays.map(async (relay) => {
      const controller = new AbortController();
      const onParentAbort = () => controller.abort();
      if (signal) signal.addEventListener("abort", onParentAbort, { once: true });
      const t = setTimeout(() => controller.abort(), 10500);
      try {
        const r = await fetch(relay.url, { signal: controller.signal });
        if (!r.ok) throw new Error(`${relay.name} HTTP ${r.status}`);
        const text = await relay.extract(r);
        if (
          !text ||
          text.length < 300 ||
          !/<select[^>]*mirror|<option\b[^>]*value=|data-em=|data-video=|PGlmcmFtZ|<iframe\b/i.test(text)
        ) {
          throw new Error(`${relay.name} empty/no-mirrors`);
        }
        return text;
      } finally {
        clearTimeout(t);
        if (signal) signal.removeEventListener("abort", onParentAbort);
      }
    });

    return await Promise.any(tasks);
  }

  async function callScrapeEndpoint(payload, signal) {
    const res = await fetch("/api/admin/scrape-animexin", {
      method: "POST",
      credentials: "same-origin",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const rawText = await res.text();
    let data = {};
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      throw new Error(
        `Server returned non-JSON response (HTTP ${res.status}). Please retry in a moment.`
      );
    }
    return { ok: res.ok, status: res.status, data };
  }

  async function handleScrapeAnimexin(target = "episode", manualHtmlOverride = "") {
    const isMovieTarget = target === "movie";
    const setBusyState = isMovieTarget ? setMovieAnimexinBusy : setEpAnimexinBusy;
    const setStatus = isMovieTarget ? setMovieAnimexinStatus : setEpAnimexinStatus;

    const rawUrl = (isMovieTarget ? movieAnimexinUrl : epAnimexinUrl).trim();
    const rawHtml = String(
      manualHtmlOverride || (isMovieTarget ? moviePasteHtml : epPasteHtml) || ""
    ).trim();

    if (!rawUrl && !rawHtml) {
      setStatus({
        state: "error",
        percent: 100,
        title: "Missing AnimeXin Link",
        detail: "Paste an AnimeXin episode or movie watch link above first.",
      });
      notify("Please paste an AnimeXin episode or movie link first.", "error");
      return;
    }

    const startedAt = Date.now();
    setBusyState(true);
    setStatus({
      state: "loading",
      percent: 45,
      title: rawHtml
        ? "Decoding pasted AnimeXin HTML mirrors..."
        : "Fast Parallel Scrape · Racing Cloudflare relays + browser network simultaneously...",
      detail: rawUrl || "Parsing pasted page source",
    });

    const raceAbort = new AbortController();

    try {
      let apiRes = null;

      if (rawHtml) {
        // Instant decode for pasted HTML
        apiRes = await callScrapeEndpoint({
          url: rawUrl || "https://animexin.dev/",
          html: rawHtml,
        });
      } else {
        const normalizedTargetUrl = /^https?:\/\//i.test(rawUrl)
          ? rawUrl
          : `https://${rawUrl}`;

        // ZERO-WAIT PARALLEL RACE:
        // Launch BOTH (A) Server multi-relay race AND (B) Browser relay + instant decode
        // at the EXACT SAME MILLISECOND (`Promise.any`) so there is zero waiting for
        // a failed direct attempt! Whichever finishes first wins in ~0.6s - 1.5s!
        let authExpired = false;
        let lastServerErr = "";

        const serverBranch = (async () => {
          const r = await callScrapeEndpoint(
            { url: normalizedTargetUrl },
            raceAbort.signal
          );
          if (r.status === 401) {
            authExpired = true;
            throw new Error("Admin session expired — please sign in again.");
          }
          if (!r.ok) {
            lastServerErr = r.data?.error || `HTTP ${r.status}`;
            throw new Error(lastServerErr);
          }
          return r;
        })();

        const browserBranch = (async () => {
          const browserHtml = await fetchAnimexinViaBrowserRelay(
            normalizedTargetUrl,
            raceAbort.signal
          );
          const r = await callScrapeEndpoint(
            { url: normalizedTargetUrl, html: browserHtml },
            raceAbort.signal
          );
          if (r.status === 401) {
            authExpired = true;
            throw new Error("Admin session expired — please sign in again.");
          }
          if (!r.ok) throw new Error(r.data?.error || `HTTP ${r.status}`);
          return r;
        })();

        try {
          apiRes = await Promise.any([serverBranch, browserBranch]);
          // Cancel the slower branch immediately once we have our servers!
          raceAbort.abort();
        } catch {
          if (authExpired) {
            throw new Error("Admin session expired — please sign in again and retry.");
          }
          if (isMovieTarget) setMovieShowPasteHtml(true);
          else setEpShowPasteHtml(true);
          throw new Error(
            lastServerErr ||
              "Cloudflare challenged automated relays on this URL. Paste page source below for instant 0.1s decode."
          );
        }
      }

      if (!apiRes?.ok) {
        if (isMovieTarget) setMovieShowPasteHtml(true);
        else setEpShowPasteHtml(true);
        throw new Error(apiRes?.data?.error || "Failed to scrape AnimeXin link");
      }

      const data = apiRes.data;
      const targetPlayers = Array.isArray(data.selectedServers) ? data.selectedServers : [];
      const allMirrors = Array.isArray(data.allMirrors) ? data.allMirrors : [];
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);

      if (isMovieTarget) {
        setMovieAnimexinMirrors(allMirrors);
        if (targetPlayers.length > 0) {
          if (moviePartMode === "multipart") {
            setMovieParts((prev) =>
              prev.map((part, idx) =>
                idx === activeMoviePartIndex
                  ? {
                      ...part,
                      servers: mergeScrapedServers(part.servers, targetPlayers),
                    }
                  : part
              )
            );
          } else {
            setForm((prev) => ({
              ...prev,
              streamingServers: mergeScrapedServers(prev.streamingServers, targetPlayers),
            }));
          }
        }
      } else {
        setEpAnimexinMirrors(allMirrors);
        setCurrentEpisodeForm((prev) => {
          const nextEpNum =
            editingEpIndex < 0 && data.detectedEpisodeNumber
              ? Number(data.detectedEpisodeNumber)
              : prev.number;
          const nextTitle =
            editingEpIndex < 0 &&
            data.detectedEpisodeNumber &&
            (!prev.title || /^Episode\s+\d+$/i.test(prev.title))
              ? `Episode ${data.detectedEpisodeNumber}`
              : prev.title;
          return {
            ...prev,
            number: nextEpNum,
            title: nextTitle,
            servers:
              targetPlayers.length > 0
                ? mergeScrapedServers(prev.servers, targetPlayers)
                : prev.servers,
          };
        });
      }

      if (targetPlayers.length > 0) {
        const namesList = targetPlayers.map((p) => p.name).join(" · ");
        const viaNote = data.via ? ` via ${data.via}` : "";
        setStatus({
          state: "success",
          percent: 100,
          title: `Scraped ${targetPlayers.length} English Player${
            targetPlayers.length > 1 ? "s" : ""
          } in ${elapsedSec}s${viaNote} (${allMirrors.length} total mirrors)`,
          detail: `Added below: ${namesList}`,
        });
        if (isMovieTarget) {
          setMovieShowPasteHtml(false);
          setMoviePasteHtml("");
        } else {
          setEpShowPasteHtml(false);
          setEpPasteHtml("");
        }
        notify(`Scraped ${targetPlayers.length} player(s): ${namesList}!`, "success");
      } else {
        if (isMovieTarget) setMovieShowAllMirrors(true);
        else setEpShowAllMirrors(true);
        setStatus({
          state: "info",
          percent: 100,
          title: `Found ${allMirrors.length} mirror(s) in ${elapsedSec}s (no exact Dailymotion/Odysee/Rumble Eng label)`,
          detail: "Expanded all found mirrors below — click + Add next to any server you want.",
        });
        notify(
          `Found ${allMirrors.length} server(s) on AnimeXin — pick any mirror below.`,
          "info"
        );
      }
    } catch (e) {
      const errMsg = e.message || "AnimeXin scrape error";
      setStatus({
        state: "error",
        percent: 100,
        title: "Scrape could not reach AnimeXin automatically",
        detail: errMsg,
      });
      notify(errMsg, "error");
    } finally {
      setBusyState(false);
    }
  }

  function addSingleAnimexinMirror(mirror, target = "episode") {
    const item = {
      name: mirror.name || mirror.originalLabel || "Server",
      embedUrl: mirror.embedUrl,
      type: "embed",
    };
    if (target === "movie") {
      if (moviePartMode === "multipart") {
        setMovieParts((prev) =>
          prev.map((part, idx) =>
            idx === activeMoviePartIndex
              ? {
                  ...part,
                  servers: mergeScrapedServers(part.servers, [item]),
                }
              : part
          )
        );
      } else {
        setForm((prev) => ({
          ...prev,
          streamingServers: mergeScrapedServers(prev.streamingServers, [item]),
        }));
      }
    } else {
      setCurrentEpisodeForm((prev) => ({
        ...prev,
        servers: mergeScrapedServers(prev.servers, [item]),
      }));
    }
    notify(`Added "${item.name}" to player servers!`, "success");
  }

  function renderAnimexinStatusBar(statusObj, target = "episode") {
    const isMovieTarget = target === "movie";
    const showPaste = isMovieTarget ? movieShowPasteHtml : epShowPasteHtml;
    const setShowPaste = isMovieTarget ? setMovieShowPasteHtml : setEpShowPasteHtml;
    const pasteVal = isMovieTarget ? moviePasteHtml : epPasteHtml;
    const setPasteVal = isMovieTarget ? setMoviePasteHtml : setEpPasteHtml;
    const isBusy = isMovieTarget ? movieAnimexinBusy : epAnimexinBusy;
    const rawUrl = (isMovieTarget ? movieAnimexinUrl : epAnimexinUrl).trim();

    return (
      <div className="space-y-2">
        {/* Always-visible compact inline Status Bar right below the scraper */}
        <div
          className={`rounded-lg border px-2.5 py-2 text-[11px] transition-all ${
            !statusObj
              ? "border-zinc-800/80 bg-zinc-950/70 text-zinc-400"
              : statusObj.state === "loading"
              ? "border-amber-500/40 bg-amber-950/30 text-amber-200"
              : statusObj.state === "success"
              ? "border-emerald-500/50 bg-emerald-950/40 text-emerald-200"
              : statusObj.state === "error"
              ? "border-red-500/50 bg-red-950/40 text-red-200"
              : "border-sky-500/40 bg-sky-950/30 text-sky-200"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {statusObj?.state === "loading" ? (
                <span className="inline-block h-2.5 w-2.5 shrink-0 animate-spin rounded-full border-2 border-amber-400 border-t-transparent" />
              ) : statusObj?.state === "success" ? (
                <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
              ) : statusObj?.state === "error" ? (
                <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-red-400" />
              ) : (
                <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-zinc-500" />
              )}
              <span className="font-bold truncate">
                {statusObj
                  ? statusObj.title
                  : "Status: Ready — paste an AnimeXin episode/movie link and click Scrape Players"}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShowPaste((v) => !v)}
              className="shrink-0 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] font-semibold text-zinc-300 hover:border-emerald-500 hover:text-white"
            >
              {showPaste ? "Hide Page Source Box" : "Paste Page Source (Cloudflare Bypass)"}
            </button>
          </div>

          {/* Progress track */}
          {statusObj && (
            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-zinc-900">
              <div
                className={`h-full transition-all duration-300 ${
                  statusObj.state === "loading"
                    ? "animate-pulse bg-amber-400"
                    : statusObj.state === "success"
                    ? "bg-emerald-500"
                    : statusObj.state === "error"
                    ? "bg-red-500"
                    : "bg-sky-400"
                }`}
                style={{ width: `${statusObj.percent || 100}%` }}
              />
            </div>
          )}

          {statusObj?.detail && (
            <p className="mt-1 break-words text-[10px] opacity-90">{statusObj.detail}</p>
          )}
        </div>

        {/* Optional 100%-Cloudflare-proof Paste Page Source fallback */}
        {showPaste && (
          <div className="rounded-lg border border-zinc-700 bg-zinc-950 p-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-zinc-300">
              <span>
                If Cloudflare blocks automated requests: open{" "}
                {rawUrl ? (
                  <a
                    href={/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-bold text-emerald-400 underline"
                  >
                    view-source / AnimeXin page ↗
                  </a>
                ) : (
                  "the AnimeXin page"
                )}{" "}
                in a tab, press <strong className="text-white">Ctrl+U</strong> (or View Source), copy all, and paste here:
              </span>
            </div>
            <textarea
              rows={3}
              value={pasteVal}
              onChange={(e) => setPasteVal(e.target.value)}
              placeholder='Paste page HTML source (containing <select class="mirror">...) here to decode instantly...'
              className="w-full rounded border border-zinc-800 bg-zinc-900 p-2 font-mono text-[11px] text-zinc-200 placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={isBusy || !pasteVal.trim()}
                onClick={() => handleScrapeAnimexin(target, pasteVal)}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {isBusy ? "Decoding..." : "⚡ Decode Pasted Source"}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Telegram settings actions
  async function handleSaveTgSettings(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/admin/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_settings",
          botToken: tgBotToken,
          channelId: tgChannelId,
          autoAnnounce: tgAutoAnnounce,
          defaultSubtitle: tgDefaultSub,
          apkUrl: tgApkUrl,
        }),
      });
      const data = await res.json();
      setBusy(false);
      if (res.ok) {
        notify("Telegram settings saved successfully!", "success");
        await loadData();
      } else {
        notify(data.error || "Failed to save Telegram settings", "error");
      }
    } catch (e) {
      setBusy(false);
      notify(e.message, "error");
    }
  }

  async function handleTestTg() {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          botToken: tgBotToken || undefined,
          channelId: tgChannelId || undefined,
        }),
      });
      const data = await res.json();
      setBusy(false);
      if (data.ok) {
        notify(`Telegram Connection OK! Bot: @${data.bot?.username}`, "success");
      } else {
        notify(`Telegram test failed: ${data.error}`, "error");
      }
    } catch (e) {
      setBusy(false);
      notify(e.message, "error");
    }
  }

  async function handleTgCommand(cmd) {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "command", command: cmd }),
      });
      const data = await res.json();
      setBusy(false);
      if (res.ok) {
        setTgDefaultSub(data.defaultSubtitle);
        notify(data.message, "success");
        await loadData();
      } else {
        notify(data.error, "error");
      }
    } catch (e) {
      setBusy(false);
      notify(e.message, "error");
    }
  }

  // Dailymotion proxy pool actions
  async function loadDmStatus() {
    try {
      const [res, wh] = await Promise.all([
        fetch("/api/admin/proxies"),
        fetch("/api/admin/proxies", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "webhook_info" }),
        }),
      ]);
      if (res.ok) {
        const data = await res.json();
        setDmStatus(data);
        setOwnerInput(data.ownerChatId || "");
        setLoginCodeInput(data.loginCode || "");
      }
      if (wh.ok) setWhInfo(await wh.json());
    } catch (e) {
      // ignore
    }
  }

  /**
   * Bulk proxy check (file upload or paste) — ANY size.
   *
   * The server checks a slice per request and returns `nextIndex`; this loop
   * carries on from there, so a 25,000-line file is worked through in ordered
   * parts. The page stays responsive and the box is never flooded: the server
   * itself only opens a handful of sockets at a time.
   */
  /**
   * fetch with a deadline. A request that never answers is what left the panel
   * stuck on "Checking…" forever; this always settles, with a readable error.
   */
  async function fetchJson(url, options = {}, timeoutMs = 95000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      const text = await res.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        // A gateway error page (504 and friends) is not JSON.
        data = { error: `the server answered ${res.status}${text ? ` — ${String(text).slice(0, 120)}` : ""}` };
      }
      return { ok: res.ok, status: res.status, data };
    } catch (e) {
      const msg =
        e?.name === "AbortError"
          ? `no answer within ${Math.round(timeoutMs / 1000)}s (the server was busy or the request was killed)`
          : e?.message || "network error";
      return { ok: false, status: 0, data: { error: msg } };
    } finally {
      clearTimeout(timer);
    }
  }

  async function runFileCheck(text) {
    setDmBusy(true);
    setDmResults([]);
    setDmProgress(null);

    // A 25k-line file must never be posted as one JSON body: it is split into
    // text parts here, and each part is checked to its end before the next one
    // starts. Nothing is skipped, so 25,000 lines really means 25,000 checks.
    const rawLines = String(text || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const PART = 4000;
    const totalAll = rawLines.length;
    setDmProgress({ checked: 0, total: totalAll, saved: 0 });

    let start = 0;
    let total = 0;
    let savedTotal = 0;
    let addedTotal = 0;
    const allLines = [];
    try {
      for (let offset = 0; offset < rawLines.length; offset += PART) {
        const partText = rawLines.slice(offset, offset + PART).join("\n");
        start = 0;
        // eslint-disable-next-line no-await-in-loop
        for (;;) {
          // eslint-disable-next-line no-await-in-loop
          const { ok: resOk, data } = await fetchJson("/api/admin/proxies", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "check_file", text: partText, start }),
          });
          if (!resOk) {
            // One bad part must not throw the whole run away: say what happened,
            // keep every result so far, and stop cleanly with the tallies intact.
            const why = data.error || "the server answered nothing";
            setDmProgress({
              checked: offset + start,
              total: totalAll,
              saved: savedTotal,
              failed: offset + start - savedTotal,
              added: addedTotal,
              done: true,
              error: why,
            });
            notify(`Stopped at ${offset + start}/${totalAll}: ${why} — the results so far are kept.`, "error");
            await loadDmStatus();
            return;
          }
          total = Number(data.total) || total;
          start = Number(data.nextIndex) || start;
          savedTotal += Number(data.good) || 0;
          addedTotal += Number(data.added) || 0;
          // The summary line is regenerated per part; keep only the latest one.
          const lines = (data.lines || []).filter((l) => !String(l).startsWith("Progress:"));
          allLines.push(...lines);
          // 25k rows would freeze the phone's browser: keep the newest ones and
          // let the counters carry the totals.
          setDmResults(allLines.slice(-300));
          setDmProgress({
            checked: offset + start,
            total: totalAll,
            saved: savedTotal,
            failed: offset + start - savedTotal,
            added: addedTotal,
          });
          if (data.done || start >= total) break;
        }
      }
      // Keep the tallies after the run: "nothing shows" must never happen again.
      setDmProgress({
        checked: totalAll,
        total: totalAll,
        saved: savedTotal,
        failed: totalAll - savedTotal,
        added: addedTotal,
        done: true,
      });
      notify(
        `Checked all ${totalAll} line${totalAll === 1 ? "" : "s"} — ${savedTotal} working proxy${
          savedTotal === 1 ? "" : "s"
        } saved${addedTotal ? ` (${addedTotal} new)` : ""}, ${
          totalAll - savedTotal
        } did not answer.`,
        savedTotal ? "success" : "error"
      );
      await loadDmStatus();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setDmBusy(false);
    }
  }

  /**
   * "Re-check All".
   *
   * One request per slice, and every request is short. Each answer refreshes the
   * pool immediately, so the rows and the counters move while the run is going —
   * the same live behaviour as the link checker. A slice that stalls is retried
   * once, then reported; it never leaves the button stuck on "Checking…".
   */
  async function recheckAllSaved() {
    setDmBusy(true);
    setDmProgress(null);
    setDmNote(null);
    let urls = null;
    let start = 0;
    let retried = false;
    let guard = 0;
    let lastLeft = Infinity;
    let online = 0;
    let total = 0;
    try {
      for (;;) {
        guard += 1;
        // eslint-disable-next-line no-await-in-loop
        const { ok: resOk, data } = await fetchJson("/api/admin/proxies", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "check_all", urls, start }),
        });

        if (!resOk || data?.timedOut) {
          // One stalled part is not the end of the run: try the SAME slice once
          // more, then stop with an honest message instead of a dead button.
          if (!retried) {
            retried = true;
            await loadDmStatus();
            // eslint-disable-next-line no-await-in-loop
            await new Promise((r) => setTimeout(r, 1200));
            continue;
          }
          setDmProgress((p) => ({
            checked: p?.checked || 0,
            total: p?.total || total,
            saved: p?.saved || online,
            failed: Math.max(0, (p?.total || total) - (p?.saved || online)),
            done: true,
            error: data?.error || "the server did not answer",
          }));
          setDmNote({
            ok: false,
            action: "check_all",
            text: `Re-check stopped: ${data?.error || "the server did not answer"}.`,
            detail: `${online} online of ${total || "?"} — press Re-check All again to continue.`,
            dropped: [],
          });
          break;
        }

        retried = false;
        if (!urls && Array.isArray(data.urls)) urls = data.urls;
        start = Number(data.nextIndex) || 0;

        total = Number(data.total) || total;
        const left = Number(data.remaining) || 0;
        online = Number(data.online) || 0;
        setDmProgress({
          checked: total - left,
          total,
          saved: online,
          failed: Math.max(0, total - online),
          done: Boolean(data.done),
          added: 0,
        });
        // Show the fresh statuses as each part lands, not only at the end.
        // eslint-disable-next-line no-await-in-loop
        await loadDmStatus();

        if (data.done) {
          setDmNote({
            ok: true,
            action: "check_all",
            text: data.message || "Re-check finished.",
            detail: `${online} online of ${total}`,
            dropped: [],
          });
          notify(data.message || "Re-check finished.", "success");
          break;
        }
        // No progress twice in a row: stop instead of spinning.
        if (left >= lastLeft) {
          setDmNote({
            ok: false,
            action: "check_all",
            text: "Re-check stopped early — the checker stopped making progress.",
            detail: `${total - left} of ${total} done · ${online} online`,
            dropped: [],
          });
          break;
        }
        lastLeft = left;
        if (guard >= 200) break;
      }
    } catch (e) {
      setDmNote({ ok: false, action: "check_all", text: e.message, detail: "", dropped: [] });
      notify(e.message, "error");
    } finally {
      setDmBusy(false);
    }
  }

  async function handleDmAction(action, extra = {}) {
    setDmBusy(true);
    setDmNote(null);
    try {
      const res = await fetch("/api/admin/proxies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await res.json().catch(() => ({}));
      const text = res.ok ? data.message || "Done" : data.error || "Action failed";
      // Keep the outcome (and its numbers) on screen: a 6-second toast is why the
      // buttons looked dead.
      const dropped = Array.isArray(data.dropped) ? data.dropped : [];
      setDmNote({
        ok: res.ok,
        text,
        action,
        detail:
          action === "sweep" && res.ok
            ? `Re-checked ${data.checked ?? 0} offline proxy(ies) · ${data.online ?? 0} came back online · ${
                dropped.length
              } discarded${data.blocked ? " (sweep was blocked)" : ""}`
            : action === "check_all" && res.ok
            ? `Checked ${data.checked ?? 0} · ${data.online ?? 0} online · ${data.remaining ?? 0} still to check`
            : "",
        dropped: dropped.slice(0, 20).map((d) => `${d.url} — ${d.reason || "unreachable"}`),
      });
      if (res.ok) notify(text, "success");
      else notify(text, "error");
      await loadDmStatus();
    } catch (e) {
      setDmNote({ ok: false, text: e.message, action, detail: "", dropped: [] });
      notify(e.message, "error");
    } finally {
      setDmBusy(false);
    }
  }

  // Filter content
  const filteredList = seriesList.filter((item) => {
    const q = searchQuery.toLowerCase();
    const matchQ =
      !q ||
      item.title.toLowerCase().includes(q) ||
      item.altTitle?.toLowerCase().includes(q) ||
      item.slug.toLowerCase().includes(q) ||
      item.genres?.some((g) => g.toLowerCase().includes(q));

    const matchType =
      filterType === "all" ||
      (filterType === "movies" && (item.contentType === "movie" || item.type === "Movie")) ||
      (filterType === "series" && item.contentType !== "movie" && item.type !== "Movie");

    const matchStatus = filterStatus === "all" || item.status === filterStatus;

    return matchQ && matchType && matchStatus;
  });

  /**
   * Players already stored whose address has no id — they can never play. The
   * Episode Manager flags them so the half-URL rows can be found and repaired
   * instead of silently showing "Not found" to visitors.
   */
  function brokenPlayerCount(ep) {
    const list = Array.isArray(ep?.servers) ? ep.servers : [];
    return list.filter((sv) => String(sv?.embedUrl || "").trim() && isIncompletePlayerUrl(sv.embedUrl)).length;
  }

  const inputClass =
    "w-full rounded-lg border border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500 transition";
  const labelClass = "block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1.5";

  // Login view
  if (!logged) {
    return (
      <main className="flex min-h-[75vh] items-center justify-center p-4 text-white">
        <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-8 shadow-2xl">
          <div className="mb-6 text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-orange-600 font-black text-black">
              🔥
            </div>
            <h1 className="text-2xl font-black tracking-tight text-white uppercase">
              {(() => {
                const parts = String(siteSettings.siteName || "Anime Donghuo").trim().split(/\s+/);
                const first = parts[0] || "Anime";
                const rest = parts.slice(1).join(" ");
                return (
                  <>
                    {first} {rest && <span className="text-orange-500">{rest}</span>}
                  </>
                );
              })()}
            </h1>
            <p className="mt-1 text-xs text-zinc-400">Admin Control Center</p>
          </div>

          <form onSubmit={handleLogin} className="space-y-5">
            <div>
              <label className={labelClass}>Admin Password</label>
              <input
                type="password"
                className={inputClass}
                placeholder="Enter secure admin password..."
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-gradient-to-r from-orange-600 to-red-600 py-3 text-sm font-bold text-white shadow-lg shadow-orange-600/30 transition hover:from-orange-500 hover:to-red-500 disabled:opacity-50"
            >
              {busy ? "Authenticating..." : "Unlock Dashboard"}
            </button>
          </form>

          {message.text && (
            <div
              className={`mt-4 rounded-lg p-3 text-xs font-semibold ${
                message.type === "error" ? "bg-red-950/80 text-red-300 border border-red-800" : "bg-emerald-950/80 text-emerald-300 border border-emerald-800"
              }`}
            >
              {message.text}
            </div>
          )}
        </div>
      </main>
    );
  }

  // Dashboard view
  return (
    <main className="mx-auto max-w-7xl space-y-6 text-zinc-100">
      {/* Top Bar */}
      <header className="flex flex-col gap-4 rounded-2xl border border-zinc-800 bg-zinc-950/90 p-5 shadow-lg sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="rounded-md bg-gradient-to-r from-orange-600 to-red-600 px-2.5 py-1 text-xs font-black text-white">
              ADMIN
            </span>
            <h1 className="text-2xl font-black tracking-tight text-white uppercase">
              {(() => {
                const parts = String(siteSettings.siteName || "Anime Donghuo").trim().split(/\s+/);
                const first = parts[0] || "Anime";
                const rest = parts.slice(1).join(" ");
                return (
                  <>
                    {first} {rest && <span className="text-orange-500">{rest}</span>}
                  </>
                );
              })()}
            </h1>
          </div>
          <p className="mt-0.5 text-xs text-zinc-400">
            Professional Streaming & Content Management System
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              resetForm();
              setActiveTab("add");
            }}
            className="flex items-center gap-1.5 rounded-lg bg-orange-600 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-orange-500 shadow-md shadow-orange-600/20"
          >
            <span>+</span> Add Content
          </button>
          <button
            onClick={loadData}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 transition"
          >
            ↻ Refresh
          </button>
          <button
            onClick={handleLogout}
            className="rounded-lg border border-red-900/50 bg-red-950/40 px-3 py-2 text-xs font-semibold text-red-400 hover:bg-red-900/60 transition"
          >
            Logout
          </button>
        </div>
      </header>

      {/* Navigation Tabs */}
      <nav className="flex overflow-x-auto border-b border-zinc-800 bg-zinc-950/60 p-1.5 rounded-xl gap-1">
        {[
          { id: "overview", label: "📊 Overview" },
          { id: "content", label: `🎬 Content (${seriesList.length})` },
          { id: "add", label: isEditing ? "✏️ Edit Content" : "➕ Add Content" },
          { id: "episodes", label: "🎞️ Episode Manager" },
          { id: "batch", label: "⚡ Batch Multi-Post" },
          { id: "comments", label: `💬 Comments (${adminComments.length})` },
          { id: "reports", label: `🚩 Reports${reportCounts.open ? ` (${reportCounts.open})` : ""}` },
          { id: "linkcheck", label: "🔗 Link Checker" },
          { id: "telegram", label: "✈️ Telegram Bot" },
          { id: "settings", label: "⚙️ Site & API" },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`whitespace-nowrap rounded-lg px-4 py-2 text-xs font-bold transition ${
              activeTab === tab.id
                ? "bg-gradient-to-r from-orange-600 to-red-600 text-white shadow"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {/* Notification Toast */}
      {message.text && (
        <div
          className={`flex items-center justify-between rounded-xl p-4 text-sm font-semibold transition ${
            message.type === "error"
              ? "border border-red-800 bg-red-950/90 text-red-200"
              : message.type === "success"
              ? "border border-emerald-800 bg-emerald-950/90 text-emerald-200"
              : "border border-orange-800 bg-orange-950/90 text-orange-200"
          }`}
        >
          <span>{message.text}</span>
          <button onClick={() => setMessage({ text: "", type: "" })} className="text-zinc-400 hover:text-white">
            ✕
          </button>
        </div>
      )}

      {/* TAB 1: OVERVIEW */}
      {activeTab === "overview" && (
        <div className="space-y-6">
          {/* Stats Grid */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {[
              { label: "Total Series", val: stats?.totalSeries ?? 0, color: "text-orange-400" },
              { label: "Total Movies", val: stats?.totalMovies ?? 0, color: "text-red-400" },
              { label: "Total Episodes", val: stats?.totalEpisodes ?? 0, color: "text-amber-400" },
              { label: "Ongoing", val: stats?.ongoingCount ?? 0, color: "text-emerald-400" },
              { label: "Completed", val: stats?.completedCount ?? 0, color: "text-blue-400" },
              { label: "Upcoming", val: stats?.upcomingCount ?? 0, color: "text-purple-400" },
            ].map((s) => (
              <div key={s.label} className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 text-center">
                <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">{s.label}</p>
                <p className={`mt-1 text-2xl font-black ${s.color}`}>{s.val}</p>
              </div>
            ))}
          </div>

          {/* Quick Actions & Telegram Status */}
          <div className="grid gap-6 md:grid-cols-2">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-orange-400">
                ⚡ Quick Actions
              </h2>
              <div className="grid grid-cols-2 gap-3">
                <button
                  onClick={() => {
                    resetForm();
                    setForm((p) => ({ ...p, contentType: "series", type: "3D Donghua" }));
                    setActiveTab("add");
                  }}
                  className="rounded-xl border border-zinc-800 bg-zinc-900 p-3.5 text-left hover:border-orange-500 transition"
                >
                  <p className="font-bold text-sm text-white">+ New Series</p>
                  <p className="text-xs text-zinc-400">Create multi-episode Donghua</p>
                </button>
                <button
                  onClick={() => {
                    resetForm();
                    setForm((p) => ({ ...p, contentType: "movie", type: "Movie", status: "Completed" }));
                    setActiveTab("add");
                  }}
                  className="rounded-xl border border-zinc-800 bg-zinc-900 p-3.5 text-left hover:border-red-500 transition"
                >
                  <p className="font-bold text-sm text-white">+ New Movie</p>
                  <p className="text-xs text-zinc-400">Standalone feature Donghua</p>
                </button>
                <button
                  onClick={() => setActiveTab("episodes")}
                  className="rounded-xl border border-zinc-800 bg-zinc-900 p-3.5 text-left hover:border-amber-500 transition"
                >
                  <p className="font-bold text-sm text-white">🎞️ Manage Episodes</p>
                  <p className="text-xs text-zinc-400">Add servers & downloads</p>
                </button>
                <button
                  onClick={() => setActiveTab("telegram")}
                  className="rounded-xl border border-zinc-800 bg-zinc-900 p-3.5 text-left hover:border-blue-500 transition"
                >
                  <p className="font-bold text-sm text-white">✈️ Telegram Channel</p>
                  <p className="text-xs text-zinc-400">Broadcasts & settings</p>
                </button>
              </div>
            </div>

            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-orange-400">
                🔔 Recent Activity & Status
              </h2>
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between rounded-lg bg-zinc-900 p-3">
                  <span className="text-zinc-400">Telegram Bot:</span>
                  <span className={`font-bold ${tgConfig?.hasBotToken ? "text-emerald-400" : "text-amber-400"}`}>
                    {tgConfig?.hasBotToken ? "● Connected" : "○ Not Configured"}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-zinc-900 p-3">
                  <span className="text-zinc-400">Telegram Channel:</span>
                  <span className="font-mono text-zinc-200">{tgConfig?.channelId || "Not set"}</span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-zinc-900 p-3">
                  <span className="text-zinc-400">Default Subtitle Setting:</span>
                  <span className="font-bold text-orange-400">{tgConfig?.defaultSubtitle || "English"}</span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-zinc-900 p-3">
                  <span className="text-zinc-400">Auto-Announcements:</span>
                  <span className="font-bold text-zinc-200">{tgConfig?.autoAnnounce ? "Enabled" : "Disabled"}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Recent Entries */}
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-4">
            <h2 className="text-sm font-bold uppercase tracking-wider text-orange-400">
              ⏱️ Recently Updated Content
            </h2>
            <div className="divide-y divide-zinc-800/80">
              {(stats?.recentPosts || []).map((p) => (
                <div key={p.slug} className="flex items-center justify-between py-3">
                  <div>
                    <p className="font-semibold text-sm text-white">{p.title}</p>
                    <p className="text-xs text-zinc-400">
                      {p.contentType === "movie"
                        ? p.episodesCount > 1
                          ? `Movie (${p.episodesCount} Parts)`
                          : "Movie"
                        : `${p.episodesCount} episodes`}{" "}
                      · {p.status}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        const item = seriesList.find((s) => s.slug === p.slug);
                        if (item) startEdit(item);
                      }}
                      className="rounded bg-zinc-800 px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:bg-zinc-700"
                    >
                      Edit
                    </button>
                    {p.contentType !== "movie" && (
                      <button
                        onClick={() => {
                          setSelectedSeriesSlug(p.slug);
                          setActiveTab("episodes");
                        }}
                        className="rounded bg-orange-600/80 px-2.5 py-1 text-xs font-semibold text-white hover:bg-orange-600"
                      >
                        Episodes
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: CONTENT MANAGEMENT */}
      {activeTab === "content" && (
        <div className="space-y-4">
          {/* Search & Filter Bar */}
          <div className="flex flex-col gap-3 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex-1">
              <input
                type="text"
                placeholder="Search series or movie by title, genre, slug..."
                className={inputClass}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <div className="flex gap-2">
              <select
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 focus:outline-none"
                value={filterType}
                onChange={(e) => setFilterType(e.target.value)}
              >
                <option value="all">All Types</option>
                <option value="series">Series Only</option>
                <option value="movies">Movies Only</option>
              </select>
              <select
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 focus:outline-none"
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
              >
                <option value="all">All Status</option>
                <option value="Ongoing">Ongoing</option>
                <option value="Completed">Completed</option>
                <option value="Upcoming">Upcoming</option>
              </select>
            </div>
          </div>

          {/* Merge duplicate series (batch leftovers, double spellings) */}
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60">
            <button
              type="button"
              onClick={() => setMergeOpen((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-bold text-zinc-300 hover:text-white"
            >
              <span>🔀 Merge a duplicate series into another</span>
              <span className="text-zinc-500">{mergeOpen ? "▲" : "▼"}</span>
            </button>
            {mergeOpen && (
              <div className="space-y-3 border-t border-zinc-800 p-4">
                <p className="text-[11px] text-zinc-400">
                  Moved every episode of the first series into the second one, combining players and
                  downloads without duplicates, then deletes the empty duplicate.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className={labelClass}>Delete this one (source)</label>
                    <select
                      value={mergeSource}
                      onChange={(e) => setMergeSource(e.target.value)}
                      className={inputClass}
                    >
                      <option value="">— choose series —</option>
                      {seriesList.map((x) => (
                        <option key={x.slug} value={x.slug}>
                          {x.title} ({x.episodes?.length || 0} ep)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelClass}>Keep this one (target)</label>
                    <select
                      value={mergeTarget}
                      onChange={(e) => setMergeTarget(e.target.value)}
                      className={inputClass}
                    >
                      <option value="">— choose series —</option>
                      {seriesList.map((x) => (
                        <option key={x.slug} value={x.slug}>
                          {x.title} ({x.episodes?.length || 0} ep)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleMergeSeries}
                    disabled={mergeBusy}
                    className="rounded-lg bg-orange-600 px-4 py-2 text-xs font-bold text-white hover:bg-orange-500 disabled:opacity-50"
                  >
                    {mergeBusy ? "Merging…" : "🔀 Merge & delete duplicate"}
                  </button>
                  <button
                    type="button"
                    onClick={handleCleanDownloads}
                    disabled={mergeBusy}
                    className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-bold text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                    title="Remove empty/duplicate download links and shorten long player names (Hardsub English Ok.ru → Ok.ru)"
                  >
                    🧹 Clean links &amp; player names
                  </button>
                </div>

                {/* PLAYER REPAIR — half URLs are found, never silently played */}
                <div className="mt-3 rounded-xl border border-zinc-800 bg-zinc-950 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[11px] font-bold text-white">🎬 Players with no video id</p>
                    <span className="text-[11px] text-zinc-500">
                      An address like <code className="text-zinc-400">geo.dailymotion.com/player/</code> can
                      never play — this re-reads the page each episode came from and fills in the real id.
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleRepairScan}
                      disabled={repairBusy}
                      className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-bold text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      {repairBusy ? "Working…" : "🔍 Scan for half URLs"}
                    </button>
                    <button
                      type="button"
                      onClick={handleRepairRun}
                      disabled={repairBusy || !repairScan?.count}
                      className="rounded-lg bg-orange-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-orange-500 disabled:opacity-50"
                    >
                      🔧 Repair {repairScan?.count ? `${repairScan.count} player(s)` : "them"}
                    </button>
                    {repairScan && (
                      <span
                        className={`text-[11px] font-bold ${
                          repairScan.count ? "text-red-400" : "text-emerald-400"
                        }`}
                      >
                        {repairScan.count
                          ? `${repairScan.count} player(s) in ${new Set(
                              repairScan.broken.map((b) => b.slug)
                            ).size} series cannot play`
                          : "No half URLs stored — every player has an id"}
                      </span>
                    )}
                  </div>

                  {repairScan?.count > 0 && (
                    <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-red-900/40 bg-red-950/10 p-2">
                      {repairScan.broken.slice(0, 60).map((row) => (
                        <p key={`${row.slug}-${row.episodeNumber}-${row.serverIndex}`} className="text-[11px] text-zinc-300">
                          <span className="font-bold text-white">{row.title}</span> · Episode{" "}
                          {row.episodeNumber} · {row.serverName || "player"} —{" "}
                          <code className="text-red-300">{row.embedUrl}</code>
                        </p>
                      ))}
                      {repairScan.broken.length > 60 && (
                        <p className="mt-1 text-[11px] text-zinc-500">
                          …and {repairScan.broken.length - 60} more (they are repaired all the same).
                        </p>
                      )}
                    </div>
                  )}

                  {repairResult && !repairBusy && (
                    <div className="mt-2 rounded-lg border border-zinc-800 bg-black/40 p-2">
                      <p className="text-[11px] font-bold text-white">{repairResult.message}</p>
                      {(repairResult.results || [])
                        .filter((r) => r.ok && r.repaired?.length)
                        .slice(0, 20)
                        .map((r) => (
                          <p key={`fixed-${r.slug}-${r.episodeNumber}`} className="text-[11px] text-emerald-400">
                            ✓ {r.title} · Episode {r.episodeNumber}: {r.repaired.length} player(s) filled in
                          </p>
                        ))}
                      {(repairResult.results || [])
                        .filter((r) => r.skipped?.length || (!r.ok && r.error))
                        .slice(0, 20)
                        .map((r) => (
                          <p key={`manual-${r.slug}-${r.episodeNumber}`} className="text-[11px] text-amber-300">
                            ! {r.title || r.slug} · Episode {r.episodeNumber}:{" "}
                            {r.skipped?.[0]?.reason || r.error}{" "}
                            <span className="text-zinc-500">
                              — open it in the Episode Manager and paste the full link.
                            </span>
                          </p>
                        ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Content Cards Grid */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredList.map((item) => {
              const isMovie = item.contentType === "movie" || item.type === "Movie";
              return (
                <div
                  key={item.slug}
                  className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-md transition hover:border-zinc-700"
                >
                  <div className="flex gap-4 p-4">
                    <img
                      src={item.cover || "https://placehold.co/120x160/1a1a1a/orange?text=Poster"}
                      alt={item.title}
                      className="h-28 w-20 shrink-0 rounded-lg object-cover bg-zinc-900 border border-zinc-800"
                      onError={(e) => {
                        e.target.src = "https://placehold.co/120x160/1a1a1a/orange?text=Poster";
                      }}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            isMovie ? "bg-red-950 text-red-400 border border-red-800" : "bg-orange-950 text-orange-400 border border-orange-800"
                          }`}
                        >
                          {isMovie ? "MOVIE" : "SERIES"}
                        </span>
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                          {item.status}
                        </span>
                        {item.featured && (
                          <span className="rounded bg-amber-500/20 text-amber-400 px-1.5 py-0.5 text-[10px] font-bold">
                            ★ Featured
                          </span>
                        )}
                      </div>

                      <h3 className="mt-1.5 truncate text-sm font-bold text-white" title={item.title}>
                        {item.title}
                      </h3>
                      <p className="truncate text-xs text-zinc-400">{item.altTitle || item.slug}</p>
                      <p className="mt-2 text-xs text-zinc-400">
                        {isMovie
                          ? `Year: ${item.releaseYear}${(item.episodes?.length || 0) > 1 ? ` · ${item.episodes.length} Parts` : " · Full Movie"}`
                          : `${item.episodes?.length || 0} Episodes · S${item.totalSeasons || 1}`}
                      </p>
                    </div>
                  </div>

                  {/* Actions footer */}
                  <div className="flex flex-wrap items-center justify-between gap-1 border-t border-zinc-800/80 bg-zinc-900/50 p-2.5 text-xs">
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => handleTogglePatch(item.slug, "published", item.published === false)}
                        className={`rounded px-2 py-1 font-semibold ${
                          item.published !== false
                            ? "bg-emerald-950 text-emerald-400 border border-emerald-800"
                            : "bg-zinc-800 text-zinc-400"
                        }`}
                        title="Toggle visibility"
                      >
                        {item.published !== false ? "Published" : "Hidden"}
                      </button>
                      <button
                        onClick={() => handleTogglePatch(item.slug, "featured", !item.featured)}
                        className={`rounded px-2 py-1 font-semibold ${
                          item.featured
                            ? "bg-amber-950 text-amber-300 border border-amber-800"
                            : "bg-zinc-800 text-zinc-400"
                        }`}
                        title="Toggle featured"
                      >
                        {item.featured ? "Featured" : "Regular"}
                      </button>
                      <button
                        onClick={() =>
                          handleTogglePatch(
                            item.slug,
                            "contentType",
                            isMovie ? "series" : "movie"
                          )
                        }
                        className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 font-semibold text-zinc-300 hover:border-orange-500 hover:text-white"
                        title={isMovie ? "Move to Series" : "Move to Movies"}
                      >
                        {isMovie ? "→ Series" : "→ Movie"}
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      {!isMovie && (
                        <button
                          onClick={() => {
                            setSelectedSeriesSlug(item.slug);
                            setActiveTab("episodes");
                          }}
                          className="rounded bg-orange-600/80 px-2.5 py-1 text-xs font-bold text-white hover:bg-orange-600"
                        >
                          Episodes
                        </button>
                      )}
                      <button
                        onClick={() => startEdit(item)}
                        className="rounded bg-zinc-800 px-2 py-1 font-semibold text-zinc-200 hover:bg-zinc-700"
                      >
                        Edit
                      </button>
                      {item.cover ? (
                        <button
                          type="button"
                          onClick={() => handleClearImage(item.slug, "cover", "Poster")}
                          className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 font-semibold text-zinc-400 hover:text-red-300"
                          title="Remove this poster"
                        >
                          🖼✕
                        </button>
                      ) : null}
                      {item.banner ? (
                        <button
                          type="button"
                          onClick={() => handleClearImage(item.slug, "banner", "Banner")}
                          className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 font-semibold text-zinc-400 hover:text-red-300"
                          title="Remove this banner"
                        >
                          🖼▭✕
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() =>
                          handleDeleteChannelPost({
                            slug: item.slug,
                            all: true,
                            label: item.title,
                          })
                        }
                        className="rounded border border-red-900/60 bg-red-950/60 px-2 py-1 font-semibold text-red-300 hover:bg-red-900"
                        title="Delete this item's Telegram channel post(s)"
                      >
                        ✈️🗑
                      </button>
                      {confirmDeleteSlug === item.slug ? (
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => handleDelete(item.slug, item.title)}
                            className="rounded bg-red-600 px-2 py-1 font-bold text-white hover:bg-red-500"
                          >
                            Confirm?
                          </button>
                          <button
                            onClick={() => setConfirmDeleteSlug(null)}
                            className="rounded bg-zinc-800 px-1.5 py-1 text-zinc-400 hover:text-white"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setConfirmDeleteSlug(item.slug)}
                          className="rounded bg-red-950/80 px-2 py-1 font-semibold text-red-400 hover:bg-red-900"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {filteredList.length === 0 && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-12 text-center text-zinc-400">
              No series or movies found matching your filters.
            </div>
          )}
        </div>
      )}

      {/* TAB 3: ADD / EDIT CONTENT FORM + METADATA IMPORTER */}
      {activeTab === "add" && (
        <div className="space-y-6">
          {/* Metadata Importer Box */}
          <div className="rounded-2xl border border-orange-950/60 bg-gradient-to-br from-zinc-950 to-orange-950/20 p-5 shadow-lg">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h2 className="text-sm font-bold uppercase tracking-wider text-orange-400">
                  ⚡ Fast Multi-Site Metadata Importer (No API Key / No Login Needed)
                </h2>
                <p className="text-xs text-zinc-400">
                  Search by English, Pinyin/Chinese name, or direct MAL/AniList link — auto-fills title, poster, banner, rating, categories (Action, Adventure, etc.), year, studio &amp; synopsis.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: "all", label: "⚡ All Free Sites", activeClass: "bg-orange-600 text-white shadow-orange-950/60 shadow" },
                  { id: "anilist", label: "AniList", activeClass: "bg-blue-600 text-white" },
                  { id: "mal", label: "MyAnimeList", activeClass: "bg-purple-600 text-white" },
                  { id: "kitsu", label: "Kitsu", activeClass: "bg-rose-600 text-white" },
                  { id: "shikimori", label: "Shikimori", activeClass: "bg-emerald-600 text-white" },
                  { id: "bangumi", label: "Bangumi (Donghua)", activeClass: "bg-pink-600 text-white" },
                  { id: "tvmaze", label: "TVMaze", activeClass: "bg-teal-600 text-white" },
                  { id: "trakt", label: "Trakt", activeClass: "bg-red-600 text-white" },
                ].map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setImportProvider(p.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                      importProvider === p.id
                        ? p.activeClass
                        : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-xl border border-emerald-900/40 bg-emerald-950/10 p-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                Page scraper
              </span>
              <span className="text-[10px] text-zinc-500">
                WeTV · iQIYI · Youku · Tencent · any donghua page — reads the title and poster the page
                actually shows when the APIs have nothing.
              </span>
              <button
                type="button"
                onClick={() => setImportProvider("page")}
                className={`ml-auto rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                  importProvider === "page"
                    ? "bg-emerald-600 text-white"
                    : "bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
                }`}
              >
                🖼️ Read a page
              </button>
            </div>

            <form onSubmit={handleImportSearch} className="mt-4 space-y-2">
              <div className="flex gap-2">
              {importProvider === "page" ? (
                // A pasted page source can be megabytes of HTML: it needs a real
                // box, not a one-line input.
                <textarea
                  rows={4}
                  placeholder="Paste the page link (e.g. https://wetv.vip/en/album/i1rja22ai2xfz79) — or its view-source HTML…"
                  className={`${inputClass} min-w-0 flex-1 font-mono text-[10px]`}
                  value={importQuery}
                  onChange={(e) => setImportQuery(e.target.value)}
                />
              ) : (
              <input
                type="text"
                placeholder={
                  importProvider === "all"
                    ? "Search across ALL free sites at once (e.g. Battle Through the Heavens, Renegade Immortal, Tales of Herding Gods)..."
                    : importProvider === "mal"
                    ? "Search MyAnimeList or paste https://myanimelist.net/anime/... link..."
                    : importProvider === "bangumi"
                    ? "Search Bangumi.tv (Chinese/English Donghua, e.g. Shrouding the Heavens, 遮天, Sword of Coming)..."
                    : importProvider === "page"
                    ? "Paste the page link (e.g. https://wetv.vip/en/album/i1rja22ai2xfz79) — or its view-source HTML..."
                    : `Search ${importProvider.toUpperCase()} (e.g. Soul Land, Perfect World, Throne of Seal)...`
                }
                className={inputClass}
                value={importQuery}
                onChange={(e) => setImportQuery(e.target.value)}
              />
              )}
              <button
                type="submit"
                disabled={importLoading}
                className="whitespace-nowrap rounded-lg bg-orange-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-orange-500 disabled:opacity-50"
              >
                {importLoading ? (importProvider === "page" ? "Reading…" : "Searching...") : importProvider === "page" ? "Read page" : "Search & Fetch"}
              </button>
              </div>
              {importProvider === "page" && (
                <p className="text-[10px] text-zinc-500">
                  Only the facts the page shows are used (title, poster, blurb, year, genres, episode
                  count). If the server is blocked by the site, open the page in your browser, use{" "}
                  <em>view-source</em> and paste the HTML — nothing is ever invented.
                </p>
              )}
            </form>

            {/* Results Grid */}
            {importResults.length > 0 && (
              <div className="mt-4 grid gap-3 max-h-[28rem] overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                {importResults.map((item, idx) => (
                  <div
                    key={`${item.source || "src"}-${item.sourceId || idx}-${idx}`}
                    className="flex gap-3 rounded-xl border border-zinc-800 bg-zinc-900/90 p-3 items-center justify-between hover:border-orange-500/40 transition"
                  >
                    <img
                      src={item.cover || "https://placehold.co/80x120/1a1a1a/orange?text=No+Img"}
                      alt={item.title}
                      className="h-20 w-14 rounded-lg object-cover shrink-0 bg-zinc-800"
                      onError={(e) => (e.target.src = "https://placehold.co/80x120/1a1a1a/orange?text=No+Img")}
                    />
                    <div className="flex-1 min-w-0 text-left space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-block rounded bg-zinc-800 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide text-orange-400">
                          {item.source || "Info"}
                        </span>
                        <span className="text-[10px] font-semibold text-amber-400">
                          ★ {item.rating || "9.0"}
                        </span>
                      </div>
                      <p className="truncate text-xs font-bold text-white" title={item.title}>
                        {item.title}
                      </p>
                      <p className="text-[11px] text-zinc-400">
                        {item.releaseYear} · {item.type} · {item.status || "Ongoing"}
                      </p>
                      <p
                        className="truncate text-[10px] text-emerald-400/90"
                        title={(item.genres || []).join(", ")}
                      >
                        {(item.genres || []).slice(0, 4).join(", ")}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => applyImportResult(item)}
                      className="shrink-0 rounded-lg bg-orange-600 px-3 py-2 text-xs font-bold text-white hover:bg-orange-500 shadow"
                    >
                      Use This
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Form */}
          <form onSubmit={handleSaveContent} className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6 space-y-6">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
              <div>
                <h2 className="text-lg font-black text-white">
                  {isEditing ? `Edit: ${form.title}` : "Create New Donghua Entry"}
                </h2>
                <p className="text-xs text-zinc-400">Fill standard fields with live image previews.</p>
              </div>

              {isEditing && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:bg-zinc-800"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            {/* Content Type Selector */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className={labelClass}>Content Type</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setForm((p) => ({ ...p, contentType: "series", type: "3D Donghua" }))}
                    className={`rounded-lg py-2.5 text-xs font-bold border transition ${
                      form.contentType === "series"
                        ? "border-orange-500 bg-orange-950/60 text-orange-400"
                        : "border-zinc-800 bg-zinc-900 text-zinc-400"
                    }`}
                  >
                    📺 Series (Episodes)
                  </button>
                  <button
                    type="button"
                    onClick={() => setForm((p) => ({ ...p, contentType: "movie", type: "Movie", status: "Completed" }))}
                    className={`rounded-lg py-2.5 text-xs font-bold border transition ${
                      form.contentType === "movie"
                        ? "border-red-500 bg-red-950/60 text-red-400"
                        : "border-zinc-800 bg-zinc-900 text-zinc-400"
                    }`}
                  >
                    🎬 Standalone Movie
                  </button>
                </div>
              </div>

              <div>
                <label className={labelClass}>Status</label>
                <select
                  className={inputClass}
                  value={form.status}
                  onChange={(e) => setForm((p) => ({ ...p, status: e.target.value }))}
                >
                  <option value="Ongoing">Ongoing</option>
                  <option value="Completed">Completed</option>
                  <option value="Upcoming">Upcoming</option>
                </select>
              </div>
            </div>

            {/* Titles & Slug */}
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className={labelClass}>Donghua Title *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Battle Through the Heavens Season 5"
                  className={inputClass}
                  value={form.title}
                  onChange={(e) => handleTitleChange(e.target.value)}
                />
              </div>

              <div>
                <label className={labelClass}>URL Slug *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. battle-through-the-heavens-season-5"
                  className={inputClass}
                  value={form.slug}
                  onChange={(e) => setForm((p) => ({ ...p, slug: slugify(e.target.value) }))}
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelClass}>Alternative / Chinese Title</label>
                <input
                  type="text"
                  placeholder="e.g. Doupo Cangqiong: Nian Fan"
                  className={inputClass}
                  value={form.altTitle || ""}
                  onChange={(e) => setForm((p) => ({ ...p, altTitle: e.target.value }))}
                />
              </div>

              <div>
                <label className={labelClass}>Animation Studio</label>
                <input
                  type="text"
                  placeholder="e.g. Motion Magic, Foch Film, Sparkly Key"
                  className={inputClass}
                  value={form.studio || ""}
                  onChange={(e) => setForm((p) => ({ ...p, studio: e.target.value }))}
                />
              </div>
            </div>

            {/* Poster & Banner URLs with Previews */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelClass}>Poster Cover URL</label>
                <input
                  type="url"
                  placeholder="https://... poster image URL"
                  className={inputClass}
                  value={form.cover || ""}
                  onChange={(e) => setForm((p) => ({ ...p, cover: e.target.value }))}
                />
                {form.cover && (
                  <div className="mt-2 flex items-center gap-3">
                    <img
                      src={form.cover}
                      alt="Cover Preview"
                      className="h-24 w-16 rounded object-cover border border-zinc-700 bg-zinc-900"
                      onError={(e) => (e.target.style.display = "none")}
                    />
                    <div className="flex flex-col gap-1">
                      <span className="text-xs text-zinc-400">Live Poster Preview</span>
                      <button
                        type="button"
                        onClick={() => setForm((p) => ({ ...p, cover: "" }))}
                        className="w-fit rounded border border-red-900/60 bg-red-950/50 px-2 py-1 text-[11px] font-semibold text-red-300 hover:bg-red-900"
                      >
                        ✕ Remove poster
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className={labelClass}>Hero Banner URL</label>
                <input
                  type="url"
                  placeholder="https://... wide hero banner image URL"
                  className={inputClass}
                  value={form.banner || ""}
                  onChange={(e) => setForm((p) => ({ ...p, banner: e.target.value }))}
                />
                {form.banner && (
                  <div className="mt-2 flex items-center gap-3">
                    <img
                      src={form.banner}
                      alt="Banner Preview"
                      className="h-16 w-32 rounded object-cover border border-zinc-700 bg-zinc-900"
                      onError={(e) => (e.target.style.display = "none")}
                    />
                    <div className="flex flex-col gap-1">
                      <span className="text-xs text-zinc-400">Live Banner Preview</span>
                      <button
                        type="button"
                        onClick={() => setForm((p) => ({ ...p, banner: "" }))}
                        className="w-fit rounded border border-red-900/60 bg-red-950/50 px-2 py-1 text-[11px] font-semibold text-red-300 hover:bg-red-900"
                      >
                        ✕ Remove banner
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Genres & Details */}
            <div className="space-y-3">
              <div className="grid gap-4 sm:grid-cols-4">
                <div className="sm:col-span-2">
                  <label className={labelClass}>Categories / Genres (Comma Separated)</label>
                  <input
                    type="text"
                    placeholder="Action, Adventure, Cultivation, Fantasy, Martial Arts"
                    className={inputClass}
                    value={genreInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setGenreInput(val);
                      setForm((p) => ({
                        ...p,
                        genres: val
                          .split(",")
                          .map((g) => g.trim())
                          .filter(Boolean),
                      }));
                    }}
                  />
                </div>

                <div>
                  <label className={labelClass}>Release Year</label>
                  <input
                    type="number"
                    className={inputClass}
                    value={form.releaseYear}
                    onChange={(e) => setForm((p) => ({ ...p, releaseYear: Number(e.target.value) }))}
                  />
                </div>

                <div>
                  <label className={labelClass}>Rating Score (1-10)</label>
                  <input
                    type="text"
                    placeholder="9.0"
                    className={inputClass}
                    value={form.rating ?? "9.0"}
                    onChange={(e) => setForm((p) => ({ ...p, rating: e.target.value }))}
                  />
                </div>
              </div>

              {/* Quick Category / Genre Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-zinc-500 mr-1">Categories:</span>
                {[
                  "Action",
                  "Adventure",
                  "Cultivation",
                  "Fantasy",
                  "Martial Arts",
                  "Romance",
                  "Sci-Fi",
                  "Historical",
                  "Supernatural",
                  "Comedy",
                  "Mystery",
                  "Drama",
                ].map((cat) => {
                  const activeGenres = genreInput
                    .split(",")
                    .map((g) => g.trim())
                    .filter(Boolean);
                  const isSelected = activeGenres.some(
                    (g) => g.toLowerCase() === cat.toLowerCase()
                  );
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        const next = isSelected
                          ? activeGenres.filter((g) => g.toLowerCase() !== cat.toLowerCase())
                          : [...activeGenres, cat];
                        const nextStr = next.join(", ");
                        setGenreInput(nextStr);
                        setForm((p) => ({ ...p, genres: next }));
                      }}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold border transition ${
                        isSelected
                          ? "border-orange-500 bg-orange-600/20 text-orange-300"
                          : "border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                      }`}
                    >
                      {isSelected ? `✓ ${cat}` : `+ ${cat}`}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-4">
              <div>
                <label className={labelClass}>Animation Format / Type</label>
                <select
                  className={inputClass}
                  value={form.contentType === "movie" ? "Movie" : form.type || "3D Donghua"}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "Movie") {
                      setForm((p) => ({ ...p, contentType: "movie", type: "Movie", status: "Completed" }));
                    } else {
                      setForm((p) => ({ ...p, contentType: "series", type: val }));
                    }
                  }}
                >
                  <option value="3D Donghua">3D Donghua</option>
                  <option value="2D Donghua">2D Donghua</option>
                  <option value="Anime">Anime (TV / ONA)</option>
                  <option value="Movie">Movie</option>
                </select>
              </div>

              <div>
                <label className={labelClass}>Subtitle Language</label>
                <select
                  className={inputClass}
                  value={form.subtitle || "English"}
                  onChange={(e) => setForm((p) => ({ ...p, subtitle: e.target.value }))}
                >
                  <option value="English">English</option>
                  <option value="Indonesian">Indonesian</option>
                  <option value="Both">Both (English & Indonesian)</option>
                </select>
              </div>

              <div>
                <label className={labelClass}>Default Video Quality</label>
                <select
                  className={inputClass}
                  value={form.quality || "4K"}
                  onChange={(e) => setForm((p) => ({ ...p, quality: e.target.value }))}
                >
                  <option value="4K">4K Ultra HD</option>
                  <option value="2K">2K QHD</option>
                  <option value="1080p">1080p Full HD</option>
                  <option value="720p">720p HD</option>
                  <option value="480p">480p SD</option>
                </select>
              </div>

              {form.contentType === "series" && (
                <div>
                  <label className={labelClass}>Total Seasons (For Series)</label>
                  <input
                    type="number"
                    min="1"
                    className={inputClass}
                    value={form.totalSeasons || 1}
                    onChange={(e) => setForm((p) => ({ ...p, totalSeasons: Number(e.target.value) }))}
                  />
                </div>
              )}
            </div>

            {/* Synopsis */}
            <div>
              <label className={labelClass}>Synopsis / Story Summary</label>
              <textarea
                rows={4}
                placeholder="Write compelling summary of the Donghua..."
                className={inputClass}
                value={form.synopsis || ""}
                onChange={(e) => setForm((p) => ({ ...p, synopsis: e.target.value }))}
              />
            </div>

            {/* MOVIE SERVERS CONFIG (if contentType === 'movie') */}
            {form.contentType === "movie" && (
              <div className="space-y-4 rounded-xl border border-red-950/80 bg-red-950/20 p-4">
                {/* Single Full Movie vs Multi-Part Movie Mode Selector */}
                <div className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-950/90 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-wider text-white">
                      🎞️ Movie Upload Structure
                    </h3>
                    <p className="text-[11px] text-zinc-400">
                      Split oversized feature films into Part 1, Part 2, Part 3... across any platform (Dailymotion, OK.ru, Rumble, Odysee) with zero upload-size limits.
                    </p>
                  </div>
                  <div className="flex shrink-0 rounded-lg border border-zinc-800 bg-zinc-900 p-1 gap-1">
                    <button
                      type="button"
                      onClick={() => handleSwitchMoviePartMode("single")}
                      className={`rounded-md px-3 py-1.5 text-xs font-bold transition ${
                        moviePartMode === "single"
                          ? "bg-red-600 text-white shadow"
                          : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      🎬 Single Full Movie
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSwitchMoviePartMode("multipart")}
                      className={`rounded-md px-3 py-1.5 text-xs font-bold transition ${
                        moviePartMode === "multipart"
                          ? "bg-gradient-to-r from-orange-600 to-red-600 text-white shadow"
                          : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      🧩 Multi-Part Movie ({movieParts.length} Parts)
                    </button>
                  </div>
                </div>

                {/* Multi-Part Tabs Bar (Only when in Multi-Part Mode) */}
                {moviePartMode === "multipart" && (
                  <div className="space-y-3 rounded-xl border border-orange-800/40 bg-zinc-950/80 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {movieParts.map((part, idx) => {
                          const isActive = idx === activeMoviePartIndex;
                          const filledCount = (part.servers || []).filter((s) =>
                            String(s?.embedUrl || "").trim()
                          ).length;
                          return (
                            <button
                              key={`mp-tab-${idx}`}
                              type="button"
                              onClick={() => {
                                setActiveMoviePartIndex(idx);
                                setMovieAnimexinUrl("");
                                setMovieAnimexinMirrors([]);
                                setMovieAnimexinStatus(null);
                              }}
                              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-extrabold transition ${
                                isActive
                                  ? "border-orange-500 bg-gradient-to-r from-orange-600 to-red-600 text-white shadow"
                                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-white"
                              }`}
                            >
                              <span>Part {part.number || idx + 1}</span>
                              <span
                                className={`rounded px-1.5 py-0.2 text-[10px] ${
                                  isActive
                                    ? "bg-black/30 text-white"
                                    : filledCount > 0
                                    ? "bg-emerald-950 text-emerald-400"
                                    : "bg-zinc-800 text-zinc-500"
                                }`}
                              >
                                {filledCount} srv
                              </span>
                            </button>
                          );
                        })}

                        <button
                          type="button"
                          onClick={handleAddMoviePart}
                          className="rounded-lg border border-dashed border-orange-500/60 bg-orange-950/30 px-3 py-1.5 text-xs font-extrabold text-orange-400 hover:bg-orange-900/40 hover:text-white transition"
                        >
                          + Add Part {movieParts.length + 1}
                        </button>
                      </div>

                      {movieParts.length > 2 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveMoviePart(activeMoviePartIndex)}
                          className="rounded-lg border border-red-900/60 bg-red-950/50 px-2.5 py-1 text-[11px] font-bold text-red-300 hover:bg-red-900/70 transition"
                        >
                          🗑 Remove Part {movieParts[activeMoviePartIndex]?.number || activeMoviePartIndex + 1}
                        </button>
                      )}
                    </div>

                    {/* Active Part Number & Optional Part Label */}
                    {movieParts[activeMoviePartIndex] && (
                      <div className="grid gap-3 sm:grid-cols-3 pt-1 border-t border-zinc-800/80">
                        <div>
                          <label className={labelClass}>Part Number</label>
                          <input
                            type="number"
                            min="1"
                            className={inputClass}
                            value={movieParts[activeMoviePartIndex].number}
                            onChange={(e) => {
                              const nextNum = Math.max(1, Number(e.target.value || 1));
                              setMovieParts((prev) =>
                                prev.map((p, i) =>
                                  i === activeMoviePartIndex ? { ...p, number: nextNum } : p
                                )
                              );
                            }}
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className={labelClass}>
                            Part Title / Label (Shown on Watch &amp; Movie Page)
                          </label>
                          <input
                            type="text"
                            placeholder={`e.g. Part ${movieParts[activeMoviePartIndex].number} — Opening Battle`}
                            className={inputClass}
                            value={movieParts[activeMoviePartIndex].title || ""}
                            onChange={(e) => {
                              const val = e.target.value;
                              setMovieParts((prev) =>
                                prev.map((p, i) =>
                                  i === activeMoviePartIndex ? { ...p, title: val } : p
                                )
                              );
                            }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Compact AnimeXin Scraper for Movies (targets Single Movie OR Active Part!) */}
                <div className="rounded-xl border border-emerald-800/50 bg-emerald-950/25 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-black uppercase tracking-wider text-emerald-400">
                      ⚡ AnimeXin Scraper{" "}
                      {moviePartMode === "multipart"
                        ? `(Auto-Fill into Part ${
                            movieParts[activeMoviePartIndex]?.number || activeMoviePartIndex + 1
                          })`
                        : "(Auto-Grab Dailymotion · Odysee · Rumble · Ok.ru Eng)"}
                    </span>
                    {movieAnimexinMirrors.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setMovieShowAllMirrors((v) => !v)}
                        className="text-[10px] font-bold text-orange-400 hover:underline"
                      >
                        {movieShowAllMirrors
                          ? "Hide All Mirrors"
                          : `View All ${movieAnimexinMirrors.length} Found Mirrors`}
                      </button>
                    )}
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="url"
                      placeholder={
                        moviePartMode === "multipart"
                          ? `Paste AnimeXin link for Part ${
                              movieParts[activeMoviePartIndex]?.number || activeMoviePartIndex + 1
                            }...`
                          : "Paste AnimeXin link e.g. https://animexin.dev/..."
                      }
                      value={movieAnimexinUrl}
                      onChange={(e) => setMovieAnimexinUrl(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleScrapeAnimexin("movie");
                        }
                      }}
                      className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={movieAnimexinBusy || !movieAnimexinUrl.trim()}
                      onClick={() => handleScrapeAnimexin("movie")}
                      className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white shadow hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {movieAnimexinBusy ? "Scraping..." : "⚡ Scrape Players"}
                    </button>
                  </div>

                  {/* Live inline status bar right below the Movie scraper */}
                  {renderAnimexinStatusBar(movieAnimexinStatus, "movie")}

                  {movieShowAllMirrors && movieAnimexinMirrors.length > 0 && (
                    <div className="max-h-44 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/90 p-2 space-y-1">
                      {movieAnimexinMirrors.map((m) => (
                        <div
                          key={`${m.index}-${m.embedUrl}`}
                          className="flex items-center justify-between gap-2 rounded px-2 py-1 text-[11px] hover:bg-zinc-900"
                        >
                          <span className="truncate text-zinc-300">
                            <strong className="text-zinc-500 mr-1">#{m.index}</strong>
                            {m.originalLabel}
                            {m.name && m.name !== m.originalLabel ? (
                              <span className="ml-1.5 text-emerald-400 font-semibold">→ {m.name}</span>
                            ) : null}
                          </span>
                          <button
                            type="button"
                            onClick={() => addSingleAnimexinMirror(m, "movie")}
                            className="shrink-0 rounded bg-zinc-800 px-2 py-0.5 text-[10px] font-bold text-emerald-400 hover:bg-emerald-600 hover:text-white"
                          >
                            + Add
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {moviePartMode === "single" ? (
                  <>
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-red-400">
                          🎬 Movie Streaming Servers
                        </h3>
                        <p className="text-[11px] text-zinc-400">
                          Paste a Dailymotion / OK.ru / Odysee / Rumble / YouTube link — or auto-fill with AnimeXin Scraper above and edit freely.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setForm((p) => ({
                            ...p,
                            streamingServers: [
                              ...p.streamingServers,
                              { name: `Server ${p.streamingServers.length + 1}`, embedUrl: "" },
                            ],
                          }))
                        }
                        className="rounded bg-red-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-red-500"
                      >
                        + Add Player Server
                      </button>
                    </div>

                    {form.streamingServers.map((srv, idx) => (
                      <div key={idx} className="flex gap-2 items-center">
                        <input
                          type="text"
                          placeholder="Server Name (e.g. Dailymotion (Fast HD))"
                          className="w-1/3 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
                          value={srv.name}
                          onChange={(e) => {
                            const copy = [...form.streamingServers];
                            copy[idx] = { ...copy[idx], name: e.target.value };
                            setForm((p) => ({ ...p, streamingServers: copy }));
                          }}
                        />
                        <input
                          type="url"
                          placeholder="Video link (Dailymotion / OK.ru / Rumble / Odysee / MP4)"
                          className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
                          value={srv.embedUrl}
                          onChange={(e) => {
                            const copy = [...form.streamingServers];
                            copy[idx] = { ...copy[idx], embedUrl: e.target.value };
                            setForm((p) => ({ ...p, streamingServers: copy }));
                          }}
                        />
                        {form.streamingServers.length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              const copy = form.streamingServers.filter((_, i) => i !== idx);
                              setForm((p) => ({ ...p, streamingServers: copy }));
                            }}
                            className="rounded bg-zinc-800 px-2.5 py-2 text-xs text-red-400 hover:bg-red-950"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    ))}
                  </>
                ) : (
                  /* Multi-Part Active Part Streaming + Per-Part Download Servers */
                  movieParts[activeMoviePartIndex] && (
                    <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5">
                      <div className="flex items-center justify-between">
                        <div>
                          <h3 className="text-xs font-bold uppercase tracking-wider text-orange-400">
                            🎬 Part {movieParts[activeMoviePartIndex].number || activeMoviePartIndex + 1} Streaming Servers
                          </h3>
                          <p className="text-[11px] text-zinc-400">
                            Add Dailymotion, OK.ru, Rumble, Odysee, YouTube, or direct MP4/HLS links for Part{" "}
                            {movieParts[activeMoviePartIndex].number || activeMoviePartIndex + 1}.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setMovieParts((prev) =>
                              prev.map((part, i) =>
                                i === activeMoviePartIndex
                                  ? {
                                      ...part,
                                      servers: [
                                        ...(part.servers || []),
                                        {
                                          name: `Server ${(part.servers?.length || 0) + 1}`,
                                          embedUrl: "",
                                          type: "embed",
                                        },
                                      ],
                                    }
                                  : part
                              )
                            )
                          }
                          className="rounded bg-orange-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-orange-500"
                        >
                          + Add Part {movieParts[activeMoviePartIndex].number || activeMoviePartIndex + 1} Server
                        </button>
                      </div>

                      {(movieParts[activeMoviePartIndex].servers || []).map((srv, idx) => (
                        <div key={idx} className="flex gap-2 items-center">
                          <input
                            type="text"
                            placeholder="Server Name (e.g. Dailymotion (Fast HD), OK.ru HD)"
                            className="w-1/3 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
                            value={srv.name}
                            onChange={(e) => {
                              const val = e.target.value;
                              setMovieParts((prev) =>
                                prev.map((part, i) => {
                                  if (i !== activeMoviePartIndex) return part;
                                  const copy = [...(part.servers || [])];
                                  copy[idx] = { ...copy[idx], name: val };
                                  return { ...part, servers: copy };
                                })
                              );
                            }}
                          />
                          <input
                            type="url"
                            placeholder={`Part ${
                              movieParts[activeMoviePartIndex].number || activeMoviePartIndex + 1
                            } video link (any platform)`}
                            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
                            value={srv.embedUrl}
                            onChange={(e) => {
                              const val = e.target.value;
                              setMovieParts((prev) =>
                                prev.map((part, i) => {
                                  if (i !== activeMoviePartIndex) return part;
                                  const copy = [...(part.servers || [])];
                                  copy[idx] = { ...copy[idx], embedUrl: val };
                                  return { ...part, servers: copy };
                                })
                              );
                            }}
                          />
                          {(movieParts[activeMoviePartIndex].servers || []).length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setMovieParts((prev) =>
                                  prev.map((part, i) => {
                                    if (i !== activeMoviePartIndex) return part;
                                    return {
                                      ...part,
                                      servers: (part.servers || []).filter((_, j) => j !== idx),
                                    };
                                  })
                                );
                              }}
                              className="rounded bg-zinc-800 px-2.5 py-2 text-xs text-red-400 hover:bg-red-950"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      ))}

                      {/* Optional Per-Part Download Links */}
                      <div className="pt-3 border-t border-zinc-800/80">
                        <div className="flex items-center justify-between mb-2">
                          <div>
                            <h4 className="text-[11px] font-bold uppercase tracking-wider text-orange-300">
                              ⬇️ Part {movieParts[activeMoviePartIndex].number || activeMoviePartIndex + 1} Download Links (Optional)
                            </h4>
                            <p className="text-[10px] text-zinc-500">
                              Leave empty if you prefer a single Full-Movie download link below.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setMovieParts((prev) =>
                                prev.map((part, i) =>
                                  i === activeMoviePartIndex
                                    ? {
                                        ...part,
                                        downloadServers: [
                                          ...(part.downloadServers || []),
                                          {
                                            name: `Part ${part.number || i + 1} Download`,
                                            url: "",
                                            quality: "1080p",
                                            type: "direct",
                                            format: "MKV",
                                          },
                                        ],
                                      }
                                    : part
                                )
                              )
                            }
                            className="rounded border border-orange-600/50 bg-orange-950/40 px-2.5 py-1 text-[11px] font-bold text-orange-300 hover:bg-orange-900/50"
                          >
                            + Add Part {movieParts[activeMoviePartIndex].number || activeMoviePartIndex + 1} Download
                          </button>
                        </div>

                        {(movieParts[activeMoviePartIndex].downloadServers || []).map((dl, idx) => (
                          <div key={idx} className="grid grid-cols-12 gap-2 mb-2 items-center">
                            <input
                              type="text"
                              placeholder="Source Name (e.g. Part 1 Telegram)"
                              className="col-span-3 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
                              value={dl.name}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMovieParts((prev) =>
                                  prev.map((part, i) => {
                                    if (i !== activeMoviePartIndex) return part;
                                    const copy = [...(part.downloadServers || [])];
                                    copy[idx] = { ...copy[idx], name: val };
                                    return { ...part, downloadServers: copy };
                                  })
                                );
                              }}
                            />
                            <input
                              type="url"
                              placeholder="Target Download URL"
                              className="col-span-5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
                              value={dl.url}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMovieParts((prev) =>
                                  prev.map((part, i) => {
                                    if (i !== activeMoviePartIndex) return part;
                                    const copy = [...(part.downloadServers || [])];
                                    copy[idx] = { ...copy[idx], url: val };
                                    return { ...part, downloadServers: copy };
                                  })
                                );
                              }}
                            />
                            <select
                              className="col-span-2 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-2 text-xs text-white"
                              value={dl.quality}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMovieParts((prev) =>
                                  prev.map((part, i) => {
                                    if (i !== activeMoviePartIndex) return part;
                                    const copy = [...(part.downloadServers || [])];
                                    copy[idx] = { ...copy[idx], quality: val };
                                    return { ...part, downloadServers: copy };
                                  })
                                );
                              }}
                            >
                              <option value="4K">4K</option>
                              <option value="2K">2K</option>
                              <option value="1080p">1080p</option>
                              <option value="720p">720p</option>
                              <option value="480p">480p</option>
                            </select>
                            <button
                              type="button"
                              onClick={() => {
                                setMovieParts((prev) =>
                                  prev.map((part, i) => {
                                    if (i !== activeMoviePartIndex) return part;
                                    return {
                                      ...part,
                                      downloadServers: (part.downloadServers || []).filter(
                                        (_, j) => j !== idx
                                      ),
                                    };
                                  })
                                );
                              }}
                              className="col-span-2 rounded bg-zinc-800 py-2 text-xs text-red-400 hover:bg-red-950"
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )
                )}

                {/* Full Movie Download Servers (Shared across movie / detail page) */}
                <div className="pt-3 border-t border-red-950">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-red-400">
                      ⬇️ {moviePartMode === "multipart" ? "Full Movie Download Servers (Shared)" : "Movie Download Servers"}
                    </h3>
                    <button
                      type="button"
                      onClick={() =>
                        setForm((p) => ({
                          ...p,
                          downloadServers: [
                            ...p.downloadServers,
                            { name: "Direct Download", url: "", quality: "1080p", type: "direct", format: "MKV" },
                          ],
                        }))
                      }
                      className="rounded bg-red-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-red-500"
                    >
                      + Add Download Server
                    </button>
                  </div>

                  {form.downloadServers.map((dl, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 mb-2 items-center">
                      <input
                        type="text"
                        placeholder="Source Name (e.g. Telegram Channel)"
                        className="col-span-3 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
                        value={dl.name}
                        onChange={(e) => {
                          const copy = [...form.downloadServers];
                          copy[idx].name = e.target.value;
                          setForm((p) => ({ ...p, downloadServers: copy }));
                        }}
                      />
                      <input
                        type="url"
                        placeholder="Target Download URL"
                        className="col-span-5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
                        value={dl.url}
                        onChange={(e) => {
                          const copy = [...form.downloadServers];
                          copy[idx].url = e.target.value;
                          setForm((p) => ({ ...p, downloadServers: copy }));
                        }}
                      />
                      <select
                        className="col-span-2 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-2 text-xs text-white"
                        value={dl.quality}
                        onChange={(e) => {
                          const copy = [...form.downloadServers];
                          copy[idx].quality = e.target.value;
                          setForm((p) => ({ ...p, downloadServers: copy }));
                        }}
                      >
                        <option value="4K">4K</option>
                        <option value="2K">2K</option>
                        <option value="1080p">1080p</option>
                        <option value="720p">720p</option>
                        <option value="480p">480p</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          const copy = form.downloadServers.filter((_, i) => i !== idx);
                          setForm((p) => ({ ...p, downloadServers: copy }));
                        }}
                        className="col-span-2 rounded bg-zinc-800 py-2 text-xs text-red-400 hover:bg-red-950"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Checkboxes */}
            <div className="flex flex-wrap gap-6 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
              <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-zinc-300">
                <input
                  type="checkbox"
                  checked={form.featured}
                  onChange={(e) => setForm((p) => ({ ...p, featured: e.target.checked }))}
                  className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                />
                Mark as Featured Banner
              </label>

              <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-zinc-300">
                <input
                  type="checkbox"
                  checked={form.published}
                  onChange={(e) => setForm((p) => ({ ...p, published: e.target.checked }))}
                  className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                />
                Publish to Website Immediately
              </label>

              <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-orange-400">
                <input
                  type="checkbox"
                  checked={form.announceTelegram}
                  onChange={(e) => setForm((p) => ({ ...p, announceTelegram: e.target.checked }))}
                  className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                />
                🚀 Broadcast Telegram Announcement on Save
              </label>
            </div>

            {/* Submit */}
            <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={resetForm}
                className="rounded-lg border border-zinc-700 bg-zinc-900 px-5 py-2.5 text-xs font-bold text-zinc-300 hover:bg-zinc-800"
              >
                Clear Fields
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-gradient-to-r from-orange-600 to-red-600 px-7 py-2.5 text-xs font-bold text-white shadow-lg shadow-orange-600/30 hover:from-orange-500 hover:to-red-500 disabled:opacity-50"
              >
                {busy ? "Saving..." : isEditing ? "Save Changes" : "Create Content"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 4: EPISODE MANAGER */}
      {activeTab === "episodes" && (
        <div className="space-y-6">
          {/* Series Selection Banner */}
          <div className="flex flex-col gap-3 rounded-2xl border border-zinc-800 bg-zinc-950 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <label className={labelClass}>Select Series to Manage Episodes</label>
              <select
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-sm font-bold text-white focus:outline-none focus:border-orange-500 sm:w-80"
                value={selectedSeriesSlug}
                onChange={(e) => {
                  setSelectedSeriesSlug(e.target.value);
                  startAddEpisode();
                }}
              >
                {seriesList
                  .filter((s) => s.contentType !== "movie" && s.type !== "Movie")
                  .map((s) => (
                    <option key={s.slug} value={s.slug}>
                      {s.title} ({s.episodes?.length || 0} eps)
                    </option>
                  ))}
              </select>
            </div>

            {selectedSeries && (
              <div className="flex items-center gap-3">
                <span className="text-xs text-zinc-400">
                  Total Episodes: <strong className="text-white">{selectedSeries.episodes?.length || 0}</strong>
                </span>
                <button
                  type="button"
                  onClick={startAddEpisode}
                  className="rounded-lg bg-orange-600 px-4 py-2 text-xs font-bold text-white hover:bg-orange-500 shadow-md shadow-orange-600/20"
                >
                  + Add New Episode
                </button>
              </div>
            )}
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
          {/* Existing Episodes List (Newest -> Oldest so latest episodes appear at the top) */}
            <div className="lg:col-span-5 space-y-3 rounded-2xl border border-zinc-800 bg-zinc-950 p-5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-orange-400">
                  Episode List ({selectedSeries?.episodes?.length || 0})
                </h3>
                <span className="text-[10px] text-zinc-500">Newest first</span>
              </div>

              <div className="max-h-[600px] overflow-y-auto space-y-2 pr-1">
                {(selectedSeries?.episodes || [])
                  .map((ep, idx) => ({ ep, idx }))
                  .sort((a, b) => Number(b.ep.number || 0) - Number(a.ep.number || 0))
                  .map(({ ep, idx }) => (
                  <div
                    key={ep.number}
                    className={`flex items-center justify-between gap-2 rounded-xl border p-3 transition ${
                      editingEpIndex === idx
                        ? "border-orange-500 bg-orange-950/20"
                        : "border-zinc-800 bg-zinc-900/60 hover:border-zinc-700"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-orange-600/20 px-2 py-0.5 text-xs font-black text-orange-400">
                          EP {ep.number}
                        </span>
                        <span className="truncate text-xs font-bold text-white">
                          {ep.title || `Episode ${ep.number}`}
                        </span>
                        {brokenPlayerCount(ep) > 0 && (
                          <span
                            className="shrink-0 rounded bg-red-950 px-1.5 py-0.5 text-[9px] font-black text-red-300"
                            title="These player links have no video id, so they cannot play. Open the episode and paste the full link."
                          >
                            {brokenPlayerCount(ep)} broken
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-zinc-400">
                        {(() => {
                          const { timestampMs, customLabel } = resolveEpisodeReleaseInfo(
                            ep,
                            selectedSeries?.updatedAt || selectedSeries?.createdAt
                          );
                          const liveTime = customLabel || (timestampMs ? formatLiveReleaseTime(timestampMs) : "Recent");
                          return `${liveTime} · ${ep.servers?.length || 0} Servers · 👁 ${Number(ep.views || 0).toLocaleString()} Views · ${ep.quality || "4K"}`;
                        })()}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => startEditEpisode(ep, idx)}
                        className="rounded bg-zinc-800 px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:bg-zinc-700"
                      >
                        Edit
                      </button>
                      {ep.telegramMessageId ? (
                        <button
                          type="button"
                          onClick={() =>
                            handleDeleteChannelPost({
                              slug: selectedSeriesSlug,
                              episodeNumber: ep.number,
                              label: `${selectedSeries?.title || selectedSeriesSlug} Ep ${ep.number}`,
                            })
                          }
                          className="rounded border border-red-900/60 bg-red-950/60 px-2 py-1 text-xs font-semibold text-red-300 hover:bg-red-900"
                          title="Delete this episode's Telegram channel post"
                        >
                          ✈️🗑
                        </button>
                      ) : null}
                      {confirmDeleteEp === ep.number ? (
                        <>
                          <button
                            onClick={() => handleDeleteEpisode(ep.number)}
                            className="rounded bg-red-600 px-2 py-1 text-xs font-bold text-white hover:bg-red-500"
                          >
                            Confirm?
                          </button>
                          <button
                            onClick={() => setConfirmDeleteEp(null)}
                            className="rounded bg-zinc-800 px-1.5 py-1 text-xs text-zinc-400 hover:text-white"
                          >
                            ✕
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => setConfirmDeleteEp(ep.number)}
                          className="rounded bg-red-950/80 px-2 py-1 text-xs font-semibold text-red-400 hover:bg-red-900"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>
                ))}

                {(!selectedSeries?.episodes || selectedSeries.episodes.length === 0) && (
                  <p className="p-6 text-center text-xs text-zinc-500">
                    No episodes added yet. Use the form to add Episode 1.
                  </p>
                )}
              </div>
            </div>

            {/* Visual Episode Editor Form */}
            <form
              onSubmit={handleSaveEpisode}
              className="lg:col-span-7 space-y-5 rounded-2xl border border-zinc-800 bg-zinc-950 p-6"
            >
              <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                <h3 className="text-sm font-black text-white">
                  {editingEpIndex >= 0
                    ? `Edit Episode ${currentEpisodeForm.number}`
                    : `Add Episode ${currentEpisodeForm.number}`}
                </h3>
                {editingEpIndex >= 0 && (
                  <button
                    type="button"
                    onClick={startAddEpisode}
                    className="text-xs text-orange-400 hover:underline"
                  >
                    Switch to Add New
                  </button>
                )}
              </div>

              {/* Episode basics */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className={labelClass}>Ep Number *</label>
                  <input
                    type="number"
                    required
                    min="1"
                    className={inputClass}
                    value={currentEpisodeForm.number}
                    onChange={(e) =>
                      setCurrentEpisodeForm((p) => ({ ...p, number: Number(e.target.value) }))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass}>Season</label>
                  <input
                    type="number"
                    min="1"
                    className={inputClass}
                    value={currentEpisodeForm.season}
                    onChange={(e) =>
                      setCurrentEpisodeForm((p) => ({ ...p, season: Number(e.target.value) }))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass}>Subtitle</label>
                  <select
                    className={inputClass}
                    value={currentEpisodeForm.subtitle}
                    onChange={(e) =>
                      setCurrentEpisodeForm((p) => ({ ...p, subtitle: e.target.value }))
                    }
                  >
                    <option value="English">English</option>
                    <option value="Indonesian">Indonesian</option>
                    <option value="Both">Both</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Quality</label>
                  <select
                    className={inputClass}
                    value={currentEpisodeForm.quality}
                    onChange={(e) =>
                      setCurrentEpisodeForm((p) => ({ ...p, quality: e.target.value }))
                    }
                  >
                    <option value="4K">4K</option>
                    <option value="2K">2K</option>
                    <option value="1080p">1080p</option>
                    <option value="720p">720p</option>
                  </select>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelClass}>Episode Title</label>
                  <input
                    type="text"
                    placeholder="e.g. Awakening at the Summit"
                    className={inputClass}
                    value={currentEpisodeForm.title}
                    onChange={(e) =>
                      setCurrentEpisodeForm((p) => ({ ...p, title: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className={labelClass}>Release Date &amp; Time (Auto if empty)</label>
                    {currentEpisodeForm.releaseDate ? (
                      <button
                        type="button"
                        onClick={() =>
                          setCurrentEpisodeForm((p) => ({
                            ...p,
                            releaseDate: "",
                            releasedAt: "",
                          }))
                        }
                        className="text-[10px] font-bold text-orange-400 hover:underline"
                      >
                        ↺ Reset to Now (Auto)
                      </button>
                    ) : (
                      <span className="text-[10px] font-bold text-emerald-400">
                        ⚡ Auto Real-Time
                      </span>
                    )}
                  </div>
                  <input
                    type="datetime-local"
                    className={inputClass}
                    value={currentEpisodeForm.releaseDate || ""}
                    onChange={(e) =>
                      setCurrentEpisodeForm((p) => ({
                        ...p,
                        releaseDate: e.target.value,
                        releasedAt: "",
                      }))
                    }
                  />
                  <p className="text-[10px] text-zinc-500">
                    Leave empty to use real current time — automatically updates live:{" "}
                    <span className="text-zinc-300">Just now → 4m ago → 2h ago → Yesterday → 3d ago</span>.
                    Or pick any custom release date/time above.
                  </p>
                </div>
              </div>

              {/* Streaming Video Servers Section */}
              <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
                {/* Compact AnimeXin Scraper for Episodes */}
                <div className="rounded-xl border border-emerald-800/50 bg-emerald-950/25 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-black uppercase tracking-wider text-emerald-400">
                      ⚡ AnimeXin Scraper (Dailymotion · Odysee · Rumble · Ok.ru Eng)
                    </span>
                    {epAnimexinMirrors.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setEpShowAllMirrors((v) => !v)}
                        className="text-[10px] font-bold text-orange-400 hover:underline"
                      >
                        {epShowAllMirrors
                          ? "Hide All Mirrors"
                          : `View All ${epAnimexinMirrors.length} Found Mirrors`}
                      </button>
                    )}
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="url"
                      placeholder="Paste AnimeXin link e.g. https://animexin.dev/ancient-god-sovereign-episode-39-indonesia-english-sub/"
                      value={epAnimexinUrl}
                      onChange={(e) => setEpAnimexinUrl(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleScrapeAnimexin("episode");
                        }
                      }}
                      className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={epAnimexinBusy || !epAnimexinUrl.trim()}
                      onClick={() => handleScrapeAnimexin("episode")}
                      className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white shadow hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {epAnimexinBusy ? "Scraping..." : "⚡ Scrape Players"}
                    </button>
                  </div>

                  {/* Live inline status bar right below the Episode scraper */}
                  {renderAnimexinStatusBar(epAnimexinStatus, "episode")}

                  <p className="text-[10px] text-zinc-400">
                    Auto-extracts Dailymotion AX as <strong className="text-zinc-200">Dailymotion (Fast HD)</strong>, Odysee AX as{" "}
                    <strong className="text-zinc-200">ODYSEE</strong>, and Rumble AX as{" "}
                    <strong className="text-zinc-200">Rumble</strong> directly into your editable Video Player Servers below.
                  </p>

                  {epShowAllMirrors && epAnimexinMirrors.length > 0 && (
                    <div className="max-h-44 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/90 p-2 space-y-1">
                      {epAnimexinMirrors.map((m) => (
                        <div
                          key={`${m.index}-${m.embedUrl}`}
                          className="flex items-center justify-between gap-2 rounded px-2 py-1 text-[11px] hover:bg-zinc-900"
                        >
                          <span className="truncate text-zinc-300">
                            <strong className="text-zinc-500 mr-1">#{m.index}</strong>
                            {m.originalLabel}
                            {m.name && m.name !== m.originalLabel ? (
                              <span className="ml-1.5 text-emerald-400 font-semibold">→ {m.name}</span>
                            ) : null}
                          </span>
                          <button
                            type="button"
                            onClick={() => addSingleAnimexinMirror(m, "episode")}
                            className="shrink-0 rounded bg-zinc-800 px-2 py-0.5 text-[10px] font-bold text-emerald-400 hover:bg-emerald-600 hover:text-white"
                          >
                            + Add
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-orange-400">
                      📺 Video Player Servers
                    </h4>
                    <p className="text-[11px] text-zinc-400">
                      Paste a Dailymotion / Odysee / Rumble / YouTube link — or auto-fill with AnimeXin Scraper above and edit freely.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setCurrentEpisodeForm((p) => ({
                        ...p,
                        servers: [
                          ...p.servers,
                          { name: `Server ${p.servers.length + 1}`, embedUrl: "", type: "embed" },
                        ],
                      }))
                    }
                    className="rounded bg-orange-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-orange-500"
                  >
                    + Add Player Server
                  </button>
                </div>

                {currentEpisodeForm.servers.map((srv, idx) => (
                  <div key={idx} className="flex gap-2 items-center">
                    <input
                      type="text"
                      placeholder="Server Name (e.g. Server 1 HD)"
                      className="w-1/3 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white"
                      value={srv.name}
                      onChange={(e) => {
                        const copy = [...currentEpisodeForm.servers];
                        copy[idx].name = e.target.value;
                        setCurrentEpisodeForm((p) => ({ ...p, servers: copy }));
                      }}
                    />
                    <div className="flex-1 space-y-1">
                      <input
                        type="url"
                        placeholder="Video link (Dailymotion auto-converted)"
                        className={`w-full rounded-lg border bg-zinc-950 px-3 py-2 text-xs text-white ${
                          isIncompletePlayerUrl(srv.embedUrl) ? "border-red-600" : "border-zinc-800"
                        }`}
                        value={srv.embedUrl}
                        onChange={(e) => {
                          const copy = [...currentEpisodeForm.servers];
                          copy[idx].embedUrl = e.target.value;
                          setCurrentEpisodeForm((p) => ({ ...p, servers: copy }));
                        }}
                      />
                      {/* The "half URL" is shown while it is being typed, so an
                          id-less player is never saved by accident. */}
                      {isIncompletePlayerUrl(srv.embedUrl) && (
                        <p className="text-[10px] font-semibold text-red-400">
                          This link has no video id, so it cannot play — paste the full link.
                        </p>
                      )}
                    </div>
                    {currentEpisodeForm.servers.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          const copy = currentEpisodeForm.servers.filter((_, i) => i !== idx);
                          setCurrentEpisodeForm((p) => ({ ...p, servers: copy }));
                        }}
                        className="rounded bg-zinc-800 px-2.5 py-2 text-xs text-red-400 hover:bg-red-950"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Download Servers Section */}
              <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-orange-400">
                      ⬇️ Download Servers & Telegram Sources
                    </h4>
                    <p className="text-[11px] text-zinc-400">
                      Links displayed in the prominent download panel.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setCurrentEpisodeForm((p) => ({
                        ...p,
                        downloadServers: [
                          ...p.downloadServers,
                          {
                            name: "Direct Download",
                            url: "",
                            quality: "1080p",
                            type: "direct",
                            format: "MP4",
                            size: "",
                          },
                        ],
                      }))
                    }
                    className="rounded bg-orange-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-orange-500"
                  >
                    + Add Download Server
                  </button>
                </div>

                {currentEpisodeForm.downloadServers.map((dl, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-zinc-950 p-2.5 rounded-lg border border-zinc-800">
                    <input
                      type="text"
                      placeholder="Name (e.g. Telegram Channel)"
                      className="col-span-3 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-white"
                      value={dl.name}
                      onChange={(e) => {
                        const copy = [...currentEpisodeForm.downloadServers];
                        copy[idx].name = e.target.value;
                        setCurrentEpisodeForm((p) => ({ ...p, downloadServers: copy }));
                      }}
                    />
                    <input
                      type="url"
                      placeholder="Target URL (Telegram / Direct)"
                      className="col-span-4 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-white"
                      value={dl.url}
                      onChange={(e) => {
                        const copy = [...currentEpisodeForm.downloadServers];
                        copy[idx].url = e.target.value;
                        setCurrentEpisodeForm((p) => ({ ...p, downloadServers: copy }));
                      }}
                    />
                    <select
                      className="col-span-2 rounded border border-zinc-800 bg-zinc-900 px-1 py-1.5 text-xs text-white"
                      value={dl.quality}
                      onChange={(e) => {
                        const copy = [...currentEpisodeForm.downloadServers];
                        copy[idx].quality = e.target.value;
                        setCurrentEpisodeForm((p) => ({ ...p, downloadServers: copy }));
                      }}
                    >
                      <option value="4K">4K</option>
                      <option value="2K">2K</option>
                      <option value="1080p">1080p</option>
                      <option value="720p">720p</option>
                      <option value="480p">480p</option>
                    </select>
                    <input
                      type="text"
                      placeholder="Size (1.2 GB)"
                      className="col-span-2 rounded border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                      value={dl.size || ""}
                      onChange={(e) => {
                        const copy = [...currentEpisodeForm.downloadServers];
                        copy[idx].size = e.target.value;
                        setCurrentEpisodeForm((p) => ({ ...p, downloadServers: copy }));
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const copy = currentEpisodeForm.downloadServers.filter((_, i) => i !== idx);
                        setCurrentEpisodeForm((p) => ({ ...p, downloadServers: copy }));
                      }}
                      className="col-span-1 rounded bg-zinc-800 py-1.5 text-xs text-red-400 hover:bg-red-950"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>

              {/* Auto announcement checkbox */}
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
                <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-orange-400">
                  <input
                    type="checkbox"
                    checked={currentEpisodeForm.announce}
                    onChange={(e) =>
                      setCurrentEpisodeForm((p) => ({ ...p, announce: e.target.checked }))
                    }
                    className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                  />
                  🚀 Broadcast Telegram Announcement for Episode {currentEpisodeForm.number}
                </label>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-gradient-to-r from-orange-600 to-red-600 px-7 py-2.5 text-xs font-bold text-white shadow-lg shadow-orange-600/30 hover:from-orange-500 hover:to-red-500 disabled:opacity-50"
                >
                  {busy ? "Saving..." : "Save Episode"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* TAB: BATCH MULTI-POST — one episode at a time, like the Episode Manager */}
      {activeTab === "batch" && (
        <div className="space-y-4">
          {/* Mode switch */}
          <div className="flex flex-wrap gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-1.5">
            {[
              { id: "links", label: "🔗 Episode links (max 5)" },
              { id: "series", label: "📚 Mass batch — series page (any site)" },
              { id: "anime4i", label: "🅰️ Anime4i — grouped episodes" },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setBatchMode(m.id)}
                className={`rounded-lg px-3 py-2 text-[11px] font-bold transition ${
                  batchMode === m.id
                    ? "bg-gradient-to-r from-orange-600 to-red-600 text-white shadow"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* MASS BATCH: one details page + range */}
          {batchMode === "series" && (
            <div className="rounded-2xl border border-purple-900/50 bg-gradient-to-br from-zinc-950 via-purple-950/10 to-zinc-950 p-6 space-y-4">
              <div>
                <h3 className="text-sm font-black text-white">📚 Mass Batch — full series</h3>
                <p className="text-[11px] text-zinc-400">
                  Paste only the <strong>series / details page</strong> URL (the one that lists every
                  episode). It reads that page, finds each episode link, extracts the players and posts
                  them — one series at a time, limited by the range below so nothing gets overloaded.
                </p>
                <div className="mt-2 rounded-lg border border-sky-800/60 bg-sky-950/30 p-2.5">
                  <p className="text-[11px] font-bold text-sky-300">
                    Importing from Anime4i or WeTV? Use the “🅰️ Anime4i — grouped episodes” tab.
                  </p>
                  <p className="mt-0.5 text-[10px] text-sky-200/70">
                    Anime4i publishes episodes in <strong>groups</strong>
                    (<code>episode-1-10</code> is one page holding ten episodes). This AnimeXin batch
                    reads one page per episode, so on Anime4i it would invent episodes 1, 2, 3 … that
                    do not exist. The Anime4i tab imports each group as one entry called “Episode 1-10”.
                  </p>
                  <button
                    type="button"
                    onClick={() => setBatchMode("anime4i")}
                    className="mt-1.5 rounded bg-sky-600 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-sky-500"
                  >
                    Switch to the Anime4i tab →
                  </button>
                </div>
                <ol className="mt-2 list-decimal space-y-0.5 pl-4 text-[11px] text-zinc-400">
                  <li>
                    1. <strong>Series URL</strong> — e.g.{" "}
                    <code className="text-sky-300">https://animexin.dev/wan-jie-du-zun-ten-thousand-worlds</code>
                  </li>
                  <li>
                    2. <strong>Only these episodes</strong> — type the numbers you want, e.g.{" "}
                    <code className="text-sky-300">501-503</code> or <code className="text-sky-300">1, 20</code>{" "}
                    (leave blank to use From/To below)
                  </li>
                  <li>3. Press <strong>🔍 Scan series page</strong> — the episodes appear below with new / skipped state</li>
                  <li>4. Untick anything you do not want, then press <strong>🚀 Extract &amp; publish</strong></li>
                </ol>
              </div>

              <div>
                <label className={labelClass}>Series (details) page URL</label>
                <input
                  type="url"
                  value={seriesUrl}
                  onChange={(e) => setSeriesUrl(e.target.value)}
                  placeholder="https://animexin.dev/ancient-god-sovereign/"
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 p-3 font-mono text-[11px] text-zinc-200 outline-none focus:border-purple-500"
                />
              </div>

              <div>
                <label className={labelClass}>Only these episodes (optional)</label>
                <input
                  type="text"
                  value={seriesOnly}
                  onChange={(e) => setSeriesOnly(e.target.value)}
                  placeholder="e.g. 1, 20, 500-505 — leave blank to use the range below"
                  className={inputClass}
                />
                <p className="mt-1 text-[10px] text-zinc-500">
                  Anything written here wins over the range and is scraped exactly as typed. This also
                  works when the episode list only loads after scrolling — the episode URLs are built from
                  the series address and verified.
                </p>
                <p className="mt-1 text-[10px] text-emerald-400/80">
                  🛡️ Blocked by AnimeXin? Requests automatically go through your proxy pool (⚙️ Site &amp;
                  API → Proxy Pool) first, then mirror domains, public CORS relays and a text reader.
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className={labelClass}>From episode</label>
                  <input
                    type="number"
                    min={1}
                    value={seriesFrom}
                    onChange={(e) => setSeriesFrom(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>To episode (blank = latest)</label>
                  <input
                    type="number"
                    min={1}
                    value={seriesTo}
                    onChange={(e) => setSeriesTo(e.target.value)}
                    placeholder="latest"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>Max episodes this run (default 100)</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={seriesLimit}
                    onChange={(e) => setSeriesLimit(e.target.value)}
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                <div>
                  <label className={labelClass}>Download link for every episode (optional)</label>
                  <input
                    value={seriesDlTemplate}
                    onChange={(e) => setSeriesDlTemplate(e.target.value)}
                    placeholder="https://t.me/yourchannel/{ep}  or  https://dl.example/ep-{ep}.mkv"
                    className={inputClass}
                  />
                  <p className="mt-1 text-[10px] text-zinc-500">
                    <code className="text-sky-300">{"{ep}"}</code> becomes the episode number (501, 502…).
                    Leave empty to publish players only — a download button is never invented.
                  </p>
                </div>
                <div>
                  <label className={labelClass}>Download label</label>
                  <input
                    value={seriesDlLabel}
                    onChange={(e) => setSeriesDlLabel(e.target.value)}
                    placeholder="1080p"
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSeriesScan}
                  disabled={batchBusy}
                  className="rounded-lg bg-purple-600 px-4 py-2 text-xs font-bold text-white hover:bg-purple-500 disabled:opacity-50"
                >
                  {batchBusy ? "Working…" : "🔍 Scan series page"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSeriesUrl("");
                    setSeriesOnly("");
                    setSeriesInfo(null);
                    setSeriesEpisodes([]);
                    setBatchReport(null);
                  }}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-300 hover:bg-zinc-800"
                >
                  Clear
                </button>
                <label className="ml-auto flex items-center gap-2 text-[11px] font-semibold text-orange-400">
                  <input
                    type="checkbox"
                    checked={batchAnnounce}
                    onChange={(e) => setBatchAnnounce(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                  />
                  Post to Telegram
                </label>
                <label className="flex items-center gap-2 text-[11px] font-semibold text-sky-400">
                  <input
                    type="checkbox"
                    checked={batchMeta}
                    onChange={(e) => setBatchMeta(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-800 text-sky-500 focus:ring-0"
                  />
                  Auto-fill metadata
                </label>
                <label className="flex items-center gap-2 text-[11px] font-semibold text-zinc-300">
                  <input
                    type="checkbox"
                    checked={seriesShowInLatest}
                    onChange={(e) => setSeriesShowInLatest(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                  />
                  Show in Latest Releases
                </label>
                <label className="flex items-center gap-2 text-[11px] font-semibold text-emerald-300">
                  <input
                    type="checkbox"
                    checked={seriesRangeAnnounce}
                    onChange={(e) => setSeriesRangeAnnounce(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-800 text-emerald-500 focus:ring-0"
                  />
                  One post for the range
                </label>
              </div>

              <p className="text-[10px] text-zinc-500">
                Leave <strong>Show in Latest Releases</strong> unticked for old episodes (mass batch /
                backfill): they are added to the post but never pushed to the home page as “new”.
                <br />
                <strong>One post for the range</strong> sends a single Telegram message such as
                “Episodes 1-60” linking to the series page, instead of one post per episode.
              </p>

              {seriesInfo && (
                <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
                  <p className="text-xs font-bold text-white">
                    {seriesInfo.seriesTitle}{" "}
                    <span className="font-normal text-zinc-400">
                      · {seriesInfo.totalOnPage} episode(s) on the page · latest{" "}
                      {seriesInfo.latestEpisode || "?"} · {seriesInfo.seriesExists ? "series exists" : "series will be created"}
                    </span>
                  </p>
                  {Array.isArray(seriesInfo.only) && seriesInfo.only.length > 0 ? (
                    <p className="text-[11px] font-semibold text-sky-300">
                      Using your exact list: {seriesInfo.only.join(", ")}
                    </p>
                  ) : null}
                  {Array.isArray(seriesInfo.missing) && seriesInfo.missing.length > 0 ? (
                    <p className="text-[11px] font-semibold text-amber-300">
                      Could not verify these episodes on AnimeXin: {seriesInfo.missing.join(", ")} — they
                      were left out.
                    </p>
                  ) : null}
                  {seriesInfo.truncated ? (
                    <p className="text-[11px] font-semibold text-amber-300">
                      Showing the first {seriesInfo.episodes?.length} of {seriesInfo.inRange} episodes in
                      this range — publish these, then run the next range.
                    </p>
                  ) : null}

                  <div className="max-h-72 overflow-y-auto rounded-lg border border-zinc-800">
                    <table className="w-full text-left text-[11px]">
                      <thead className="sticky top-0 bg-zinc-900 text-zinc-400">
                        <tr>
                          <th className="px-2 py-2">Use</th>
                          <th className="px-2 py-2">Episode</th>
                          <th className="px-2 py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {seriesEpisodes.map((ep, idx) => (
                          <tr key={ep.number} className="border-t border-zinc-800/70">
                            <td className="px-2 py-1.5">
                              {ep.episodeExists ? (
                                <span title="Already added — never touched" className="text-zinc-600">
                                  🔒
                                </span>
                              ) : (
                                <input
                                  type="checkbox"
                                  checked={Boolean(ep.include)}
                                  onChange={() => toggleSeriesEpisode(idx)}
                                  className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                                />
                              )}
                            </td>
                            <td className="px-2 py-1.5 font-semibold text-zinc-200">
                              EP {ep.number}
                              <a
                                href={ep.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="ml-2 text-[10px] text-sky-400 hover:underline"
                              >
                                open ↗
                              </a>
                            </td>
                            <td className="px-2 py-1.5">
                              {ep.episodeExists ? (
                                <span className="text-amber-300">already added — skipped</span>
                              ) : (
                                <span className="text-emerald-400">new</span>
                              )}
                              {ep.fromPage === false ? (
                                <span className="ml-2 text-[10px] text-zinc-500">URL built</span>
                              ) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Which post do these episodes belong to? */}
                  <div className="rounded-lg border border-emerald-800/60 bg-emerald-950/20 p-3">
                    <p className="text-[11px] font-bold text-emerald-300">
                      📚 These episodes belong to
                    </p>

                    {seriesTarget ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="rounded bg-emerald-600/20 px-2 py-0.5 font-semibold text-emerald-200">
                          {seriesTarget.title}
                        </span>
                        <span className="text-zinc-500">/{seriesTarget.slug}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setSeriesTarget(null);
                            setSeriesTargetQuery("");
                            setSeriesTargetMatches([]);
                          }}
                          className="text-[10px] text-zinc-400 underline hover:text-white"
                        >
                          change
                        </button>
                      </div>
                    ) : (
                      <>
                        <p className="mt-1 text-[10px] text-zinc-400">
                          Pick the post you already have, or create it here if it is not on the site yet.
                        </p>
                        <div className="mt-1.5 flex flex-wrap gap-2">
                          <input
                            value={seriesTargetQuery}
                            onChange={(e) => setSeriesTargetQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                findSeriesPosts(seriesTargetQuery);
                              }
                            }}
                            placeholder="Search your posts by name…"
                            className="min-w-[200px] flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] text-white placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => findSeriesPosts(seriesTargetQuery)}
                            disabled={seriesTargetBusy}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {seriesTargetBusy ? "Searching…" : "🔍 Find post"}
                          </button>
                          <button
                            type="button"
                            onClick={openPostMaker}
                            className="rounded-lg border border-emerald-700 px-3 py-1.5 text-[11px] font-bold text-emerald-300 hover:bg-emerald-900/40"
                          >
                            ➕ Create post
                          </button>
                        </div>

                        {seriesTargetMatches.length > 0 ? (
                          <div className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                            {seriesTargetMatches.map((row) => (
                              <button
                                key={row.slug}
                                type="button"
                                onClick={() => pickSeriesTarget(row)}
                                className="flex w-full items-center gap-2 rounded border border-zinc-800 bg-zinc-900/70 px-2 py-1 text-left text-[11px] text-zinc-300 hover:border-emerald-600 hover:text-white"
                              >
                                {row.cover ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={row.cover}
                                    alt=""
                                    className="h-8 w-6 rounded object-cover"
                                    loading="lazy"
                                  />
                                ) : (
                                  <span className="h-8 w-6 rounded bg-zinc-800" />
                                )}
                                <span className="flex-1 truncate font-semibold">{row.title}</span>
                                <span className="text-[10px] text-zinc-500">
                                  {row.episodeCount} ep
                                </span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </>
                    )}

                    {postMakerOpen && postForm ? (
                      <div className="mt-3 space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
                        <p className="text-[11px] font-bold text-white">➕ New post</p>
                        <div className="grid gap-2 sm:grid-cols-2">
                          <input
                            value={postForm.title}
                            onChange={(e) => setPostForm({ ...postForm, title: e.target.value })}
                            placeholder="Show name *"
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                          <input
                            value={postForm.altTitle}
                            onChange={(e) => setPostForm({ ...postForm, altTitle: e.target.value })}
                            placeholder="Alternative title"
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                          <input
                            value={postForm.cover}
                            onChange={(e) => setPostForm({ ...postForm, cover: e.target.value })}
                            placeholder="Poster URL"
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                          <input
                            value={postForm.banner}
                            onChange={(e) => setPostForm({ ...postForm, banner: e.target.value })}
                            placeholder="Banner URL"
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                          <select
                            value={postForm.type}
                            onChange={(e) => setPostForm({ ...postForm, type: e.target.value })}
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          >
                            {["3D Donghua", "2D Donghua", "Anime", "Movie"].map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                          <select
                            value={postForm.status}
                            onChange={(e) => setPostForm({ ...postForm, status: e.target.value })}
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          >
                            {["Ongoing", "Completed", "Upcoming"].map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                          <input
                            value={postForm.quality}
                            onChange={(e) => setPostForm({ ...postForm, quality: e.target.value })}
                            placeholder="Quality"
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                          <input
                            value={postForm.genres}
                            onChange={(e) => setPostForm({ ...postForm, genres: e.target.value })}
                            placeholder="Genres (comma separated)"
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                          <input
                            value={postForm.releaseYear}
                            onChange={(e) => setPostForm({ ...postForm, releaseYear: e.target.value })}
                            placeholder="Year"
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                          <input
                            value={postForm.rating}
                            onChange={(e) => setPostForm({ ...postForm, rating: e.target.value })}
                            placeholder="Rating"
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                          <input
                            value={postForm.studio || ""}
                            onChange={(e) => setPostForm({ ...postForm, studio: e.target.value })}
                            placeholder="Studio"
                            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                        </div>
                        <textarea
                          value={postForm.synopsis}
                          onChange={(e) => setPostForm({ ...postForm, synopsis: e.target.value })}
                          placeholder="Description / synopsis"
                          rows={3}
                          className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                        />

                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={searchPostMetadata}
                            disabled={postMetaBusy}
                            className="rounded bg-sky-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-sky-500 disabled:opacity-50"
                          >
                            {postMetaBusy ? "Searching…" : "🔍 Search free APIs"}
                          </button>
                          <button
                            type="button"
                            onClick={saveNewPost}
                            disabled={postFormBusy}
                            className="rounded bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {postFormBusy ? "Saving…" : "💾 Save post (goes live)"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPostMakerOpen(false);
                              setPostMetaResults([]);
                            }}
                            className="rounded border border-zinc-700 px-3 py-1.5 text-[11px] text-zinc-400 hover:text-white"
                          >
                            Cancel
                          </button>
                        </div>

                        {postMetaResults.length > 0 ? (
                          <div className="max-h-44 space-y-1 overflow-y-auto">
                            {postMetaResults.map((row, idx) => (
                              <button
                                key={`${row.title}-${idx}`}
                                type="button"
                                onClick={() => applyPostMetadata(row)}
                                className="flex w-full items-center gap-2 rounded border border-zinc-800 bg-zinc-900/70 px-2 py-1 text-left text-[11px] text-zinc-300 hover:border-sky-600 hover:text-white"
                              >
                                {row.cover ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={row.cover}
                                    alt=""
                                    className="h-10 w-7 rounded object-cover"
                                    loading="lazy"
                                  />
                                ) : (
                                  <span className="h-10 w-7 rounded bg-zinc-800" />
                                )}
                                <span className="flex-1">
                                  <span className="block truncate font-semibold">{row.title}</span>
                                  <span className="block text-[10px] text-zinc-500">
                                    {row.source}
                                    {row.releaseYear ? ` · ${row.releaseYear}` : ""}
                                    {row.rating ? ` · ${row.rating}` : ""}
                                  </span>
                                </span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] text-zinc-500">
                      {seriesEpisodes.filter((e) => e.include).length} new episode(s) to publish
                      {seriesEpisodes.some((e) => e.episodeExists)
                        ? ` · ${seriesEpisodes.filter((e) => e.episodeExists).length} already added — skipped, untouched`
                        : ""}
                      . Players are extracted automatically, then each new episode is created and posted.
                    </p>
                    <button
                      type="button"
                      onClick={handleSeriesPublish}
                      disabled={batchBusy || seriesEpisodes.filter((e) => e.include).length === 0}
                      className="rounded-lg bg-gradient-to-r from-orange-600 to-red-600 px-5 py-2 text-xs font-bold text-white shadow-lg shadow-orange-600/30 hover:from-orange-500 hover:to-red-500 disabled:opacity-50"
                    >
                      🚀 Extract &amp; publish {seriesEpisodes.filter((e) => e.include).length || ""}{" "}
                      episode(s)
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ANIME4I — its own source, its own logic. AnimeXin is untouched. */}
          {batchMode === "anime4i" && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-sky-900/50 bg-gradient-to-br from-zinc-950 via-sky-950/10 to-zinc-950 p-6 space-y-4">
                <div>
                  <h3 className="text-sm font-black text-white">🅰️ Anime4i — grouped episodes</h3>
                  <p className="text-[11px] text-zinc-400">
                    Anime4i does not post one page per episode. It publishes{" "}
                    <strong>blocks</strong> — <code className="text-sky-300">episode-1-10</code>,{" "}
                    <code className="text-sky-300">episode-11-20</code>,{" "}
                    <code className="text-sky-300">episode-21-30</code> — and then single episodes
                    (31, 32 … 43). Each block is imported as <strong>one entry</strong> called
                    “Episode 1-10”, because the ten separate pages do not exist there.
                  </p>
                  <p className="mt-1 text-[11px] text-emerald-400/80">
                    This uses its own reader and its own API route — the AnimeXin scrapers are not
                    touched.
                  </p>
                </div>

                <div>
                  <label className={labelClass}>Anime4i series (details) page</label>
                  <input
                    type="url"
                    value={a4iUrl}
                    onChange={(e) => setA4iUrl(e.target.value)}
                    placeholder="https://anime4i.com/anime/i-am-the-fated-villain"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-900 p-3 font-mono text-[11px] text-zinc-200 outline-none focus:border-sky-500"
                  />
                  <p className="mt-1 text-[10px] text-zinc-500">
                    Any site works. An episode link from the same place is reduced to the series it belongs to.
                  </p>
                </div>

                <details className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
                  <summary className="cursor-pointer text-[11px] font-bold text-zinc-300">
                    Page blocked from the server? Paste the series page HTML instead
                  </summary>
                  <textarea
                    rows={4}
                    value={a4iPasteHtml}
                    onChange={(e) => setA4iPasteHtml(e.target.value)}
                    placeholder="&lt;!DOCTYPE html&gt; … (view-source of the Anime4i series page)"
                    className="mt-2 w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2 font-mono text-[10px] text-zinc-300 outline-none focus:border-sky-500"
                  />
                </details>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleA4iScan}
                    disabled={a4iBusy}
                    className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-bold text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    {a4iBusy ? "Working…" : "🔍 Read the series"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setA4iUrl("");
                      setA4iPasteHtml("");
                      setA4iInfo(null);
                      setA4iUnits([]);
                      setA4iMeta(null);
                      setA4iReport(null);
                    }}
                    className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-300 hover:bg-zinc-800"
                  >
                    Clear
                  </button>
                </div>

                {/* Same options as the AnimeXin mass batch, in the same order. */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-2.5">
                  <label className="flex items-center gap-2 text-[11px] font-semibold text-orange-400">
                    <input
                      type="checkbox"
                      checked={a4iAnnounce}
                      onChange={(e) => setA4iAnnounce(e.target.checked)}
                      className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                    />
                    Post to Telegram
                  </label>
                  <label className="flex items-center gap-2 text-[11px] font-semibold text-emerald-300">
                    <input
                      type="checkbox"
                      checked={a4iOnePost}
                      onChange={(e) => setA4iOnePost(e.target.checked)}
                      className="rounded border-zinc-700 bg-zinc-800 text-emerald-500 focus:ring-0"
                    />
                    One post for the range
                  </label>
                  <label className="flex items-center gap-2 text-[11px] font-semibold text-sky-400">
                    <input
                      type="checkbox"
                      checked={a4iAutoMeta}
                      onChange={(e) => setA4iAutoMeta(e.target.checked)}
                      className="rounded border-zinc-700 bg-zinc-800 text-sky-500 focus:ring-0"
                    />
                    Auto-fill metadata
                  </label>
                  <label className="flex items-center gap-2 text-[11px] font-semibold text-zinc-300">
                    <input
                      type="checkbox"
                      checked={a4iShowInLatest}
                      onChange={(e) => setA4iShowInLatest(e.target.checked)}
                      className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                    />
                    Show in Latest Releases
                  </label>
                </div>
                <p className="text-[10px] text-zinc-500">
                  <strong>One post for the range</strong> sends a single Telegram message listing the
                  real entries (“1-10, 11-20, 21-30, 31, 43”) linked to the series page, instead of one
                  post per episode. <strong>Auto-fill metadata</strong> fills a poster/blurb from the
                  free APIs when the page does not provide them.
                </p>
              </div>

              {a4iInfo && (
                <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-950/60 p-4">
                  <div className="flex items-start gap-3">
                    {a4iMeta?.cover ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={a4iMeta.cover}
                        alt=""
                        className="h-24 w-16 shrink-0 rounded-lg border border-zinc-800 object-cover sm:h-28 sm:w-20"
                        loading="lazy"
                      />
                    ) : null}
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-black leading-snug text-white">
                        {a4iInfo.seriesTitle}
                      </p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-400">
                        {a4iInfo.pages} page(s) on the site · {a4iInfo.blocks} grouped ·{" "}
                        {a4iInfo.coveredEpisodes} episode(s) covered
                        {a4iInfo.totalEpisodes
                          ? ` · ${a4iInfo.releasedEpisodes || a4iInfo.latest} / ${a4iInfo.totalEpisodes} EPs`
                          : ""}
                      </p>
                      <p className="mt-0.5 text-[10px] text-zinc-500">
                        read via {a4iInfo.via} · {a4iInfo.seriesExists ? "post exists" : "post will be created"}
                        {a4iInfo.currentRange ? ` · current ${a4iInfo.currentRange}` : ""}
                      </p>
                      {a4iMeta?.genres?.length ? (
                        <p className="mt-1 text-[10px] text-sky-300">{a4iMeta.genres.join(" · ")}</p>
                      ) : null}
                    </div>
                  </div>

                  {/* Own row: on a phone these used to sit on top of the title and
                      squeeze it into one letter per line. */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => applyA4iMetadata(a4iMeta)}
                        disabled={!a4iMeta?.title}
                        className="min-h-[42px] w-full rounded-lg bg-zinc-800 px-3 py-2 text-xs font-bold text-sky-300 hover:bg-zinc-700 disabled:opacity-40"
                      >
                        ✍️ Fill post fields from this page
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          // Prefill from the page we just read, so creating the post
                          // is one click — no retyping title/poster/blurb/genres.
                          const m = a4iMeta || {};
                          setPostForm({
                            title: a4iInfo?.seriesTitle || m.title || "",
                            altTitle: m.altTitle || "",
                            cover: m.cover || "",
                            banner: m.banner || m.cover || "",
                            synopsis: m.synopsis || "",
                            type: m.contentType === "movie" ? "Movie" : m.typeRaw || "3D Donghua",
                            status: m.status || "Ongoing",
                            releaseYear: String(m.releaseYear || new Date().getFullYear()),
                            rating: m.rating || "",
                            quality: "1080p",
                            subtitle: "English",
                            genres: Array.isArray(m.genres) ? m.genres.join(", ") : "",
                          });
                          setPostMetaResults([]);
                          setPostMakerOpen(true);
                        }}
                        className="min-h-[42px] w-full rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-600"
                      >
                        ➕ Create post
                      </button>
                    </div>

                  {/* Stacked cards: on a phone the old table squeezed the title to
                      one letter per line. Each entry now reads top-to-bottom, and
                      the action buttons are real tap targets. */}
                  <div className="max-h-[26rem] space-y-2 overflow-y-auto pr-0.5">
                    {a4iUnits.map((u, idx) => (
                      <div
                        key={`${u.start}-${u.end}-${idx}`}
                        className={`rounded-xl border p-2.5 ${
                          u.include && u.action !== "skip"
                            ? "border-sky-700/70 bg-sky-950/20"
                            : "border-zinc-800 bg-zinc-900/40"
                        }`}
                      >
                        <div className="flex items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={Boolean(u.include)}
                            onChange={() => toggleA4iUnit(idx)}
                            aria-label={`Import ${u.label}`}
                            className="mt-0.5 h-5 w-5 shrink-0 rounded border-zinc-600 bg-zinc-800 text-orange-600 focus:ring-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[13px] font-bold text-zinc-100">{u.label}</span>
                              {u.isBlock ? (
                                <span className="rounded bg-purple-600/20 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wide text-purple-300">
                                  grouped
                                </span>
                              ) : null}
                              <span className="text-[10px] text-zinc-500">as #{u.number}</span>
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px]">
                              <a
                                href={u.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-semibold text-sky-400 hover:underline"
                              >
                                open page ↗
                              </a>
                              {u.exists ? (
                                <span className="font-semibold text-amber-300">already added</span>
                              ) : (
                                <span className="font-semibold text-emerald-400">new</span>
                              )}
                            </div>
                          </div>
                        </div>

                        {u.exists ? (
                          <div className="mt-2 grid grid-cols-3 gap-1.5">
                            {["skip", "merge", "overwrite"].map((a) => {
                              const active = (u.action || "skip") === a;
                              return (
                                <button
                                  key={a}
                                  type="button"
                                  onClick={() => setA4iAction(idx, a)}
                                  className={`min-h-[36px] rounded-lg px-2 text-[11px] font-bold capitalize ${
                                    active
                                      ? "bg-amber-500 text-black"
                                      : "border border-zinc-700 bg-zinc-900 text-zinc-300 active:bg-zinc-800"
                                  }`}
                                >
                                  {a}
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>

                  {/* Fix-up for posts an earlier import left with the same episode
                      repeated: merges the copies, keeps every player. */}
                  <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-2.5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold text-zinc-300">🧹 Duplicate episodes?</p>
                        <p className="text-[10px] leading-relaxed text-zinc-500">
                          If a show lists the same episode again and again after repeated imports, this
                          merges the copies into one entry and keeps every player. Movies are left alone.
                        </p>
                      </div>
                      <div className="grid shrink-0 grid-cols-2 gap-1.5 sm:flex">
                        <button
                          type="button"
                          onClick={() => handleA4iRepair("series")}
                          disabled={a4iRepairBusy || !(a4iSelectedSlug || a4iInfo?.seriesSlug)}
                          className="min-h-[38px] rounded-lg border border-zinc-700 bg-zinc-900 px-3 text-[11px] font-bold text-zinc-200 active:bg-zinc-800 disabled:opacity-40"
                        >
                          This series
                        </button>
                        <button
                          type="button"
                          onClick={() => handleA4iRepair("all")}
                          disabled={a4iRepairBusy}
                          className="min-h-[38px] rounded-lg border border-amber-700/60 bg-amber-950/30 px-3 text-[11px] font-bold text-amber-300 active:bg-amber-900/40 disabled:opacity-40"
                        >
                          {a4iRepairBusy ? "Tidying…" : "All series"}
                        </button>
                      </div>
                    </div>
                    {a4iRepairNote ? (
                      <p className="mt-1.5 text-[10px] font-semibold text-emerald-400">{a4iRepairNote}</p>
                    ) : null}
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-[11px] text-zinc-500">
                      {a4iUnits.filter((u) => u.include && u.action !== "skip").length} entr(ies) to
                      import — each one is a real page on Anime4i, with all its players.
                    </p>
                    <button
                      type="button"
                      onClick={handleA4iPublish}
                      disabled={a4iBusy || !a4iUnits.some((u) => u.include && u.action !== "skip")}
                      className="min-h-[46px] w-full rounded-xl bg-gradient-to-r from-sky-600 to-blue-600 px-5 py-2.5 text-[13px] font-bold text-white shadow-lg shadow-sky-600/30 hover:from-sky-500 hover:to-blue-500 disabled:opacity-50 sm:w-auto"
                    >
                      🚀 Read players &amp; import{" "}
                      {a4iUnits.filter((u) => u.include && u.action !== "skip").length || ""}
                    </button>
                  </div>

                  {a4iReport ? (
                    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
                      <p className="text-[11px] font-bold text-white">
                        {a4iReport.created} imported · {a4iReport.skipped || 0} skipped ·{" "}
                        {a4iReport.failed || 0} failed
                      </p>
                      {a4iReport.cleanupNote ? (
                        <p className="mt-1 rounded-lg border border-amber-700/40 bg-amber-950/20 px-2 py-1.5 text-[10px] font-semibold text-amber-300">
                          🧹 Removed what earlier runs had stacked up: {a4iReport.cleanupNote}.
                        </p>
                      ) : null}
                      <ul className="mt-1 space-y-0.5 text-[10px] text-zinc-400">
                        {(a4iReport.results || []).map((r, i) => (
                          <li key={`${r.label || r.url}-${i}`}>
                            {r.ok ? "✅" : "❌"} {r.label || r.url}
                            {r.ok ? ` → ${r.seriesSlug} #${r.episodeNumber}` : ` — ${r.error}`}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              )}

              {/* API fallback: read the title/artwork/blurb from any source page. */}
              <div className="rounded-2xl border border-emerald-900/40 bg-zinc-950/60 p-4 space-y-2">
                <h4 className="text-xs font-bold text-emerald-300">
                  🖼️ Custom scraper — titles the free APIs do not have
                </h4>
                <p className="text-[11px] text-zinc-400">
                  AniList / MAL / Kitsu / Shikimori / Bangumi only know anime-catalogue titles. For a
                  brand-new donghua or a streaming release (WeTV, iQIYI, Youku …) they return
                  nothing — while the page itself shows the poster, the alternative names, the blurb
                  and the episode count. This reads those facts off the page. It never invents a
                  poster, a description or a count.
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    value={a4iSourceQuery}
                    onChange={(e) => setA4iSourceQuery(e.target.value)}
                    placeholder="https://wetv.vip/en/album/i1rja22ai2xfz79"
                    className="min-w-[240px] flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-[11px] text-white placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={searchA4iSourceMetadata}
                    disabled={a4iSourceBusy}
                    className="rounded-lg bg-emerald-600 px-3 py-2 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {a4iSourceBusy ? "Reading…" : "🔍 Read this page"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setA4iSourceShowPaste((v) => !v)}
                    className="rounded-lg border border-zinc-700 px-3 py-2 text-[11px] font-semibold text-zinc-300 hover:bg-zinc-800"
                  >
                    {a4iSourceShowPaste ? "Hide paste box" : "Paste page HTML"}
                  </button>
                </div>

                {a4iSourceShowPaste ? (
                  <textarea
                    rows={4}
                    value={a4iSourceHtml}
                    onChange={(e) => setA4iSourceHtml(e.target.value)}
                    placeholder="The page's HTML (view-source) or its readable text — both work."
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2 font-mono text-[10px] text-zinc-300 outline-none focus:border-emerald-500"
                  />
                ) : null}

                {a4iSourceResult ? (
                  <div className="flex flex-wrap items-start gap-3 rounded-xl border border-emerald-800/50 bg-emerald-950/10 p-3">
                    {a4iSourceResult.cover ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={a4iSourceResult.cover}
                        alt=""
                        className="h-28 w-20 rounded-lg border border-zinc-800 object-cover"
                        loading="lazy"
                      />
                    ) : null}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-black text-white">
                        {a4iSourceResult.title || "—"}
                      </p>
                      <p className="mt-0.5 text-[10px] text-zinc-400">
                        {[a4iSourceResult.provider || a4iSourceResult.source,
                          a4iSourceResult.releaseYear,
                          a4iSourceResult.status,
                          a4iSourceResult.rating ? `★ ${a4iSourceResult.rating}` : "",
                          a4iSourceResult.totalEpisodes
                            ? `${a4iSourceResult.releasedEpisodes || "?"} / ${a4iSourceResult.totalEpisodes} EPs`
                            : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                      {a4iSourceResult.altTitle ? (
                        <p className="mt-0.5 text-[10px] text-zinc-500">{a4iSourceResult.altTitle}</p>
                      ) : null}
                      {a4iSourceResult.synopsis ? (
                        <p className="mt-1 line-clamp-3 text-[10px] text-zinc-400">
                          {a4iSourceResult.synopsis}
                        </p>
                      ) : null}
                      {a4iSourceResult.genres?.length ? (
                        <p className="mt-1 text-[10px] text-emerald-300">
                          {a4iSourceResult.genres.join(" · ")}
                        </p>
                      ) : null}
                      {a4iSourceResult.units?.length ? (
                        <p className="mt-1 text-[10px] text-sky-300">
                          {a4iSourceResult.units.length} episode link(s) found:{" "}
                          {a4iSourceResult.units
                            .slice(0, 8)
                            .map((u) => u.label)
                            .join(", ")}
                          {a4iSourceResult.units.length > 8 ? " …" : ""}
                        </p>
                      ) : null}
                      <p className="mt-1 text-[9px] text-zinc-600">read via {a4iSourceResult.via}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        applyA4iMetadata(a4iSourceResult);
                      }}
                      className="rounded bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-500"
                    >
                      ✍️ Use these details
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {/* STEP 1 — paste up to 5 links */}
          {batchMode === "links" && (
          <div className="rounded-2xl border border-orange-900/50 bg-gradient-to-br from-zinc-950 via-orange-950/10 to-zinc-950 p-6 space-y-4">
            <div className="flex flex-col gap-2 border-b border-zinc-800 pb-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h3 className="text-sm font-black text-white">⚡ Batch Multi-Post</h3>
                <p className="text-[11px] text-zinc-400">
                  Paste up to <strong>{BATCH_MAX_LINKS}</strong> episode links (one per line) from{" "}
                  <strong>any site</strong> — AnimeXin, Anime4i, a WordPress donghua site, any page with a
                  player. After scanning you edit them <strong>one episode at a time</strong> — exactly
                  like the Episode Manager — then publish them all at once.
                </p>
                <p className="mt-1 text-[11px] font-semibold text-sky-300">
                  Independent of the series selected in the Episode Manager. Each episode goes to the
                  series title written on that episode (or an existing show you pick). Not ticked / set
                  to Skip = untouched.
                </p>
              </div>
              <div className="flex flex-col gap-1.5 sm:items-end">
                <label className="flex items-center gap-2 text-[11px] font-semibold text-orange-400">
                  <input
                    type="checkbox"
                    checked={batchAnnounce}
                    onChange={(e) => setBatchAnnounce(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                  />
                  Post to Telegram
                </label>
                <label className="flex items-center gap-2 text-[11px] font-semibold text-sky-400">
                  <input
                    type="checkbox"
                    checked={batchMeta}
                    onChange={(e) => setBatchMeta(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-800 text-sky-500 focus:ring-0"
                  />
                  Auto-fill metadata (Shikimori / AniList)
                </label>
              </div>
            </div>

            <textarea
              rows={4}
              value={batchUrls}
              onChange={(e) => setBatchUrls(e.target.value)}
              placeholder={"https://anysite.com/show-name-episode-39/\nhttps://another-site.com/perfect-world-198"}
              className="w-full rounded-xl border border-zinc-800 bg-zinc-900 p-3 font-mono text-[11px] text-zinc-200 outline-none focus:border-orange-500"
            />

            <p className="text-[10px] text-zinc-500">
              <strong>Scan Links</strong> reads exactly the pages you pasted (any site).{" "}
              <strong>Expand to the whole show</strong> takes the same links, finds the series page
              behind them and queues <em>every</em> episode it lists — that is the one to use when the
              show has 40 episodes and you know its address.
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleBatchScan}
                disabled={batchBusy}
                className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-bold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {batchBusy ? "Working…" : "🔍 Scan Links"}
              </button>
              <button
                type="button"
                onClick={handleBatchExpand}
                disabled={batchBusy}
                title="Read the series page behind each link and queue every episode it lists (any site)"
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {batchBusy ? "Working…" : "📚 Expand to the whole show"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setBatchUrls("");
                  setBatchRows([]);
                  setBatchReport(null);
                  setBatchCursor(0);
                }}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-300 hover:bg-zinc-800"
              >
                Clear
              </button>
              <span className="text-[11px] text-zinc-500">
                {batchUrls.split(/[\n,\s]+/).filter((u) => /animexin\./i.test(u) || /^https?:\/\//i.test(u)).length}
                /{BATCH_MAX_LINKS} links
              </span>
            </div>
          </div>

          )}

          {/* STEP 2 — episode-by-episode editor */}
          {batchMode === "links" && batchRows.length > 0 && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-4 space-y-4">
              {/* Episode chips */}
              <div className="flex flex-wrap items-center gap-1.5">
                {batchRows.map((row, idx) => {
                  const active = idx === batchCursor;
                  const state = !row.ok
                    ? "err"
                    : row.action === "skip"
                    ? "skip"
                    : row.episodeExists
                    ? "exists"
                    : "new";
                  const tone =
                    state === "err"
                      ? "border-red-800 bg-red-950/60 text-red-300"
                      : state === "skip"
                      ? "border-zinc-700 bg-zinc-900 text-zinc-500"
                      : state === "exists"
                      ? "border-amber-700 bg-amber-950/40 text-amber-300"
                      : "border-emerald-800 bg-emerald-950/40 text-emerald-300";
                  return (
                    <button
                      key={`${row.url}-${idx}`}
                      type="button"
                      onClick={() => setBatchCursor(idx)}
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold ${
                        active ? "ring-2 ring-orange-500" : ""
                      } ${tone}`}
                      title={row.seriesTitle}
                    >
                      EP {row.episodeNumber} · {state === "exists" ? "exists" : state === "skip" ? "skip" : state === "err" ? "error" : "new"}
                    </button>
                  );
                })}
                <span className="ml-1 text-[11px] text-zinc-500">
                  {batchRows.filter((r) => r.include && r.action !== "skip").length} to publish ·{" "}
                  {new Set(batchRows.map((r) => (r.seriesTitle || "").trim().toLowerCase())).size} series
                </span>
              </div>

              {batchRows[batchCursor] ? (() => {
                const row = batchRows[batchCursor];
                const idx = batchCursor;
                return (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-2">
                      <div className="min-w-0">
                        <p className="text-xs font-black text-white">
                          Episode {row.episodeNumber} of {batchRows.length} —{" "}
                          <span className="text-orange-400">{row.seriesTitle || "Untitled"}</span>
                        </p>
                        <a
                          href={row.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="truncate text-[10px] text-sky-400 hover:underline"
                        >
                          {row.url}
                        </a>
                      </div>
                      <div className="flex items-center gap-2">
                        <label className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-300">
                          <input
                            type="checkbox"
                            checked={Boolean(row.include)}
                            onChange={(e) => updateBatchRow(idx, { include: e.target.checked })}
                            className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                          />
                          Include
                        </label>
                        <button
                          type="button"
                          onClick={() => removeBatchRow(idx)}
                          className="rounded bg-zinc-800 px-2 py-1 text-[11px] font-bold text-red-400 hover:bg-red-950"
                        >
                          Remove row
                        </button>
                      </div>
                    </div>

                    {/* Duplicate handling */}
                    {row.episodeExists ? (
                      <div className="rounded-xl border border-amber-800/60 bg-amber-950/20 p-3 space-y-2">
                        <p className="text-[11px] font-bold text-amber-300">
                          ⚠️ Episode {row.episodeNumber} already exists in this series
                          {row.existingEpisode
                            ? ` (${row.existingEpisode.servers} player(s), ${row.existingEpisode.downloads} download(s))`
                            : ""}
                          . What should happen?
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {[
                            { id: "skip", label: "⏭️ Skip — leave it untouched" },
                            { id: "merge", label: "➕ Merge new players" },
                            { id: "overwrite", label: "♻️ Overwrite episode" },
                          ].map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => updateBatchRow(idx, { action: opt.id })}
                              className={`rounded-lg px-3 py-1.5 text-[11px] font-bold ${
                                row.action === opt.id
                                  ? "bg-amber-500 text-black"
                                  : "border border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        <p className="text-[10px] text-amber-200/70">
                          Default is <strong>Skip</strong>: an episode that is already added is not
                          touched — players, title and downloads stay exactly as they are and nothing is
                          re-posted. Merge/Overwrite only run if you pick them yourself.
                        </p>
                      </div>
                    ) : (
                      <p className="text-[11px] font-semibold text-emerald-400">
                        ✓ New episode — it will be created.
                      </p>
                    )}

                    {/* Fields, like the Episode Manager */}
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      <div>
                        <label className={labelClass}>Series title</label>
                        <input
                          type="text"
                          value={row.seriesTitle}
                          onChange={(e) =>
                            updateBatchRow(idx, { seriesTitle: e.target.value, targetSlug: "" })
                          }
                          className={inputClass}
                        />
                        <select
                          value={row.targetSlug || ""}
                          onChange={(e) => {
                            const picked = e.target.value;
                            const found = seriesList.find((x) => x.slug === picked);
                            updateBatchRow(idx, {
                              targetSlug: picked,
                              seriesTitle: found ? found.title : row.seriesTitle,
                              seriesExists: Boolean(found),
                              seriesSlug: picked || row.seriesSlug,
                            });
                          }}
                          className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-[11px] text-zinc-300"
                        >
                          <option value="">➕ Create new / auto title</option>
                          {seriesList.map((x) => (
                            <option key={x.slug} value={x.slug}>
                              {x.title}
                            </option>
                          ))}
                        </select>
                        <p className="mt-0.5 text-[10px] text-zinc-500">
                          {row.targetSlug
                            ? "→ existing show (picked)"
                            : row.seriesExists
                            ? "existing series"
                            : "will be created"}
                        </p>
                      </div>

                      <div>
                        <label className={labelClass}>Episode number</label>
                        <input
                          type="number"
                          min={1}
                          value={row.episodeNumber}
                          onChange={(e) => updateBatchRow(idx, { episodeNumber: e.target.value })}
                          className={inputClass}
                        />
                      </div>

                      <div>
                        <label className={labelClass}>Season</label>
                        <input
                          type="number"
                          min={1}
                          value={row.season}
                          onChange={(e) => updateBatchRow(idx, { season: e.target.value })}
                          className={inputClass}
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className={labelClass}>Episode title (optional)</label>
                        <input
                          type="text"
                          placeholder={`Episode ${row.episodeNumber}`}
                          value={row.title || ""}
                          onChange={(e) => updateBatchRow(idx, { title: e.target.value })}
                          className={inputClass}
                        />
                      </div>

                      <div>
                        <label className={labelClass}>Quality</label>
                        <input
                          type="text"
                          placeholder="4K"
                          value={row.quality || ""}
                          onChange={(e) => updateBatchRow(idx, { quality: e.target.value })}
                          className={inputClass}
                        />
                      </div>

                      <div>
                        <label className={labelClass}>Subtitle</label>
                        <input
                          type="text"
                          placeholder="English"
                          value={row.subtitle || ""}
                          onChange={(e) => updateBatchRow(idx, { subtitle: e.target.value })}
                          className={inputClass}
                        />
                      </div>
                    </div>

                    {/* Players */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <p className="text-[11px] font-bold text-white">
                          🎬 Players ({row.servers.length})
                        </p>
                        <button
                          type="button"
                          onClick={() => addBatchServer(idx)}
                          className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-semibold text-zinc-300 hover:bg-zinc-800"
                        >
                          + Add player
                        </button>
                      </div>
                      {row.servers.length === 0 ? (
                        <p className="rounded-lg border border-red-900/50 bg-red-950/20 p-2 text-[11px] text-red-300">
                          No player found on that page — add one manually or remove the row.
                        </p>
                      ) : null}
                      {row.servers.map((sv, sIdx) => (
                        <div key={sIdx} className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="text"
                            value={sv.name}
                            placeholder={`Server ${sIdx + 1}`}
                            onChange={(e) => updateBatchServer(idx, sIdx, { name: e.target.value })}
                            className="w-36 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                          <input
                            type="text"
                            value={sv.embedUrl}
                            placeholder="https://… embed link"
                            onChange={(e) => updateBatchServer(idx, sIdx, { embedUrl: e.target.value })}
                            className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-200"
                          />
                          <button
                            type="button"
                            onClick={() => removeBatchServer(idx, sIdx)}
                            className="rounded bg-zinc-800 px-2 py-1 text-[11px] text-red-400 hover:bg-red-950"
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>

                    {/* Downloads — hidden until you add one: nothing is ever invented */}
                    <div className="space-y-2">
                      {row.downloadServers.length === 0 ? (
                        <p className="text-[11px] text-zinc-500">
                          ⬇️ No download link on this episode — the Download panel stays hidden on the
                          site.{" "}
                          <button
                            type="button"
                            onClick={() => addBatchDownload(idx)}
                            className="font-semibold text-sky-400 hover:underline"
                          >
                            + Add a download link
                          </button>
                        </p>
                      ) : (
                        <div className="flex items-center justify-between">
                          <p className="text-[11px] font-bold text-white">
                            ⬇️ Downloads ({row.downloadServers.length})
                            <span className="ml-2 font-normal text-zinc-500">
                              duplicate links are removed automatically
                            </span>
                          </p>
                          <button
                            type="button"
                            onClick={() => addBatchDownload(idx)}
                            className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-semibold text-zinc-300 hover:bg-zinc-800"
                          >
                            + Add download
                          </button>
                        </div>
                      )}
                      {row.downloadServers.map((d, dIdx) => (
                        <div key={dIdx} className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="text"
                            value={d.name}
                            placeholder="Telegram"
                            onChange={(e) => updateBatchDownload(idx, dIdx, { name: e.target.value })}
                            className="w-28 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-white"
                          />
                          <input
                            type="text"
                            value={d.url}
                            placeholder="https://…"
                            onChange={(e) => updateBatchDownload(idx, dIdx, { url: e.target.value })}
                            className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-200"
                          />
                          <input
                            type="text"
                            value={d.quality}
                            placeholder="1080p"
                            onChange={(e) => updateBatchDownload(idx, dIdx, { quality: e.target.value })}
                            className="w-20 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200"
                          />
                          <button
                            type="button"
                            onClick={() => removeBatchDownload(idx, dIdx)}
                            className="rounded bg-zinc-800 px-2 py-1 text-[11px] text-red-400 hover:bg-red-950"
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>

                    {/* Navigation & publish */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 pt-3">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={batchCursor === 0}
                          onClick={() => setBatchCursor((c) => Math.max(0, c - 1))}
                          className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
                        >
                          ← Previous
                        </button>
                        <button
                          type="button"
                          disabled={batchCursor >= batchRows.length - 1}
                          onClick={() => setBatchCursor((c) => Math.min(batchRows.length - 1, c + 1))}
                          className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
                        >
                          Next →
                        </button>
                        <button
                          type="button"
                          onClick={() => updateBatchRow(idx, { action: "skip", include: false })}
                          className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-zinc-400 hover:bg-zinc-800"
                        >
                          ⏭️ Skip this
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={handleBatchImport}
                        disabled={batchBusy || batchRows.filter((r) => r.include && r.action !== "skip").length === 0}
                        className="rounded-lg bg-gradient-to-r from-orange-600 to-red-600 px-5 py-2 text-xs font-bold text-white shadow-lg shadow-orange-600/30 hover:from-orange-500 hover:to-red-500 disabled:opacity-50"
                      >
                        🚀 Publish{" "}
                        {batchRows.filter((r) => r.include && r.action !== "skip").length || ""}{" "}
                        episode(s)
                      </button>
                    </div>
                  </div>
                );
              })() : null}
            </div>
          )}

          {/* STEP 3 — report */}
          {batchReport && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 text-[11px]">
              <p className="font-bold text-white">
                Created {batchReport.created} · Failed {batchReport.failed}
              </p>
              {(() => {
                const done = (batchReport.results || []).filter((r) => r.ok).map((r) => r.episodeNumber);
                const range = formatEpisodeRange(done);
                if (!range) return null;
                return (
                  <p className="mt-0.5 text-emerald-300">
                    ✅ Live: Episode {range} · 1080p
                    {(batchReport.results || []).some((r) => r.telegram?.success)
                      ? " · announced on Telegram"
                      : ""}
                  </p>
                );
              })()}
              <ul className="mt-1 space-y-0.5 text-zinc-400">
                {(batchReport.results || []).slice(0, 40).map((r, i) => (
                  <li key={i}>
                    {r.ok ? (r.skipped ? "⏭️" : "✅") : "❌"}{" "}
                    {r.seriesTitle ? `${r.seriesTitle} · ` : ""}
                    {r.title || r.url}{" "}
                    {r.ok
                      ? r.skipped
                        ? `— ${r.reason || "skipped"}`
                        : `— Episode ${r.episodeNumber}${r.metadataSource ? ` · metadata: ${r.metadataSource}` : ""}${
                            r.telegram?.success ? " · posted" : ""
                          }`
                      : `— ${r.error}`}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: TELEGRAM SETTINGS & ANNOUNCEMENTS */}
      {activeTab === "telegram" && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Telegram Configuration Form */}
            <form
              onSubmit={handleSaveTgSettings}
              className="lg:col-span-7 space-y-5 rounded-2xl border border-zinc-800 bg-zinc-950 p-6"
            >
              <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                <div>
                  <h3 className="text-sm font-black text-white">✈️ Telegram Channel & Bot Settings</h3>
                  <p className="text-xs text-zinc-400">
                    Never exposed on client side. Stored securely in database or environment.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleTestTg}
                  disabled={busy}
                  className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-500 transition"
                >
                  Test Connection
                </button>
              </div>

              <div>
                <label className={labelClass}>Bot Token (from @BotFather)</label>
                <input
                  type="password"
                  placeholder={tgConfig?.botTokenMasked ? `Currently set: ${tgConfig.botTokenMasked}` : "e.g. 123456789:ABCdefGHIjklMNOpqr..."}
                  className={inputClass}
                  value={tgBotToken}
                  onChange={(e) => setTgBotToken(e.target.value)}
                />
                <p className="mt-1 text-[11px] text-zinc-500">
                  Leave blank to retain existing token. Can also be set via TELEGRAM_BOT_TOKEN environment variable.
                </p>
              </div>

              <div>
                <label className={labelClass}>Telegram Channel ID / Username</label>
                <input
                  type="text"
                  placeholder="e.g. @AnimeDonghuo or -1001234567890"
                  className={inputClass}
                  value={tgChannelId}
                  onChange={(e) => setTgChannelId(e.target.value)}
                />
                <p className="mt-1 text-[11px] text-zinc-500">
                  Ensure the bot has been added as an Administrator with &quot;Post Messages&quot; permission.
                </p>
              </div>

              <div>
                <label className={labelClass}>Android APK Download URL (in announcements)</label>
                <input
                  type="url"
                  placeholder="https://app.animedonghua.nx.kg/download"
                  className={inputClass}
                  value={tgApkUrl}
                  onChange={(e) => setTgApkUrl(e.target.value)}
                />
              </div>

              {/* Subtitle Defaults & Quick Commands */}
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-3">
                <label className={labelClass}>Default Subtitle Setting</label>
                <p className="text-[11px] text-zinc-400">
                  Current default: <strong className="text-orange-400">{tgDefaultSub}</strong>.
                  Individual posts can override this setting.
                </p>

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleTgCommand("/subtitle eng")}
                    className={`rounded px-3 py-1.5 text-xs font-bold ${
                      tgDefaultSub === "English"
                        ? "bg-orange-600 text-white"
                        : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                    }`}
                  >
                    English (/subtitle eng)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTgCommand("/subtitle indo")}
                    className={`rounded px-3 py-1.5 text-xs font-bold ${
                      tgDefaultSub === "Indonesian"
                        ? "bg-orange-600 text-white"
                        : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                    }`}
                  >
                    Indonesian (/subtitle indo)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTgCommand("/subtitle both")}
                    className={`rounded px-3 py-1.5 text-xs font-bold ${
                      tgDefaultSub === "Both"
                        ? "bg-orange-600 text-white"
                        : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                    }`}
                  >
                    Both (/subtitle both)
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
                <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-zinc-300">
                  <input
                    type="checkbox"
                    checked={tgAutoAnnounce}
                    onChange={(e) => setTgAutoAnnounce(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-800 text-orange-600 focus:ring-0"
                  />
                  Enable Automatic Telegram Announcements when new episodes or movies are saved
                </label>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-orange-600 px-6 py-2.5 text-xs font-bold text-white hover:bg-orange-500 disabled:opacity-50"
                >
                  {busy ? "Saving..." : "Save Telegram Configuration"}
                </button>
              </div>
            </form>

            {/* Live Announcement Preview */}
            <div className="lg:col-span-5 space-y-4">
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-orange-400">
                    📱 Smart Announcement Preview
                  </h3>
                  <div className="flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-[10px] font-bold">
                    <button
                      type="button"
                      onClick={() => setTgPreviewHasDownload(false)}
                      className={`rounded-md px-2 py-1 transition ${
                        !tgPreviewHasDownload
                          ? "bg-orange-600 text-white"
                          : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      Without Download
                    </button>
                    <button
                      type="button"
                      onClick={() => setTgPreviewHasDownload(true)}
                      className={`rounded-md px-2 py-1 transition ${
                        tgPreviewHasDownload
                          ? "bg-emerald-600 text-white"
                          : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      With Download
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-zinc-400">
                  When no download link is added, the post automatically shows{" "}
                  <span className="text-orange-400 font-semibold">🔥 Watch Online: ⚡ Added ⚡</span> instead of{" "}
                  <span className="text-zinc-300">Download Link</span>. If you add a download link later and save, the channel post automatically edits itself in-place to{" "}
                  <span className="text-emerald-400 font-semibold">🔥 Download Link: ⚡ Added ⚡</span>!
                </p>
                <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 font-mono text-xs leading-relaxed text-zinc-200 shadow-inner whitespace-pre-wrap">
{`🔥 Battle Through the Heavens Season 5

🟡 Episode: 105
🟡 Subtitle: ${tgDefaultSub}
🟡 Quality: 4K ✨

${tgPreviewHasDownload ? "🔥 Download Link: ⚡ Added ⚡" : "🔥 Watch Online: ⚡ Added ⚡"}

▶ Episode 105: ${previewSiteUrl}/watch/battle-through-the-heavens-season-5/105${
  tgApkUrl || siteSettings.apkFileUrl || siteSettings.apkDownloadUrl
    ? `\n\n⬇ DOWNLOAD APK: ${tgApkUrl || siteSettings.apkFileUrl || `${previewSiteUrl}/download`}`
    : ""
}

🍿 ${(siteSettings.telegramAnnouncementFooter || "Stream original Donghua in Ultra HD on {siteName}!").replace(/\{siteName\}/gi, siteSettings.siteName || "Anime Donghuo")}`}
                </div>
              </div>

              {/* Recent Announcement Logs */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-orange-400">
                  📜 Recent Telegram Broadcast Logs
                </h3>
                <div className="max-h-64 overflow-y-auto space-y-2 text-xs">
                  {(tgConfig?.recentLogs || []).map((log) => (
                    <div
                      key={log._id}
                      className="flex items-center justify-between rounded-lg bg-zinc-900 p-2.5 border border-zinc-800/80"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-white">{log.title}</p>
                        <p className="text-[11px] text-zinc-400">
                          {log.status === "success" ? "✓ Sent" : `✕ Failed: ${log.errorMessage || "Unknown error"}`}
                        </p>
                      </div>
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                          log.status === "success" ? "bg-emerald-950 text-emerald-400" : "bg-red-950 text-red-400"
                        }`}
                      >
                        {log.status}
                      </span>
                    </div>
                  ))}

                  {(!tgConfig?.recentLogs || tgConfig.recentLogs.length === 0) && (
                    <p className="text-center text-zinc-500 py-4">No recent announcement logs recorded.</p>
                  )}
                </div>
              </div>

              {/* Dailymotion Proxy Status Bar */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-orange-400">
                    📡 Dailymotion Proxy Status
                  </h3>
                  <div className="flex items-center gap-2">
                    <span className="rounded-lg bg-zinc-800 px-2 py-1 text-[10px] font-bold text-zinc-300">
                      {(dmStatus?.proxies || []).length} saved ·{" "}
                      <span className="text-emerald-400">
                        {(dmStatus?.proxies || []).filter((p) => p.status === "online").length} online
                      </span>{" "}
                      ·{" "}
                      <span className="text-amber-400">
                        {(dmStatus?.proxies || []).filter((p) => p.status !== "online").length} offline
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={recheckAllSaved}
                      disabled={dmBusy}
                      className="rounded bg-orange-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-orange-500 disabled:opacity-50"
                    >
                      {dmBusy ? "Checking…" : "Re-check All"}
                    </button>
                  </div>
                </div>

                {/* Status bar: direct + each proxy */}
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 p-3">
                  {(() => {
                    const d = dmStatus?.direct;
                    const directOk = d && d.ok === true;
                    const directNever = !d || d.ok === null || d.ok === undefined;
                    return (
                      <span
                        className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold ${
                          directNever
                            ? "bg-zinc-800 text-zinc-400"
                            : directOk
                            ? "bg-emerald-950 text-emerald-400"
                            : "bg-red-950 text-red-400"
                        }`}
                      >
                        <span
                          className={`h-2 w-2 rounded-full ${
                            directNever ? "bg-zinc-500" : directOk ? "bg-emerald-400" : "bg-red-400"
                          }`}
                        />
                        Direct {directOk ? `· ${d.latencyMs || 0}ms` : directNever ? "· not tested" : "· blocked"}
                      </span>
                    );
                  })()}

                  {(dmStatus?.proxies || []).map((p) => (
                    <span
                      key={p.url}
                      title={`${p.url}${p.lastError ? ` — ${p.lastError}` : ""}`}
                      className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold ${
                        p.status === "online" ? "bg-emerald-950 text-emerald-400" : "bg-red-950 text-red-400"
                      }`}
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          p.status === "online" ? "bg-emerald-400" : "bg-red-400"
                        }`}
                      />
                      {new URL(p.url).host} {p.status === "online" ? `· ${p.latencyMs || 0}ms` : "· offline"}
                    </span>
                  ))}

                  {(!dmStatus?.proxies || dmStatus.proxies.length === 0) && (
                    <span className="text-[11px] font-semibold text-zinc-500">
                      No proxies saved yet — add one below or via the bot
                    </span>
                  )}
                </div>

                {/* Direct test + add proxy */}
                <div className="space-y-2">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="http://host:port (or http://user:pass@host:port)"
                      className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white focus:outline-none focus:border-orange-500"
                      value={proxyInput}
                      onChange={(e) => setProxyInput(e.target.value)}
                    />
                    <button
                      type="button"
                      disabled={dmBusy || !proxyInput.trim()}
                      onClick={() => {
                        handleDmAction("add", { url: proxyInput.trim() });
                        setProxyInput("");
                      }}
                      className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
                    >
                      Add &amp; Check
                    </button>
                    <button
                      type="button"
                      disabled={dmBusy}
                      onClick={() => handleDmAction("check_direct")}
                      className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-bold text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      Test Direct
                    </button>
                  </div>
                  <p className="text-[11px] text-zinc-500">
                    A proxy is saved when it can carry a request right now (a page opened through it, not
                    only Dailymotion — that test rejected most of a good list). Proxies feed the player
                    resolver automatically — no extra setup on content.
                  </p>
                </div>

                {/* Bulk check: upload a file or paste a list — no bot needed */}
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                      📄 Check a proxy list here (no bot needed)
                    </p>
                    <button
                      type="button"
                      disabled={dmBusy}
                      onClick={() => handleDmAction("sweep", { force: true })}
                      title="Re-check only the offline proxies and discard the ones that have been dead for over a day"
                      className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[10px] font-bold text-amber-300 hover:bg-zinc-800 disabled:opacity-40"
                    >
                      🧹 Tidy offline
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="file"
                      accept=".txt,text/plain"
                      className="min-w-0 flex-1 text-[11px] text-zinc-400 file:mr-2 file:rounded-lg file:border-0 file:bg-orange-600 file:px-3 file:py-2 file:text-[11px] file:font-bold file:text-white hover:file:bg-orange-500 file:cursor-pointer"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (!f) return;
                        // A 25,000-line proxy file is well over 512 KB; it is
                        // streamed through in parts, so the cap is on absurdity
                        // (50 MB), not on a normal bought list.
                        if (f.size > 50 * 1024 * 1024) {
                          notify("File too large (max 50 MB)", "error");
                          return;
                        }
                        f.text().then((txt) => runFileCheck(txt));
                      }}
                    />
                  </div>
                  <textarea
                    placeholder="…or paste proxies here (one per line: http://host:port)"
                    rows={3}
                    value={pasteInput}
                    onChange={(e) => setPasteInput(e.target.value)}
                    className="w-full resize-y rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-[11px] text-white focus:outline-none focus:border-orange-500"
                  />
                  <button
                    type="button"
                    disabled={dmBusy || !pasteInput.trim()}
                    onClick={() => {
                      runFileCheck(pasteInput);
                      setPasteInput("");
                    }}
                    className="w-full rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
                  >
                    {dmBusy ? `Checking… ${dmProgress?.checked || 0}/${dmProgress?.total || "?"}` : "Check & Save (any size — the working ones are kept)"}
                  </button>
                  <p className="text-[10px] leading-relaxed text-zinc-500">
                    Any list size is accepted (a 25,000-line file included). It is checked in short parts,
                    a hundred sockets at a time, so the site stays fast; the bar below shows how far it
                    has got. Every proxy that answers is kept; the ones that fail are listed with the
                    reason, and a saved proxy is only dropped after it has been dead for over a day.
                  </p>
                  {dmProgress && (
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-zinc-300">
                        <span>
                          {dmProgress.checked} / {dmProgress.total || "?"} checked
                          {dmProgress.done ? " — done" : dmBusy ? " — continuing…" : ""}
                        </span>
                        <span className="flex items-center gap-2">
                          <span className="text-emerald-400">{dmProgress.saved || 0} working</span>
                          <span className="text-red-400">{dmProgress.failed || 0} failed</span>
                          {dmProgress.added ? (
                            <span className="text-sky-300">{dmProgress.added} new</span>
                          ) : null}
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                        <div
                          className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                          style={{
                            width: `${
                              dmProgress.total
                                ? Math.min(100, Math.round((dmProgress.checked / dmProgress.total) * 100))
                                : 0
                            }%`,
                          }}
                        />
                      </div>
                      {dmProgress.error ? (
                        <p className="rounded bg-red-950/50 px-2 py-1 text-[10px] font-semibold text-red-300">
                          Stopped: {dmProgress.error}
                        </p>
                      ) : null}
                    </div>
                  )}
                  {dmResults.length > 0 && (
                    <div className="space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-950 p-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                          Result lines{" "}
                          <span className="text-white">
                            {dmFailOnly
                              ? dmResults.filter((l) => l.startsWith("❌")).length
                              : dmResults.length}
                          </span>
                        </p>
                        <label className="flex items-center gap-1 text-[10px] font-semibold text-zinc-400">
                          <input
                            type="checkbox"
                            checked={dmFailOnly}
                            onChange={(e) => setDmFailOnly(e.target.checked)}
                            className="h-3 w-3 accent-red-500"
                          />
                          failures only
                        </label>
                      </div>
                      <div className="max-h-72 space-y-0.5 overflow-y-auto">
                        {(dmFailOnly ? dmResults.filter((l) => l.startsWith("❌")) : dmResults).map((l, i) => (
                          <p
                            key={i}
                            className={`whitespace-pre-wrap break-all font-mono text-[11px] ${
                              l.startsWith("✅")
                                ? "text-emerald-400"
                                : l.startsWith("❌")
                                ? "text-red-400"
                                : "font-bold text-zinc-300"
                            }`}
                          >
                            {l || " "}
                          </p>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

              {dmNote && (
                  <div
                    className={`space-y-1 rounded-lg border px-2.5 py-2 ${
                      dmNote.ok
                        ? "border-emerald-900 bg-emerald-950/40"
                        : "border-red-900 bg-red-950/40"
                    }`}
                  >
                    <p className={`text-[11px] font-bold ${dmNote.ok ? "text-emerald-300" : "text-red-300"}`}>
                      {dmNote.ok ? "✅" : "⚠"} {dmNote.text}
                    </p>
                    {dmNote.detail && <p className="text-[10px] text-zinc-400">{dmNote.detail}</p>}
                    {dmNote.dropped.length > 0 && (
                      <details>
                        <summary className="cursor-pointer text-[10px] font-semibold text-amber-300">
                          {dmNote.dropped.length} discarded — tap to see which
                        </summary>
                        <ul className="mt-1 space-y-0.5">
                          {dmNote.dropped.map((d) => (
                            <li key={d} className="break-all font-mono text-[10px] text-zinc-500">
                              {d}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                )}

                {/* Saved proxy pool — counters that add up, and every entry reachable */}
                {(() => {
                  const all = dmStatus?.proxies || [];
                  if (!all.length) return null;
                  const online = all.filter((p) => p.status === "online");
                  const dead = all.filter((p) => p.status === "dead");
                  const offline = all.filter((p) => p.status !== "online" && p.status !== "dead");
                  const shown =
                    dmFilter === "online" ? online : dmFilter === "offline" ? offline : dmFilter === "dead" ? dead : all;
                  const LIMIT = 60;
                  const visible = dmShowAll ? shown : shown.slice(0, LIMIT);
                  const chip = (id, label, count, colour) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setDmFilter(id);
                        setDmShowAll(false);
                      }}
                      className={`rounded-lg px-2 py-1 text-[10px] font-bold ${
                        dmFilter === id ? "bg-zinc-700 text-white" : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800"
                      }`}
                    >
                      {label} <span className={colour}>{count}</span>
                    </button>
                  );
                  return (
                    <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/60 p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                          🗂️ Saved proxies <span className="text-white">{all.length}</span>
                        </p>
                        <div className="flex flex-wrap items-center gap-1">
                          {chip("all", "All", all.length, "text-white")}
                          {chip("online", "Online", online.length, "text-emerald-400")}
                          {chip("offline", "Offline", offline.length, "text-amber-400")}
                          {chip("dead", "Dead", dead.length, "text-red-400")}
                        </div>
                      </div>
                      <p className="text-[10px] text-zinc-500">
                        Every saved proxy is listed here — online and offline. The player tries the fastest
                        online ones first; offline entries are kept so a bad patch of network never loses a
                        proxy you paid for. Only one dead for over a day is discarded.
                      </p>
                      <div className="max-h-96 space-y-1.5 overflow-y-auto pr-1">
                        {visible.map((p) => (
                          <div
                            key={p.url}
                            className="flex items-center justify-between gap-2 rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold text-white">{p.url}</p>
                              <p className="text-[11px] text-zinc-500">
                                {p.status === "online" ? (
                                  <span className="font-semibold text-emerald-400">
                                    ● reached · {p.latencyMs || 0}ms
                                    {p.httpStatus ? ` · HTTP ${p.httpStatus}` : ""}
                                  </span>
                                ) : (
                                  <span className={p.status === "dead" ? "font-semibold text-red-400" : "font-semibold text-amber-400"}>
                                    ●{" "}
                                    {p.status === "dead"
                                      ? "dead — gone for over a day"
                                      : p.lastReason === "timeout"
                                      ? "no answer in time"
                                      : p.lastReason === "dead"
                                      ? "connection refused"
                                      : p.lastReason === "blocked"
                                      ? "proxy needs a password (407)"
                                      : p.lastReason === "invalid"
                                      ? "not a valid http://host:port"
                                      : "unreachable"}
                                  </span>
                                )}
                                {p.status !== "online" && p.failStreak > 1 ? ` · failed ${p.failStreak}× in a row` : ""}
                                {p.status !== "online" && p.lastError ? ` · ${p.lastError}` : ""}
                                <span className="block text-[10px] text-zinc-600">
                                  {p.lastChecked
                                    ? `checked ${Math.max(0, Math.round((Date.now() - p.lastChecked) / 60000))}m ago`
                                    : "never checked"}
                                  {p.checkCount ? ` · ${p.checkCount} check${p.checkCount === 1 ? "" : "s"}` : ""}
                                  {p.lastSuccess
                                    ? ` · last worked ${Math.max(0, Math.round((Date.now() - p.lastSuccess) / 3600000))}h ago`
                                    : ""}
                                </span>
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={dmBusy}
                              onClick={() => handleDmAction("remove", { url: p.url })}
                              className="shrink-0 rounded bg-red-950/70 px-2.5 py-1 text-[11px] font-bold text-red-400 hover:bg-red-900/60 disabled:opacity-50"
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                        {!shown.length && (
                          <p className="py-3 text-center text-[11px] text-zinc-500">
                            No proxy in this filter.
                          </p>
                        )}
                      </div>
                      {shown.length > visible.length && (
                        <button
                          type="button"
                          onClick={() => setDmShowAll(true)}
                          className="w-full rounded-lg border border-zinc-700 bg-zinc-900 py-1.5 text-[11px] font-bold text-zinc-300 hover:bg-zinc-800"
                        >
                          Show all {shown.length} (showing {visible.length})
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* Webhook (bot commands) + diagnostics */}
                {/* Webhook (bot commands) + diagnostics */}
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                      Telegram Bot Proxy Commands
                    </p>
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                          whInfo?.url
                            ? "bg-emerald-950 text-emerald-400"
                            : "bg-amber-950 text-amber-400"
                        }`}
                      >
                        {whInfo?.url ? "Webhook registered" : "Webhook NOT registered"}
                      </span>
                      <button
                        type="button"
                        disabled={dmBusy}
                        onClick={loadDmStatus}
                        className="rounded bg-zinc-800 px-2 py-0.5 text-[10px] font-bold text-zinc-300 hover:bg-zinc-700 disabled:opacity-50"
                      >
                        ⟳
                      </button>
                    </div>
                  </div>

                  {/* Live diagnostics: is Telegram actually delivering? */}
                  <div className="rounded-lg bg-zinc-950/80 border border-zinc-800 p-2.5 space-y-1 text-[11px]">
                    <p className="text-zinc-400">
                      Registered on Telegram:{" "}
                      {whInfo?.url ? (
                        <span className="text-emerald-400 break-all">{whInfo.url}</span>
                      ) : (
                        <span className="text-red-400">none {whInfo?.error ? `— ${whInfo.error}` : ""}</span>
                      )}
                    </p>
                    {whInfo?.autoConnected && (
                      <p className="text-emerald-400 font-bold">
                        ⚡ Webhook was missing — it was re-registered automatically just now.
                      </p>
                    )}
                    {whInfo?.reSynced && (
                      <p className="text-emerald-400 font-bold">
                        ⚡ Webhook was registered to a different address — replaced with this site's just now.
                      </p>
                    )}
                    {whInfo?.url && (
                      <p className="text-zinc-500">
                        Pending updates: <span className="text-zinc-300 font-bold">{whInfo.pendingUpdates}</span>
                        {whInfo.lastError ? (
                          <span className="text-red-400"> · last error: {whInfo.lastError}</span>
                        ) : null}
                      </p>
                    )}
                    <p className="text-zinc-400">
                      Last bot message:{" "}
                      {dmStatus?.webhookHit?.lastAt ? (
                        <span className="text-zinc-200">
                          {Math.max(0, Math.round((Date.now() - dmStatus.webhookHit.lastAt) / 1000))}s ago · chat #
                          {dmStatus.webhookHit.fromId || "?"} · <span className="text-orange-400">{dmStatus.webhookHit.command}</span> →{" "}
                          {dmStatus.webhookHit.decision}
                        </span>
                      ) : (
                        <span className="text-amber-400">never received — check that you chat the right bot and the URL above</span>
                      )}
                    </p>
                    {whInfo?.botUsername && (
                      <p className="text-zinc-400">
                        Bot:{" "}
                        <span className="font-bold text-sky-400">@{whInfo.botUsername}</span>{" "}
                        <span className="text-zinc-600">— make sure you chat exactly this bot</span>
                      </p>
                    )}
                    {dmStatus?.buildId && (
                      <p className="text-zinc-600">
                        Server build: <span className="text-zinc-400 font-mono">{dmStatus.buildId}</span>
                      </p>
                    )}
                    <p className="text-zinc-400">
                      Owner:{" "}
                      {dmStatus?.ownerChatId ? (
                        <span className="text-emerald-400">chat #{dmStatus.ownerChatId} (set in this panel — overrides env var)</span>
                      ) : dmStatus?.envOwnerId ? (
                        <span className="text-emerald-400">chat #{dmStatus.envOwnerId} (TELEGRAM_OWNER_ID env var)</span>
                      ) : dmStatus?.claimedChatId ? (
                        <span className="text-amber-400">claimed chat #{dmStatus.claimedChatId}</span>
                      ) : (
                        <span className="text-red-400">none — set the owner id below</span>
                      )}
                    </p>
                  </div>

                  {/* Owner + login code — settable directly from the panel (no redeploy) */}
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        inputMode="numeric"
                        placeholder="Owner Telegram chat id (e.g. 123456789 — find yours via @userinfobot)"
                        className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white focus:outline-none focus:border-orange-500"
                        value={ownerInput}
                        onChange={(e) => setOwnerInput(e.target.value)}
                      />
                      <button
                        type="button"
                        disabled={dmBusy}
                        onClick={() => handleDmAction("set_owner", { ownerChatId: ownerInput.trim() })}
                        className="rounded-lg bg-orange-600 px-3 py-2 text-xs font-bold text-white hover:bg-orange-500 disabled:opacity-50"
                      >
                        {dmStatus?.ownerChatId ? "Update Owner" : "Set Owner"}
                      </button>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="Bot login code (default AYU)"
                        className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white focus:outline-none focus:border-orange-500"
                        value={loginCodeInput}
                        onChange={(e) => setLoginCodeInput(e.target.value)}
                      />
                      <button
                        type="button"
                        disabled={dmBusy}
                        onClick={() => handleDmAction("set_login_code", { loginCode: loginCodeInput.trim() })}
                        className="rounded-lg bg-orange-600 px-3 py-2 text-xs font-bold text-white hover:bg-orange-500 disabled:opacity-50"
                      >
                        Save Code
                      </button>
                    </div>
                    <p className="text-[11px] text-zinc-500">
                      Easiest: send <code className="text-orange-400">/login AYU</code> to the bot — that chat instantly
                      becomes the owner (no /admin, no env vars, no redeploy).
                    </p>
                    <p className="text-[11px] text-zinc-500">
                      The webhook no longer uses a secret — the login code (above) is the gate, so set a
                      code only you know.
                    </p>
                  </div>

                  <p className="text-[11px] text-zinc-500 leading-relaxed">
                    In your Telegram app, open a chat with the bot: <code className="text-orange-400">/login AYU</code>{" "}
                    (once), then <code className="text-orange-400">/proxychk http://host:port</code> or{" "}
                    <strong>send a text file</strong> (one proxy per line — all are checked, only the ones that
                    answer are kept). Also: <code className="text-orange-400">/proxy list</code>,{" "}
                    <code className="text-orange-400">/proxy check</code>, <code className="text-orange-400">/proxy remove 1</code>,{" "}
                    <code className="text-orange-400">/status</code>
                  </p>
                  <button
                    type="button"
                    disabled={dmBusy}
                    onClick={() => handleDmAction("connect_webhook")}
                    className="w-full rounded-lg bg-zinc-800 px-3 py-2 text-xs font-bold text-white hover:bg-zinc-700 disabled:opacity-50"
                  >
                    {whInfo?.url ? "Re-connect Webhook" : "Connect Webhook to Bot"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: SITE SETTINGS & PRIVATE PUBLISHING API */}
      {activeTab === "settings" && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Website General Settings */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                try {
                  const res = await fetch("/api/admin/settings", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(siteSettings),
                  });
                  const data = await res.json();
                  setBusy(false);
                  if (res.ok) {
                    if (data.settings) {
                      setSiteSettings((prev) => ({ ...prev, ...data.settings }));
                    }
                    // Immediately refresh root layout (Navbar + Footer + Title) in the live browser!
                    router.refresh();
                    notify("Website & branding settings updated immediately across your entire site!", "success");
                  } else {
                    notify(data.error || "Failed", "error");
                  }
                } catch (err) {
                  setBusy(false);
                  notify(err.message, "error");
                }
              }}
              className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6 space-y-4"
            >
              <h3 className="text-sm font-black text-white border-b border-zinc-800 pb-3">
                🌐 Full Website, Branding, Telegram &amp; Copyright Settings
              </h3>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelClass}>Site Name (Navbar, Footer, Titles, Legal)</label>
                  <input
                    type="text"
                    className={inputClass}
                    placeholder="e.g. Anime Donghuo"
                    value={siteSettings.siteName || ""}
                    onChange={(e) => setSiteSettings((p) => ({ ...p, siteName: e.target.value }))}
                  />
                </div>

                <div>
                  <label className={labelClass}>Header Tagline (Under Logo)</label>
                  <input
                    type="text"
                    className={inputClass}
                    placeholder="e.g. Original Streaming"
                    value={siteSettings.siteTagline ?? ""}
                    onChange={(e) => setSiteSettings((p) => ({ ...p, siteTagline: e.target.value }))}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelClass}>Site Public URL</label>
                  <input
                    type="url"
                    className={inputClass}
                    value={siteSettings.siteUrl || ""}
                    onChange={(e) => setSiteSettings((p) => ({ ...p, siteUrl: e.target.value }))}
                  />
                </div>

                <div>
                  <label className={labelClass}>Official Contact / DMCA Email</label>
                  <input
                    type="text"
                    className={inputClass}
                    placeholder="contact@yourdomain.com"
                    value={siteSettings.contactEmail ?? ""}
                    onChange={(e) => setSiteSettings((p) => ({ ...p, contactEmail: e.target.value }))}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-blue-900/40 bg-blue-950/15 p-3.5 space-y-3">
                <p className="text-[11px] font-bold uppercase tracking-wider text-blue-400">
                  ✈ Public Telegram &amp; Bot Links (Leave empty to hide button on site)
                </p>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className={labelClass}>Telegram Channel Public Link</label>
                    <input
                      type="text"
                      className={inputClass}
                      placeholder="https://t.me/YourChannel (or leave empty to hide)"
                      value={siteSettings.telegramChannelUrl ?? ""}
                      onChange={(e) =>
                        setSiteSettings((p) => ({ ...p, telegramChannelUrl: e.target.value }))
                      }
                    />
                  </div>

                  <div>
                    <label className={labelClass}>Telegram Bot Public Link (Optional)</label>
                    <input
                      type="text"
                      className={inputClass}
                      placeholder="https://t.me/YourBot (optional)"
                      value={siteSettings.telegramBotUrl ?? ""}
                      onChange={(e) =>
                        setSiteSettings((p) => ({ ...p, telegramBotUrl: e.target.value }))
                      }
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className={labelClass}>Sidebar Telegram Card Title</label>
                    <input
                      type="text"
                      className={inputClass}
                      placeholder="{siteName} Telegram"
                      value={siteSettings.telegramCardTitle ?? ""}
                      onChange={(e) =>
                        setSiteSettings((p) => ({ ...p, telegramCardTitle: e.target.value }))
                      }
                    />
                  </div>

                  <div>
                    <label className={labelClass}>Footer Telegram Button Label</label>
                    <input
                      type="text"
                      className={inputClass}
                      placeholder="Join Official Telegram"
                      value={siteSettings.telegramButtonLabel ?? ""}
                      onChange={(e) =>
                        setSiteSettings((p) => ({ ...p, telegramButtonLabel: e.target.value }))
                      }
                    />
                  </div>
                </div>

                <div>
                  <label className={labelClass}>Telegram Broadcast Footer Text</label>
                  <input
                    type="text"
                    className={inputClass}
                    placeholder="Stream original Donghua in Ultra HD on {siteName}!"
                    value={siteSettings.telegramAnnouncementFooter ?? ""}
                    onChange={(e) =>
                      setSiteSettings((p) => ({
                        ...p,
                        telegramAnnouncementFooter: e.target.value,
                      }))
                    }
                  />
                </div>
              </div>

              <div className="rounded-xl border border-emerald-900/40 bg-emerald-950/15 p-3.5 space-y-3">
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                  📱 Android App &amp; Direct APK Download Customization
                </p>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className={labelClass}>
                      Direct APK File Download URL (Shown on /download)
                    </label>
                    <input
                      type="text"
                      className={inputClass}
                      placeholder="https://yourdomain.com/app.apk or Google Drive / GitHub Release .apk"
                      value={siteSettings.apkFileUrl ?? ""}
                      onChange={(e) =>
                        setSiteSettings((p) => ({ ...p, apkFileUrl: e.target.value }))
                      }
                    />
                    <p className="mt-1 text-[10px] text-zinc-500">
                      Paste your direct <code>.apk</code> link here to show a real 1-click APK Download button instead of &quot;Get APK via Telegram&quot;.
                    </p>
                  </div>

                  <div>
                    <label className={labelClass}>APK Download Button Label</label>
                    <input
                      type="text"
                      className={inputClass}
                      placeholder="⬇ Download Android APK"
                      value={siteSettings.apkButtonLabel ?? ""}
                      onChange={(e) =>
                        setSiteSettings((p) => ({ ...p, apkButtonLabel: e.target.value }))
                      }
                    />
                  </div>
                </div>

                <div>
                  <label className={labelClass}>
                    Navbar / Sidebar App Page Link (Leave empty to hide App buttons across site)
                  </label>
                  <input
                    type="text"
                    className={inputClass}
                    placeholder="/download or https://..."
                    value={siteSettings.apkDownloadUrl ?? ""}
                    onChange={(e) =>
                      setSiteSettings((p) => ({ ...p, apkDownloadUrl: e.target.value }))
                    }
                  />
                </div>
              </div>

              <div>
                <label className={labelClass}>SEO Meta Description</label>
                <textarea
                  rows={2}
                  className={inputClass}
                  placeholder="Watch and download high-quality original Chinese 3D & 2D Donghua..."
                  value={siteSettings.description ?? ""}
                  onChange={(e) => setSiteSettings((p) => ({ ...p, description: e.target.value }))}
                />
              </div>

              <div>
                <label className={labelClass}>Footer About Paragraph</label>
                <textarea
                  rows={2}
                  className={inputClass}
                  placeholder="Short description shown in the website footer..."
                  value={siteSettings.footerDescription ?? ""}
                  onChange={(e) =>
                    setSiteSettings((p) => ({ ...p, footerDescription: e.target.value }))
                  }
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelClass}>
                    Copyright Text <span className="text-[10px] text-zinc-500">(supports {"{year}"} &amp; {"{siteName}"})</span>
                  </label>
                  <input
                    type="text"
                    className={inputClass}
                    placeholder="© {year} {siteName}. All rights reserved."
                    value={siteSettings.copyrightText ?? ""}
                    onChange={(e) =>
                      setSiteSettings((p) => ({ ...p, copyrightText: e.target.value }))
                    }
                  />
                </div>

                <div>
                  <label className={labelClass}>Footer Right Tagline</label>
                  <input
                    type="text"
                    className={inputClass}
                    placeholder="Cinematic Donghua Streaming • Mobile First • Ultra HD Quality"
                    value={siteSettings.footerSubtext ?? ""}
                    onChange={(e) =>
                      setSiteSettings((p) => ({ ...p, footerSubtext: e.target.value }))
                    }
                  />
                </div>
              </div>

              {/* Anti-Inspect / Anti-Source-Theft / Require-JS Shield Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-orange-900/50 bg-zinc-900/80 p-4">
                <div className="space-y-0.5">
                  <h4 className="text-xs font-black text-white flex items-center gap-1.5">
                    <span>🛡️</span>
                    <span>Anti-Inspect, View-Source &amp; Require-JavaScript Shield</span>
                  </h4>
                  <p className="text-[11px] text-zinc-400 max-w-2xl">
                    Blocks right-click, <code className="text-orange-400">F12</code>, <code className="text-orange-400">Ctrl+Shift+I/J/C</code>, and <code className="text-orange-400">Ctrl+U</code>, seals player/download URLs out of Page Source, locks the site if JavaScript is disabled, and auto-terminates public tabs when DevTools opens. (Admin Panel is never locked.)
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={siteSettings.antiInspectEnabled !== false}
                    onChange={(e) =>
                      setSiteSettings((p) => ({
                        ...p,
                        antiInspectEnabled: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 accent-orange-500 rounded cursor-pointer"
                  />
                  <span
                    className={`text-xs font-extrabold ${
                      siteSettings.antiInspectEnabled !== false
                        ? "text-emerald-400"
                        : "text-zinc-400"
                    }`}
                  >
                    {siteSettings.antiInspectEnabled !== false ? "ENABLED (Protected)" : "DISABLED"}
                  </span>
                </label>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-orange-600 px-6 py-2.5 text-xs font-bold text-white hover:bg-orange-500 disabled:opacity-50"
                >
                  {busy ? "Saving..." : "Save All Website & Branding Settings"}
                </button>
              </div>
            </form>

            {/* Private Publishing API Key Manager & Interactive Guide */}
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
                <div>
                  <h3 className="text-sm font-black text-white">
                    🔐 Private Publishing API &amp; Key Manager (For Bots &amp; Automation)
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    Generate or view your API key right here, and open <code className="text-orange-400">/api/publish</code> anytime for the full interactive guide &amp; live tester!
                  </p>
                </div>
                <span
                  className={`rounded px-2.5 py-1 text-xs font-bold ${
                    siteSettings.hasPublishKey
                      ? "bg-emerald-950 text-emerald-400 border border-emerald-800/60"
                      : "bg-amber-950 text-amber-400 border border-amber-800/60"
                  }`}
                >
                  {siteSettings.hasPublishKey ? "● API Key Active" : "⚠ No API Key Yet"}
                </span>
              </div>

              {/* Active API Key Box + Generate / Copy / Custom Key */}
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-zinc-300">
                    Your Active <code className="text-emerald-400">X-API-Key</code>:
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {siteSettings.publishApiKey && (
                      <>
                        <button
                          type="button"
                          onClick={() => setShowPublishKey((v) => !v)}
                          className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[11px] font-bold text-zinc-300 hover:bg-zinc-800"
                        >
                          {showPublishKey ? "🙈 Hide Key" : "👁 Reveal Key"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(siteSettings.publishApiKey);
                            notify("Copied Publishing API Key to clipboard!", "success");
                          }}
                          className="rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-emerald-500"
                        >
                          📋 Copy API Key
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={publishKeyBusy}
                      onClick={async () => {
                        setPublishKeyBusy(true);
                        try {
                          const res = await fetch("/api/admin/settings", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ action: "generate_publish_key" }),
                          });
                          const d = await res.json();
                          if (!res.ok) throw new Error(d.error || "Failed to generate key");
                          setSiteSettings((p) => ({
                            ...p,
                            hasPublishKey: true,
                            publishApiKey: d.publishApiKey,
                            publishKeySource: "admin_db",
                          }));
                          setShowPublishKey(true);
                          notify(d.message || "Generated new Publishing API Key!", "success");
                        } catch (err) {
                          notify(err.message, "error");
                        } finally {
                          setPublishKeyBusy(false);
                        }
                      }}
                      className="rounded-lg bg-orange-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-orange-500 disabled:opacity-50"
                    >
                      {publishKeyBusy
                        ? "Generating..."
                        : siteSettings.hasPublishKey
                        ? "↻ Rotate / New Key"
                        : "⚡ Generate API Key Now"}
                    </button>
                  </div>
                </div>

                <div className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-emerald-400 break-all">
                  {siteSettings.publishApiKey
                    ? showPublishKey
                      ? siteSettings.publishApiKey
                      : `${siteSettings.publishApiKey.slice(0, 8)}${"•".repeat(24)}${siteSettings.publishApiKey.slice(-4)}`
                    : "No key generated yet — click '⚡ Generate API Key Now' above to create one in 1 click!"}
                </div>

                {/* Optional custom key input */}
                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <input
                    type="text"
                    placeholder="Or set your own custom API key (min 12 chars)..."
                    value={customPublishKeyInput}
                    onChange={(e) => setCustomPublishKeyInput(e.target.value)}
                    className={inputClass}
                  />
                  <button
                    type="button"
                    disabled={publishKeyBusy || customPublishKeyInput.trim().length < 12}
                    onClick={async () => {
                      setPublishKeyBusy(true);
                      try {
                        const res = await fetch("/api/admin/settings", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            action: "save_publish_key",
                            publishApiKey: customPublishKeyInput.trim(),
                          }),
                        });
                        const d = await res.json();
                        if (!res.ok) throw new Error(d.error || "Failed to save key");
                        setSiteSettings((p) => ({
                          ...p,
                          hasPublishKey: true,
                          publishApiKey: d.publishApiKey,
                          publishKeySource: "admin_db",
                        }));
                        setCustomPublishKeyInput("");
                        setShowPublishKey(true);
                        notify("Custom Publishing API Key saved!", "success");
                      } catch (err) {
                        notify(err.message, "error");
                      } finally {
                        setPublishKeyBusy(false);
                      }
                    }}
                    className="whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-bold text-white hover:bg-zinc-700 disabled:opacity-40"
                  >
                    Save Custom Key
                  </button>
                </div>
              </div>

              {/* Endpoint & Open Full Interactive API Page */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-orange-900/50 bg-orange-950/20 p-3.5">
                <div className="text-xs text-zinc-200 space-y-0.5">
                  <p className="font-bold">
                    🌐 Endpoint URL: <code className="text-orange-400 font-mono">{previewSiteUrl}/api/publish</code>
                  </p>
                  <p className="text-[11px] text-zinc-400">
                    Open <code className="text-orange-400">/api/publish</code> in your browser anytime to view every action, JSON payload format, Python/Node bot examples, and a live API tester!
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href="/api/publish"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg bg-orange-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-orange-500 shadow"
                  >
                    📖 Open Interactive API Docs &amp; Tester ↗
                  </a>
                  <a
                    href="/api/publish?format=json"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-bold text-zinc-300 hover:bg-zinc-800"
                  >
                    {`{ } JSON Schema`}
                  </a>
                </div>
              </div>

              <div className="rounded-xl bg-zinc-900 p-3.5 space-y-1.5 text-xs font-mono">
                <p className="text-zinc-400">// Required Headers (or pass &quot;apiKey&quot; &amp; &quot;ayuPhrase&quot; inside JSON):</p>
                <p className="text-emerald-400">
                  X-API-Key: {siteSettings.publishApiKey && showPublishKey ? siteSettings.publishApiKey : "<YOUR_API_KEY>"}
                </p>
                <p className="text-orange-400">X-AYU-Phrase: AYU</p>
                <p className="text-zinc-400 pt-1">// Quick Episode Upload JSON:</p>
                <p className="text-zinc-300 whitespace-pre-wrap">{`{
  "ayuPhrase": "AYU",
  "action": "add_episode",
  "seriesSlug": "renegade-immortal",
  "number": 82,
  "servers": [{ "name": "Dailymotion (Fast HD)", "embedUrl": "https://dai.ly/x9abcde" }],
  "announce": true
}`}</p>
              </div>

              <div className="space-y-1.5 text-xs text-zinc-400">
                <p>• <strong>All 7 Supported Actions:</strong> <code>list_series</code>, <code>create_series</code>, <code>create_movie</code>, <code>add_episode</code>, <code>update_content</code>, <code>publish_content</code>, <code>announce_telegram</code>.</p>
                <p>• <strong>Auto AnimeXin Scrape via Bot:</strong> Pass <code>&quot;animexinUrl&quot;</code> or <code>&quot;animexinHtml&quot;</code> inside <code>add_episode</code> / <code>create_movie</code> and the server automatically extracts all English video mirrors!</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB: COMMENTS MODERATION ==================== */}
      {/* TAB: LINK CHECKER — opens one link through a browser-like request and
          shows the real redirect chain. Admin-only; one visit per click. */}
      {activeTab === "linkcheck" && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-5 space-y-4">
            <div>
              <h2 className="text-base font-black text-white">🔗 Link Checker</h2>
              <p className="mt-1 text-xs text-zinc-400">
                Opens the link exactly like a desktop browser, follows every redirect and shows where it
                really lands — plus the status of each hop. One visit per click; nothing is repeated in the
                background.
              </p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="url"
                value={lcUrl}
                onChange={(e) => setLcUrl(e.target.value)}
                placeholder="https://example.com/share/abc123"
                className="flex-1 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-orange-500 focus:outline-none"
              />
              <select
                value={lcProxy}
                onChange={(e) => setLcProxy(e.target.value)}
                className="rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 focus:border-orange-500 focus:outline-none"
              >
                <option value="">🌐 Direct (server IP)</option>
                {(dmStatus?.proxies || []).map((p) => (
                  <option key={p.url} value={p.url}>
                    {p.online ? "🟢" : "⚪"} {p.url} {p.latencyMs ? `· ${Math.round(p.latencyMs)}ms` : ""}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-400">
                proxies to test
                <input
                  type="number"
                  min={1}
                  value={lcCount}
                  placeholder="all"
                  onChange={(e) => setLcCount(e.target.value)}
                  className="w-16 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1 text-center text-xs font-bold text-white placeholder-zinc-500 focus:border-orange-500 focus:outline-none"
                />
                <span className="text-zinc-500">
                  {(dmStatus?.proxies || []).length === 0
                    ? ""
                    : `(${Number(lcCount) > 0 ? Math.min(Number(lcCount), (dmStatus?.proxies || []).length) : (dmStatus?.proxies || []).length} of ${(dmStatus?.proxies || []).length})`}
                </span>
              </label>

              <button
                type="button"
                disabled={lcBusy || !lcUrl.trim()}
                onClick={async () => {
                  if (!lcUrl.trim() || lcBusy) return;
                  setLcBusy(true);
                  setLcResult(null);
                  setLcAll([]);
                  try {
                    const res = await fetch("/api/admin/link-check", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ url: lcUrl.trim(), hold: lcHold ? 4000 : 0, ...(lcProxy ? { proxy: lcProxy } : {}) }),
                    });
                    const data = await res.json().catch(() => ({}));
                    setLcResult(res.ok ? data : { ok: false, error: data?.error || `HTTP ${res.status}`, chain: [] });
                  } catch (err) {
                    setLcResult({ ok: false, error: err.message, chain: [] });
                  } finally {
                    setLcBusy(false);
                  }
                }}
                className="rounded-xl bg-gradient-to-r from-orange-600 to-red-600 px-4 py-2 text-xs font-black text-white shadow disabled:opacity-50"
              >
                {lcBusy ? "Checking…" : "Open link"}
              </button>

              <button
                type="button"
                disabled={lcAllBusy || lcBusy || !lcUrl.trim() || (dmStatus?.proxies || []).length === 0}
                onClick={async () => {
                  const list = (dmStatus?.proxies || []).map((p) => p.url).filter(Boolean);
                  if (!lcUrl.trim() || list.length === 0 || lcAllBusy || lcBusy) return;
                  const proxy = list[Math.floor(Math.random() * list.length)];
                  setLcBusy(true);
                  setLcResult(null);
                  setLcAll([]);
                  setLcDest(null);
                  setLcSweepNote("");
                  try {
                    const res = await fetch("/api/admin/link-check", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ url: lcUrl.trim(), proxy, hold: lcHold ? 4000 : 0 }),
                    });
                    const data = await res.json().catch(() => ({}));
                    setLcpicked(proxy);
                    setLcResult(res.ok ? data : { ok: false, error: data?.error || `HTTP ${res.status}`, chain: [] });
                    if (typeof data?.multiProxyAllowed === "boolean") setLcMultiAllowed(data.multiProxyAllowed);
                    if (Array.isArray(data?.sweepHosts)) setLcHosts(data.sweepHosts);
                  } catch (err) {
                    setLcResult({ ok: false, error: err.message, chain: [] });
                  } finally {
                    setLcBusy(false);
                  }
                }}
                className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-bold text-zinc-200 hover:border-orange-500 hover:text-white disabled:opacity-50"
              >
                {lcBusy ? "Checking…" : "🎲 Try 1 proxy"}
              </button>

              <button
                type="button"
                disabled={lcAllBusy || lcBusy || !lcUrl.trim() || (dmStatus?.proxies || []).length === 0}
                onClick={() => lcRunSweep(lcUrl.trim())}
                className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-bold text-zinc-200 hover:border-orange-500 hover:text-white disabled:opacity-50"
              >
                {lcAllBusy ? "Checking all…" : "🔁 Try all proxies"}
              </button>

              {lcAllBusy && (
                <button
                  type="button"
                  onClick={() => {
                    lcAbortRef.current = true;
                  }}
                  className="rounded-xl border border-red-800 bg-red-950 px-4 py-2 text-xs font-black text-red-200"
                >
                  ■ Stop
                </button>
              )}

              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-zinc-400">
                <input
                  type="checkbox"
                  checked={lcHold}
                  onChange={(e) => setLcHold(e.target.checked)}
                  className="h-3.5 w-3.5 accent-orange-500"
                />
                stay-active test (wait 4s, then re-check the same route)
              </label>

              {lcHosts.length > 0 && (
                <p className="w-full text-[11px] text-zinc-500">
                  Always sweepable:{" "}
                  <span className="font-mono text-zinc-400">
                    {lcHosts.filter((h) => !/^animexin/.test(h)).join(", ")}
                    {lcHosts.some((h) => /^animexin/.test(h)) ? ", animexin.*" : ""}
                  </span>
                </p>
              )}

              <span className="text-[11px] text-zinc-500">
                {(dmStatus?.proxies || []).length} saved proxy
                {(dmStatus?.proxies || []).length === 1 ? "" : "ies"}
              </span>
            </div>
          </div>

          {lcResult && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-5 space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span
                  className={`rounded-lg px-2 py-1 font-black ${
                    lcResult.ok ? "bg-emerald-950 text-emerald-300" : "bg-red-950 text-red-300"
                  }`}
                >
                  {lcResult.ok ? `✓ ${lcResult.status}` : "✕ failed"}
                </span>
                <span className="text-zinc-400">{lcResult.ms ? `${lcResult.ms} ms` : ""}</span>
                {lcResult.viaProxy && <span className="text-zinc-500">via {lcPicked || "proxy"}</span>}
                {lcResult.redirected && <span className="text-amber-300">redirected</span>}
                {lcResult.holdMs > 0 && lcResult.stayActive !== null && lcResult.stayActive !== undefined && (
                  <span
                    className={`rounded-lg px-2 py-1 font-black ${
                      lcResult.stayActive ? "bg-emerald-950 text-emerald-300" : "bg-red-950 text-red-300"
                    }`}
                    title={lcResult.stayError || ""}
                  >
                    {lcResult.stayActive
                      ? `↻ still active after ${Math.round(lcResult.holdMs / 1000)}s`
                      : `⚠ dropped after ${Math.round(lcResult.holdMs / 1000)}s`}
                  </span>
                )}
              </div>

              {lcResult.error && <p className="text-xs font-semibold text-red-300">{lcResult.error}</p>}

              {lcResult.title && (
                <p className="text-sm font-bold text-white">
                  {lcResult.title}
                  <span className="ml-2 text-[11px] font-normal text-zinc-500">{lcResult.contentType}</span>
                </p>
              )}
              {lcResult.preview && <p className="text-xs leading-relaxed text-zinc-400">{lcResult.preview}</p>}

              {(lcResult.chain || []).length > 0 && (
                <ol className="space-y-1.5">
                  {(lcResult.chain || []).map((hop, i) => (
                    <li key={`${hop.url}-${i}`} className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2">
                      <div className="flex items-center gap-2 text-[11px] font-bold">
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">{i + 1}</span>
                        <span className={hop.error ? "text-red-300" : hop.status >= 400 ? "text-amber-300" : "text-emerald-300"}>
                          {hop.error ? hop.error : hop.status}
                        </span>
                        <span className="text-zinc-500">{hop.ms} ms</span>
                      </div>
                      <p className="mt-1 break-all font-mono text-[11px] text-zinc-300">{hop.url}</p>
                      {hop.location && (
                        <p className="mt-1 break-all font-mono text-[11px] text-orange-300">↳ {hop.location}</p>
                      )}
                    </li>
                  ))}
                </ol>
              )}

              {lcResult.finalUrl && lcResult.finalUrl !== lcResult.startUrl && (
                <p className="break-all font-mono text-[11px] text-emerald-300">Final: {lcResult.finalUrl}</p>
              )}

              {lcResult.finalUrl && (
                <button
                  type="button"
                  disabled={lcAllBusy || lcBusy || (dmStatus?.proxies || []).length === 0}
                  onClick={() => lcRunSweep(lcResult.finalUrl)}
                  className="rounded-lg border border-emerald-800 bg-emerald-950/70 px-3 py-1.5 text-[11px] font-bold text-emerald-200 hover:border-emerald-500 disabled:opacity-50"
                >
                  🔁 Sweep the destination ({lcHostOf(lcResult.finalUrl)})
                </button>
              )}



              {lcResult.finalUrl && (
                <button
                  type="button"
                  disabled={lcBusy}
                  onClick={async () => {
                    setLcBusy(true);
                    setLcDest(null);
                    try {
                      const res = await fetch("/api/admin/link-check", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ url: lcResult.finalUrl, hold: lcHold ? 4000 : 0, ...(lcProxy ? { proxy: lcProxy } : {}) }),
                      });
                      const data = await res.json().catch(() => ({}));
                      setLcDest(res.ok ? data : { ok: false, error: data?.error || `HTTP ${res.status}` });
                    } catch (err) {
                      setLcDest({ ok: false, error: err.message });
                    } finally {
                      setLcBusy(false);
                    }
                  }}
                  className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-bold text-zinc-300 hover:border-orange-500 hover:text-white disabled:opacity-50"
                >
                  {lcBusy ? "Opening…" : "↗ Open the destination as well"}
                </button>
              )}

              {lcDest && (
                <div className="rounded-lg border border-zinc-700 bg-zinc-900/60 p-3 space-y-1">
                  <p className="text-[11px] font-black text-emerald-300">
                    Destination {lcDest.ok ? `✓ ${lcDest.status}` : "✕ failed"} · {lcDest.ms ? `${lcDest.ms} ms` : ""}
                  </p>
                  {lcDest.title && <p className="text-xs font-bold text-white">{lcDest.title}</p>}
                  {lcDest.error && <p className="text-[11px] font-semibold text-red-300">{lcDest.error}</p>}
                  {lcDest.preview && <p className="text-[11px] text-zinc-400">{lcDest.preview}</p>}
                </div>
              )}
            </div>
          )}

          {lcSweepNote && (
            <div className="rounded-2xl border border-amber-800 bg-amber-950/70 p-4 text-xs font-semibold text-amber-200">
              {lcSweepNote}
            </div>
          )}

          {(lcAllBusy || lcAll.length > 0) && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-5 space-y-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] font-black text-zinc-300">
                  <span>
                    {lcAll.length} / {lcTotal || lcAll.length} proxies
                    {lcAllBusy && lcRunning ? ` — trying ${lcRunning}` : lcAllBusy ? " — finishing…" : " — done"}
                  </span>
                  <span className="text-emerald-300">
                    {Math.round(((lcTotal || lcAll.length) ? lcAll.length / (lcTotal || lcAll.length) : 0) * 100)}%
                  </span>
                </div>
                <div className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                    style={{
                      width: `${((lcTotal || lcAll.length) ? (lcAll.filter((r) => r.ok).length / (lcTotal || lcAll.length)) * 100 : 0)}%`,
                    }}
                  />
                  <div
                    className="h-full rounded-full bg-red-500 transition-all duration-300"
                    style={{
                      width: `${((lcTotal || lcAll.length) ? (lcAll.filter((r) => !r.ok).length / (lcTotal || lcAll.length)) * 100 : 0)}%`,
                    }}
                  />
                </div>
                <div className="flex flex-wrap gap-1">
                  {Array.from({ length: lcTotal || lcAll.length }).map((_, i) => {
                    const row = lcAll[i];
                    const state = !row ? "pending" : row.ok ? "pass" : "fail";
                    return (
                      <span
                        key={i}
                        title={row ? `${row.proxy} · ${row.ok ? "ok" : row.error || "failed"}` : "waiting"}
                        className={`h-2 w-3 rounded-sm ${
                          state === "pass"
                            ? "bg-emerald-500"
                            : state === "fail"
                            ? "bg-red-500"
                            : "bg-zinc-700 animate-pulse"
                        }`}
                      />
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs font-bold">
                <span className="text-zinc-200">
                  Saved proxies: <strong>{(dmStatus?.proxies || []).length}</strong> — swept{" "}
                  <strong>{lcAll.length}</strong> of {lcTotal || lcAll.length}
                </span>
                <span className="text-emerald-300">{lcAll.filter((r) => r.ok).length} reached the link</span>
                <span className="text-red-300">{lcAll.filter((r) => !r.ok && !r.skipped).length} failed</span>
                {lcAll.some((r) => r.skipped) && (
                  <span className="text-amber-300">
                    {lcAll.filter((r) => r.skipped).length} skipped (not in the saved pool)
                  </span>
                )}
                <span className="text-sky-300">
                  {lcAll.filter((r) => lcIsDailymotion(r.finalUrl)).length} landed on a Dailymotion host
                </span>
                <span className="text-zinc-300">
                  {lcAll.filter((r) => r.finalUrl && !lcIsDailymotion(r.finalUrl)).length} reached another host
                </span>
              </div>
              <div className="space-y-1.5">
                {lcAll.map((row) => (
                  <div
                    key={row.proxy}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-[11px]"
                  >
                    <span className={row.ok ? "text-emerald-300" : row.skipped ? "text-amber-300" : "text-red-300"}>
                      {row.ok ? "✓" : row.skipped ? "⚠" : "✕"}
                    </span>
                    <span className="font-mono text-zinc-300">{row.proxy}</span>
                    <span className={row.skipped ? "text-amber-300" : "text-zinc-500"}>
                      {row.status ? `HTTP ${row.status}` : row.error || ""}
                    </span>
                    <span className="text-zinc-500">{row.ms ? `${row.ms} ms` : ""}</span>
                    {row.holdMs > 0 && row.stayActive !== null && row.stayActive !== undefined && (
                      <span className={row.stayActive ? "font-bold text-emerald-300" : "font-bold text-amber-300"}>
                        {row.stayActive ? "↻ stayed active" : "⚠ dropped"}
                      </span>
                    )}
                    {row.finalUrl && <span className="break-all font-mono text-orange-300">→ {row.finalUrl}</span>}
                    <span className={lcIsDailymotion(row.finalUrl) ? "text-sky-300" : "text-zinc-400"}>
                      {row.finalUrl
                        ? lcIsDailymotion(row.finalUrl)
                          ? "▶ Dailymotion host"
                          : `✓ reached ${lcHostOf(row.finalUrl)}`
                        : row.ok
                        ? "✓ reached"
                        : "✕ no answer"}
                    </span>
                    {(row.chain || []).length > 1 && (
                      <details className="w-full">
                        <summary className="cursor-pointer text-[11px] text-zinc-500">
                          {row.chain.length} hops followed
                        </summary>
                        <ol className="mt-1 space-y-0.5 pl-3">
                          {row.chain.map((hop, k) => (
                            <li key={`${row.proxy}-${k}`} className="break-all font-mono text-[10px] text-zinc-500">
                              {k + 1}. {hop.status} {hop.url}
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-zinc-500">
                Failures here are reported only for this link — a proxy that fails stays available everywhere
                else in the site.
              </p>
            </div>
          )}
        </div>
      )}

      {activeTab === "comments" && (
        <div className="space-y-5 rounded-2xl border border-zinc-800 bg-zinc-950 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
            <div>
              <h2 className="text-lg font-black text-white">💬 Public Episode Comments Moderation</h2>
              <p className="text-xs text-zinc-400">
                Users can comment publicly on any episode — only you (admin) can delete or remove comments here or directly on any watch page.
              </p>
            </div>
            <button
              type="button"
              onClick={loadData}
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-bold text-zinc-200 hover:bg-zinc-800"
            >
              ↻ Refresh Comments
            </button>
          </div>

          {adminComments.length === 0 ? (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-10 text-center text-xs text-zinc-400">
              No public comments have been posted yet.
            </div>
          ) : (
            <div className="space-y-2.5">
              {adminComments.map((c) => (
                <div
                  key={c._id}
                  className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-bold text-white">{c.authorName || "Donghua Fan"}</span>
                      {c.isAdminAuthor && (
                        <span className="rounded bg-orange-600 px-1.5 py-0.5 text-[9px] font-black uppercase text-white">
                          ADMIN
                        </span>
                      )}
                      <a
                        href={`/watch/${c.seriesSlug}/${c.episodeNumber}#episode-comments`}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded bg-zinc-800 px-2 py-0.5 text-[11px] font-semibold text-orange-400 hover:underline"
                      >
                        {c.seriesTitle || c.seriesSlug} · Ep {c.episodeNumber} ↗
                      </a>
                      <span className="text-[11px] text-zinc-500">
                        {c.createdAt ? new Date(c.createdAt).toLocaleString() : ""}
                      </span>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-xs sm:text-sm text-zinc-200">
                      {c.message}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {confirmDeleteCommentId === c._id ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleAdminDeleteComment(c._id)}
                          className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-500"
                        >
                          Confirm Remove
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteCommentId(null)}
                          className="rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-300 hover:text-white"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteCommentId(c._id)}
                        className="rounded-lg border border-red-900/60 bg-red-950/70 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-900"
                      >
                        🗑 Remove
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 7: VISITOR STREAM REPORTS */}
      {activeTab === "reports" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-950/60 p-4">
            <div>
              <h2 className="text-sm font-bold text-white">🚩 Stream Reports</h2>
              <p className="text-[11px] text-zinc-400">
                Sent by viewers from the ⚠️ Report button inside the player. Fix the episode, then mark it fixed.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: "open", label: `Open (${reportCounts.open})` },
                { id: "fixed", label: `Fixed (${reportCounts.fixed})` },
                { id: "dismissed", label: `Dismissed (${reportCounts.dismissed})` },
                { id: "all", label: `All (${reportCounts.total})` },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={async () => {
                    setReportFilter(f.id);
                    await loadReports(f.id);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-[11px] font-bold transition ${
                    reportFilter === f.id
                      ? "bg-orange-600 text-white"
                      : "border border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {f.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => loadReports()}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-zinc-300 hover:bg-zinc-800"
              >
                ↻ Refresh
              </button>
            </div>
          </div>

          {reports.length === 0 ? (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-10 text-center text-xs text-zinc-500">
              No {reportFilter === "all" ? "" : reportFilter} reports right now. 🎉
            </div>
          ) : (
            <div className="space-y-2">
              {reports.map((r) => {
                const watchUrl = `/watch/${r.seriesSlug}/${r.episodeNumber || 1}`;
                return (
                  <div
                    key={r._id}
                    className={`rounded-xl border p-4 ${
                      r.status === "open"
                        ? "border-red-900/50 bg-red-950/20"
                        : "border-zinc-800 bg-zinc-950/60"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-sm font-bold text-white">
                          {r.seriesTitle || r.seriesSlug}
                          {r.episodeNumber ? <span className="text-orange-400"> · Episode {r.episodeNumber}</span> : null}
                        </p>
                        <p className="text-[11px] font-semibold text-red-300">
                          ⚠️ {r.reason}
                          {r.serverName ? <span className="text-zinc-400"> · player: {r.serverName}</span> : null}
                        </p>
                        {r.message ? (
                          <p className="rounded-lg border border-zinc-800 bg-zinc-900/80 p-2 text-[11px] text-zinc-300">
                            “{r.message}”
                          </p>
                        ) : null}
                        <p className="text-[10px] text-zinc-500">
                          {new Date(r.createdAt).toLocaleString()} ·{" "}
                          <a href={watchUrl} target="_blank" rel="noopener noreferrer" className="text-sky-400 hover:underline">
                            open episode ↗
                          </a>
                          {r.handledAt ? ` · handled ${new Date(r.handledAt).toLocaleString()}` : ""}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedSeriesSlug(r.seriesSlug);
                            setActiveTab("episodes");
                          }}
                          className="rounded-lg border border-sky-900/60 bg-sky-950/50 px-3 py-1.5 text-[11px] font-bold text-sky-300 hover:bg-sky-900"
                        >
                          🛠 Fix episode
                        </button>
                        {r.status !== "fixed" && (
                          <button
                            type="button"
                            disabled={reportBusyId === r._id}
                            onClick={() => handleReportStatus(r._id, "fixed")}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            ✓ Mark fixed
                          </button>
                        )}
                        {r.status !== "dismissed" && (
                          <button
                            type="button"
                            disabled={reportBusyId === r._id}
                            onClick={() => handleReportStatus(r._id, "dismissed")}
                            className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                          >
                            Dismiss
                          </button>
                        )}
                        {r.status !== "open" && (
                          <button
                            type="button"
                            disabled={reportBusyId === r._id}
                            onClick={() => handleReportStatus(r._id, "open")}
                            className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                          >
                            ↺ Re-open
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={reportBusyId === r._id}
                          onClick={() => handleDeleteReport(r._id)}
                          className="rounded-lg border border-red-900/60 bg-red-950/70 px-3 py-1.5 text-[11px] font-semibold text-red-300 hover:bg-red-900 disabled:opacity-50"
                        >
                          🗑
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </main>
  );
}
