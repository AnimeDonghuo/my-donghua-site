/**
 * URL helpers for the video player.
 *
 * Only Dailymotion links are ever rewritten here: a Dailymotion *watch* page
 * refuses to load inside an iframe ("refused to connect" / "forbidden"), so it
 * is pointed at the official embed endpoint. The watch page is also responsible
 * for upgrading Dailymotion links to the full geo-player form (with the media
 * hash, exactly like Dailymotion's own "Embed" dialog) via
 * `lib/player-resolver.js`.
 *
 * YouTube, Vimeo and every other host are passed through completely untouched —
 * whatever the user pasted is what gets iframed.
 */

const VIDEO_FILE_RE = /\.(mp4|webm|ogv|ogg|mov|m4v)(\?|#|$)/i;

/**
 * True when the URL points straight at a playable video file (.mp4, .webm, ...).
 * Those should be played with a native <video> tag instead of an iframe.
 */
export function isDirectVideoFile(url) {
  if (!url) return false;
  try {
    const u = new URL(String(url), "https://placeholder.invalid");
    return VIDEO_FILE_RE.test(u.pathname);
  } catch {
    return false;
  }
}

const DM_ID_RE = /^[A-Za-z0-9]{5,}$/;

/**
 * Extracts a Dailymotion video id from any Dailymotion link:
 * watch page, embed page, geo player URL, or a ?video= query param.
 * Supports both the legacy (x8...) and the newer id formats.
 * Returns null for any other host.
 */
export function getDailymotionVideoId(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) return null;

  let u;
  try {
    u = new URL(url, "https://placeholder.invalid");
  } catch {
    return null;
  }

  const host = (u.hostname || "").toLowerCase().replace(/^www\./, "");
  if (host !== "dailymotion.com" && !host.endsWith(".dailymotion.com")) return null;

  const byQuery = u.searchParams.get("video");
  if (byQuery && DM_ID_RE.test(byQuery)) return byQuery;

  const match = u.pathname.match(/\/(?:embed\/)?video\/([A-Za-z0-9]{5,})/);
  if (match && DM_ID_RE.test(match[1])) return match[1];

  return null;
}

/**
 * True when the URL is already the final embeddable geo-player form
 * (https://geo.dailymotion.com/player/<hash>.html?video=<id>).
 */
export function isDailymotionGeoPlayerUrl(url) {
  return /geo\.dailymotion\.com\/player\/[^/?]+\.html\?video=[A-Za-z0-9]{5,}/i.test(
    String(url || "")
  );
}

/**
 * Client-side best-effort normalization. Only Dailymotion watch links are
 * touched (they are never embeddable as-is); everything else is returned
 * exactly as given.
 */
export function toEmbedUrl(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) return url;

  const id = getDailymotionVideoId(url);
  if (id) {
    if (isDailymotionGeoPlayerUrl(url)) return url; // already the working form
    // Official generic embed endpoint as a safe fallback when the geo
    // player URL could not be resolved.
    return `https://www.dailymotion.com/embed/video/${id}`;
  }

  return url;
}
