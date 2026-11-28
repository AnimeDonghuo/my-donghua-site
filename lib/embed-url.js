/**
 * Converts common video watch/share links into proper iframe-embeddable URLs.
 *
 * The admin panel accepts whatever link the user has (a Dailymotion share link,
 * a YouTube watch link, a Vimeo page, a raw embed URL, or a direct video file).
 * Hosts like Dailymotion refuse to be embedded when a plain watch-page URL is
 * used ("refused to connect" / "forbidden"), so we normalize those links to
 * their official embed endpoints once, at render time.
 *
 * Anything we don't recognize (mixdrop, dstream, streamtape, raw embeds, ...)
 * is passed through completely untouched.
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

/**
 * Returns an embeddable URL for the given raw video link.
 */
export function toEmbedUrl(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) return url;

  let u;
  try {
    u = new URL(url, "https://placeholder.invalid");
  } catch {
    return url;
  }

  const host = (u.hostname || "").toLowerCase().replace(/^www\./, "");

  // --- Dailymotion: watch page -> official geo player (embeddable, geo-aware)
  if (host === "dailymotion.com" || host.endsWith(".dailymotion.com")) {
    // Already an embed (e.g. geo.dailymotion.com/player.html?video=x...) -> keep
    const match = u.pathname.match(/\/(?:embed\/)?video\/(x[a-z0-9]+)/i);
    if (match) {
      return `https://geo.dailymotion.com/player.html?video=${match[1].toLowerCase()}`;
    }
    return url;
  }

  // --- YouTube: watch / shorts / live / music / playlist -> embed
  if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
    let id = "";
    if (u.pathname === "/watch") {
      id = u.searchParams.get("v") || "";
    } else if (u.pathname.startsWith("/embed/")) {
      id = u.pathname.split("/")[2] || "";
    } else if (u.pathname.startsWith("/shorts/")) {
      id = u.pathname.split("/")[2] || "";
    } else if (u.pathname.startsWith("/live/")) {
      id = u.pathname.split("/")[2] || "";
    }
    id = String(id).split("&")[0].split("#")[0].trim();
    if (id) return `https://www.youtube-nocookie.com/embed/${id}`;

    const list = u.searchParams.get("list");
    if (list) return `https://www.youtube-nocookie.com/embed?list=${encodeURIComponent(list)}`;
    return url;
  }

  if (host === "youtu.be") {
    const id = u.pathname.replace(/^\//, "").split(/[?#]/)[0];
    if (id) return `https://www.youtube-nocookie.com/embed/${id}`;
    return url;
  }

  // --- Vimeo: vimeo.com/123456789 -> player.vimeo.com/video/123456789
  if (host === "vimeo.com") {
    const match = u.pathname.match(/^\/(\d+)/);
    if (match) return `https://player.vimeo.com/video/${match[1]}`;
    return url;
  }

  // Any other host (mixdrop, dstream, streamtape, raw embed, ...): use as-is.
  return url;
}
