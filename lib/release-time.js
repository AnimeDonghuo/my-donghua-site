/**
 * Smart real-time release timestamp utilities.
 *
 * How it works:
 * 1. If the admin leaves "Release Date / Time" blank (auto mode) OR enters a relative
 *    phrase like "Today", "Just now", "4 min ago", "2 hours ago", "Yesterday",
 *    or an ISO/date string ("2026-11-29", "2026-11-29T18:00"), we resolve it into a
 *    real `Date` (`addedAt` / `releasedAtDate`) at save time!
 * 2. Even for ALL ALREADY-UPLOADED episodes in MongoDB where `releasedAt` was saved
 *    as static `"Today"` or `"Just now"`, `resolveReleaseDate(ep)` automatically uses
 *    `ep.addedAt` (the exact moment you uploaded it) so `"Today"` never stays stuck
 *    forever — it naturally ages:
 *      Just now -> 4m ago -> 2h ago -> Yesterday -> 3d ago -> 2w ago -> Nov 29
 * 3. If the admin picks a specific date/time (via the date-time picker or typing a
 *    date like `2026-12-05` or `2 hours ago`), `addedAt` updates to that exact
 *    moment so live aging AND Latest Releases sorting follow your edit!
 * 4. If the admin types a custom non-time label (e.g. "Special Premiere" or "Sunday"),
 *    we display that custom label while still keeping `addedAt` valid.
 */

const AUTO_PLACEHOLDER_RE =
  /^(?:today|just\s*now|now|recent|available|auto|new)$/i;

const RELATIVE_INPUT_RE =
  /^(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|month|months|y|yr|yrs|year|years)(?:\s+ago)?$/i;

/**
 * Parses an admin-supplied `releasedAt` input when saving an episode:
 * - Empty / "Today" / "Just now" -> `{ releaseDate: fallbackDate || now, customLabel: "" }`
 * - Relative string ("4 min ago", "2 hours ago", "Yesterday", "3 days ago") ->
 *   computes exact `Date` relative to `now` and clears static text (`customLabel: ""`)
 *   so it keeps ticking forward in real time instead of freezing!
 * - Valid date / datetime ("2026-11-29", "2026-11-29T14:30", "Nov 25, 2026") ->
 *   parses exact `Date` and clears static text so it ages naturally (or shows future date).
 * - Custom freeform text ("Special", "Uncut") -> preserves `customLabel`.
 */
export function parseAdminReleaseInput(rawInput, fallbackDate = null) {
  const now = new Date();
  const base =
    fallbackDate && Number.isFinite(new Date(fallbackDate).getTime())
      ? new Date(fallbackDate)
      : now;
  const trimmed = String(rawInput ?? "").trim();

  if (!trimmed || AUTO_PLACEHOLDER_RE.test(trimmed)) {
    return { releaseDate: base, customLabel: "" };
  }

  if (/^yesterday$/i.test(trimmed)) {
    return {
      releaseDate: new Date(now.getTime() - 24 * 60 * 60 * 1000),
      customLabel: "",
    };
  }

  // Handle "Today, 4 min ago" or "Today - 2 hours ago" style combinations
  const cleanedRelative = trimmed.replace(/^today\s*[,·\-–]\s*/i, "").trim();
  const relMatch = cleanedRelative.match(RELATIVE_INPUT_RE);
  if (relMatch) {
    const amount = Number(relMatch[1]) || 0;
    const unit = relMatch[2].toLowerCase();
    let ms = 0;
    if (unit.startsWith("s")) ms = amount * 1000;
    else if (unit === "m" || unit.startsWith("min")) ms = amount * 60 * 1000;
    else if (unit.startsWith("h")) ms = amount * 3600 * 1000;
    else if (unit.startsWith("d")) ms = amount * 86400 * 1000;
    else if (unit.startsWith("w")) ms = amount * 7 * 86400 * 1000;
    else if (unit.startsWith("mo")) ms = amount * 30 * 86400 * 1000;
    else if (unit.startsWith("y")) ms = amount * 365 * 86400 * 1000;

    return {
      releaseDate: new Date(now.getTime() - ms),
      customLabel: "",
    };
  }

  // Date-only "YYYY-MM-DD": interpret at current time-of-day if today, or noon UTC
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split("-").map(Number);
    const candidate = new Date(y, m - 1, d, now.getHours(), now.getMinutes());
    if (Number.isFinite(candidate.getTime())) {
      return { releaseDate: candidate, customLabel: "" };
    }
  }

  // Full datetime / human date ("2026-11-29T17:30", "Nov 28, 2026", etc.)
  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    return { releaseDate: new Date(parsedMs), customLabel: "" };
  }

  // Non-date custom note typed intentionally by admin
  return { releaseDate: base, customLabel: trimmed };
}

/**
 * Resolves the effective timestamp (ms) and optional custom label for an episode
 * (including ALL legacy episodes already stored in MongoDB!).
 */
