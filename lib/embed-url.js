/**
 * URL helpers for the video player.
 *
 * Only Dailymotion links are rewritten here:
 * - A Dailymotion watch page (`dailymotion.com/video/<id>`), short link
 *   (`dai.ly/<id>`), or legacy `dailymotion.com/embed/video/<id>` refuses
 *   to play reliably inside third-party iframes ("refused to connect" /
 *   "forbidden").
 * - Dailymotion's working geo-player URLs are:
 *     https://geo.dailymotion.com/player/<player_id>.html?video=<id>
 *     https://geo.dailymotion.com/player.html?video=<id>
 * - If an admin pastes a full `<iframe ... src="...">` embed snippet from any
 *   provider, the `src` URL is cleanly unwrapped.
 *
 * YouTube, Vimeo and every other host are passed through untouched.
 */

const VIDEO_FILE_RE = /\.(mp4|webm|ogv|ogg|mov|m4v)(\?|#|$)/i;
const DM_ID_RE = /^[A-Za-z0-9]{5,}$/;

/**
 * If the user pasted an `<iframe ... src="...">` HTML snippet instead of a bare
 * URL, extract and decode its `src` attribute. Otherwise return trimmed string.
 */
export function unwrapIframeSrc(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  if (s.startsWith("<") && /<iframe\b/i.test(s)) {
    const m = s.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    if (m && m[1]) {
      const decoded = m[1].trim().replace(/&amp;/gi, "&");
      return decoded.startsWith("//") ? `https:${decoded}` : decoded;
    }
  }
  if (s.startsWith("//")) return `https:${s}`;
  return s;
}

/**
 * True when the URL points straight at a playable video file (.mp4, .webm, ...).
 * Those should be played with a native <video> tag instead of an iframe.
 */
export function isDirectVideoFile(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return false;
  try {
    const u = new URL(url, "https://placeholder.invalid");
    return VIDEO_FILE_RE.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Extracts a Dailymotion video id (case-preserved!) from any Dailymotion link:
 * - watch page: https://www.dailymotion.com/video/<id> (with or without _slug)
 * - legacy embed: https://www.dailymotion.com/embed/video/<id>
 * - short link: https://dai.ly/<id>
 * - geo player: https://geo.dailymotion.com/player.html?video=<id>
 * - geo player w/ player id: https://geo.dailymotion.com/player/<pid>.html?video=<id>
 * Supports both public (`x8...`) and private/unlisted (`k6hbp...`) IDs.
 * Returns null for any other host.
 */
export function getDailymotionVideoId(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return null;

  let u;
  try {
    u = new URL(url, "https://placeholder.invalid");
  } catch {
    return null;
  }

  const host = (u.hostname || "").toLowerCase().replace(/^www\./, "");

  if (host === "dai.ly") {
    const m = u.pathname.match(/^\/([A-Za-z0-9]{5,})/);
    return m && DM_ID_RE.test(m[1]) ? m[1] : null;
  }

  if (host !== "dailymotion.com" && !host.endsWith(".dailymotion.com")) return null;

  const byQuery = u.searchParams.get("video");
  if (byQuery) {
    const cleanQueryId = byQuery.split("_")[0];
    if (DM_ID_RE.test(cleanQueryId)) return cleanQueryId;
  }

  const match = u.pathname.match(/\/(?:embed\/)?video\/([A-Za-z0-9]{5,})/);
  if (match && DM_ID_RE.test(match[1])) return match[1];

  return null;
}

/**
 * True when the URL is already a working geo.dailymotion.com player URL —
 * either `/player/<player_id>.html?video=<id>` OR `/player.html?video=<id>`.
 */
export function isDailymotionGeoPlayerUrl(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return false;
  try {
    const u = new URL(url);
    if ((u.hostname || "").toLowerCase() !== "geo.dailymotion.com") return false;
    if (!/^\/player(?:\/[A-Za-z0-9_-]+)?\.html$/i.test(u.pathname)) return false;
    const vid = (u.searchParams.get("video") || "").split("_")[0];
    return DM_ID_RE.test(vid);
  } catch {
    return false;
  }
}

/**
 * True specifically when the URL already carries an explicit Dailymotion
 * player configuration id (`/player/<player_id>.html?video=<id>`).
 */
export function hasDailymotionPlayerId(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return false;
  try {
    const u = new URL(url);
    if ((u.hostname || "").toLowerCase() !== "geo.dailymotion.com") return false;
    if (!/^\/player\/[A-Za-z0-9_-]+\.html$/i.test(u.pathname)) return false;
    const vid = (u.searchParams.get("video") || "").split("_")[0];
    return DM_ID_RE.test(vid);
  } catch {
    return false;
  }
}

/**
 * Synchronous normalization for immediate iframe playback.
 * - Dailymotion links -> `https://geo.dailymotion.com/player/...` (preserving
 *   any existing `<player_id>`, and using `player.html?video=<id>` otherwise —
 *   NEVER the broken `www.dailymotion.com/embed/video/<id>` endpoint).
 * - Every other host -> returned untouched (with `<iframe src>` unwrapped if
 *   an HTML embed snippet was pasted).
 */
export function toEmbedUrl(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return url;

  const id = getDailymotionVideoId(url);
  if (id) {
    if (isDailymotionGeoPlayerUrl(url)) return url;
    return `https://geo.dailymotion.com/player.html?video=${id}`;
  }

  return url;
}