export function resolveEpisodeReleaseInfo(ep, seriesFallbackDate = null) {
  const rawLabel = String(ep?.releasedAt ?? "").trim();
  const addedMs = ep?.addedAt ? new Date(ep.addedAt).getTime() : NaN;
  const seriesMs = seriesFallbackDate ? new Date(seriesFallbackDate).getTime() : NaN;
  const baseMs = Number.isFinite(addedMs)
    ? addedMs
    : Number.isFinite(seriesMs)
    ? seriesMs
    : NaN;

  // Empty or legacy "Today" / "Just now" / "Recent" / "Available" -> use real timestamp!
  if (!rawLabel || AUTO_PLACEHOLDER_RE.test(rawLabel)) {
    return {
      timestampMs: Number.isFinite(baseMs) ? baseMs : null,
      customLabel: "",
    };
  }

  // Legacy relative strings like "1 week ago", "2 days ago", "4 min ago":
  // Anchor them to `baseMs` (when the episode was saved) so they CONTINUE aging
  // naturally instead of staying frozen forever!
  const cleanedRel = rawLabel.replace(/^today\s*[,·\-–]\s*/i, "").trim();
  if (/^yesterday$/i.test(cleanedRel)) {
    const anchor = Number.isFinite(baseMs) ? baseMs : Date.now();
    return { timestampMs: anchor - 86400 * 1000, customLabel: "" };
  }
  const relMatch = cleanedRel.match(RELATIVE_INPUT_RE);
  if (relMatch) {
    const amount = Number(relMatch[1]) || 0;
    const unit = relMatch[2].toLowerCase();
    let offsetMs = 0;
    if (unit.startsWith("s")) offsetMs = amount * 1000;
    else if (unit === "m" || unit.startsWith("min")) offsetMs = amount * 60 * 1000;
    else if (unit.startsWith("h")) offsetMs = amount * 3600 * 1000;
    else if (unit.startsWith("d")) offsetMs = amount * 86400 * 1000;
    else if (unit.startsWith("w")) offsetMs = amount * 7 * 86400 * 1000;
    else if (unit.startsWith("mo")) offsetMs = amount * 30 * 86400 * 1000;
    else if (unit.startsWith("y")) offsetMs = amount * 365 * 86400 * 1000;

    // If `addedAt` exists, the admin typed e.g. "2 days ago" when saving at `addedMs`
    const anchor = Number.isFinite(baseMs) ? baseMs : Date.now();
    return { timestampMs: anchor - offsetMs, customLabel: "" };
  }

  const parsedMs = Date.parse(rawLabel);
  if (Number.isFinite(parsedMs)) {
    return { timestampMs: parsedMs, customLabel: "" };
  }

  return {
    timestampMs: Number.isFinite(baseMs) ? baseMs : null,
    customLabel: rawLabel,
  };
}

/**
 * Formats a timestamp (ms) into a natural, live-feeling Donghua release string:
 * - Future (> 2 min ahead): "In 3h" / "Tomorrow" / "Dec 5"
 * - < 60 sec:  "Just now"
 * - 1..59 min: "4m ago" / "42m ago"
 * - 1..23 hr:  "1h ago" / "6h ago"
 * - 24..47 hr: "Yesterday"
 * - 2..6 days: "3d ago"
 * - 7..29 days: "1w ago" / "3w ago"
 * - >= 30 days: "Nov 29" (or "Nov 29, 2025" if different year)
 */
export function formatLiveReleaseTime(timestampMs, nowMs = Date.now()) {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "Recent";

  const diffMs = nowMs - timestampMs;

  // Scheduled / future release date
  if (diffMs < -120_000) {
    const aheadMin = Math.ceil(Math.abs(diffMs) / 60_000);
    if (aheadMin < 60) return `In ${aheadMin}m`;
    const aheadHr = Math.round(aheadMin / 60);
    if (aheadHr < 24) return `In ${aheadHr}h`;
    const aheadDays = Math.round(aheadHr / 24);
    if (aheadDays === 1) return "Tomorrow";
    if (aheadDays <= 7) return `In ${aheadDays}d`;
    const d = new Date(timestampMs);
    return d.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      ...(d.getFullYear() !== new Date(nowMs).getFullYear() ? { year: "numeric" } : {}),
    });
  }

  const sec = Math.max(0, Math.floor(diffMs / 1000));
  if (sec < 60) return "Just now";

  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;

  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;

  const days = Math.floor(hr / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;

  const weeks = Math.floor(days / 7);
  if (days < 30) return `${weeks}w ago`;

  const d = new Date(timestampMs);
  const nowYear = new Date(nowMs).getFullYear();
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== nowYear ? { year: "numeric" } : {}),
  });
}

/**
 * Formats a Date into `YYYY-MM-DDTHH:mm` in the browser's local timezone
 * for `<input type="datetime-local" />`.
 */
export function toDatetimeLocalValue(dateInput) {
  if (!dateInput) return "";
  const d = new Date(dateInput);
  if (!Number.isFinite(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}
