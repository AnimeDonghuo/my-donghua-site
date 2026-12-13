/**
 * URL helpers for the video player.
 *
 * - Dailymotion links (`dailymotion.com/video/<id>`, `dai.ly/<id>`,
 *   `dailymotion.com/embed/video/<id>`, `geo.dailymotion.com/player...`)
 *   always normalize to a Studio-configured `geo.dailymotion.com/player/<pid>.html?video=<id>`
 *   URL (defaulting to Studio player `x8lr5` when no custom `<pid>` is present,
 *   because Dailymotion's traffic control policy returns `"forbidden"` on bare
 *   `player.html` without a player ID!).
 * - Rumble watch links (`https://rumble.com/v7j3378-wdqk-s7-ep-1-eng.html`) are
 *   detected cleanly so our resolver & player convert them to their real
 *   `https://rumble.com/embed/<embedId>/` player + direct MP4/HLS stream!
 * - If an admin pastes a full `<iframe ... src="...">` or Rumble `<script>` snippet,
 *   the embed URL is cleanly unwrapped.
 * - YouTube, Vimeo and every other host are passed through untouched.
 */

const VIDEO_FILE_RE = /\.(mp4|webm|ogv|ogg|mov|m4v)(\?|#|$)/i;
const DM_ID_RE = /^[A-Za-z0-9]{5,}$/;

// Official Dailymotion Studio Player ID required by Dailymotion's traffic control
// policy whenever a video doesn't specify its own channel player ID (bare `player.html`
// returns 403 "forbidden"!). Can also be overridden via NEXT_PUBLIC_DAILYMOTION_PLAYER_ID.
export const DEFAULT_DM_PLAYER_ID =
  (typeof process !== "undefined" &&
    process.env?.NEXT_PUBLIC_DAILYMOTION_PLAYER_ID?.trim()) ||
  "x8lr5";

/**
 * If the user pasted an `<iframe ... src="...">` or Rumble `<script>` HTML snippet
 * instead of a bare URL, extract and decode its `src` / embed URL.
 */
export function unwrapIframeSrc(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  if (s.startsWith("<")) {
    // Rumble JS embed snippet: Rumble("play", {"video":"v7abcde", ...})
    const rumbleScript = s.match(/Rumble\(\s*["']play["']\s*,\s*\{[^}]*["']?video["']?\s*:\s*["']([0-9a-z]+)["']/i);
    if (rumbleScript && rumbleScript[1]) {
      return `https://rumble.com/embed/${rumbleScript[1]}/`;
    }
    if (/<(?:iframe|script)\b/i.test(s)) {
      const m = s.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
      if (m && m[1]) {
        const decoded = m[1].trim().replace(/&amp;/gi, "&");
        return decoded.startsWith("//") ? `https:${decoded}` : decoded;
      }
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
/**
 * True when an address is a known player host but carries NO id — the shape the
 * admin sees as "it added a player, but the player has only half the URL":
 *   https://geo.dailymotion.com/player/x8lr5.html      (no ?video=)
 *   https://geo.dailymotion.com/player.html?video=
 *   https://ok.ru/videoembed/                          (no id)
 *   https://ok.ru/videoembed
 *   https://rumble.com/embed/                          (no id)
 * Such a row can never play, so it must be repaired or rejected before it is
 * stored — never saved as if it were a working player.
 */
export function isIncompletePlayerUrl(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!/^https?:\/\//i.test(url)) return false;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "");

  if (host === "dailymotion.com" || host.endsWith(".dailymotion.com")) {
    return !getDailymotionVideoId(url);
  }
  if (host === "dai.ly") return !getDailymotionVideoId(url);
  if (host === "ok.ru" || host.endsWith(".ok.ru")) {
    return /\/video(?:embed)?$/i.test(path) && !getOkRuVideoId(url);
  }
  if (host === "rumble.com" || host.endsWith(".rumble.com")) {
    return /\/embed$/i.test(path) && !getRumbleEmbedId(url);
  }
  return false;
}

/**
 * Wraps a list of scraped players so no incomplete address is ever saved: an
 * incomplete row is repaired from the page's own mirrors when one matches on the
 * stored label, otherwise it is dropped (an unplayable player is worse than none).
 * `pageMirrors` is the full `allMirrors` list of the page that produced the row.
 */
export function dropIncompletePlayers(players = [], pageMirrors = []) {
  const list = Array.isArray(players) ? players : [];
  const mirrors = Array.isArray(pageMirrors) ? pageMirrors : [];
  const out = [];
  const repaired = [];
  for (const player of list) {
    const url = String(player?.embedUrl || "").trim();
    if (!url) continue;
    if (!isIncompletePlayerUrl(url)) {
      out.push(player);
      continue;
    }
    // Try to find the real address from the same page, matching the label first.
    const label = String(player?.name || "").toLowerCase();
    const hostOf = (raw) => {
      try {
        return new URL(unwrapIframeSrc(String(raw || ""))).hostname.toLowerCase().replace(/^www\./, "");
      } catch {
        return "";
      }
    };
    const wantedHost = hostOf(url);
    // STRICT: only a mirror whose label matches may be used. Picking any mirror on
    // the same host would attach the WRONG episode's video to this row — a silent,
    // far worse bug than dropping the player.
    const match =
      label &&
      mirrors.find(
        (m) =>
          hostOf(m?.embedUrl) === wantedHost &&
          String(m?.name || "").toLowerCase() === label &&
          !isIncompletePlayerUrl(m?.embedUrl)
      );
    if (match && match.embedUrl && !isIncompletePlayerUrl(match.embedUrl)) {
      repaired.push({ ...player, embedUrl: String(match.embedUrl).trim() });
      out.push({ ...player, embedUrl: String(match.embedUrl).trim() });
    }
    // No match -> dropped. Never store an id-less player.
  }
  return { players: out, repaired };
}

/**
 * The last gate before a player row is stored anywhere.
 *
 * `cleanServers` in each admin route used to keep every row that had a URL, which
 * meant an address missing its id ("https://ok.ru/videoembed/", the "half URL" the
 * admin saw) was saved as if it were a working player. This drops those rows and
 * reports how many were dropped, so a caller can say so honestly.
 */
export function keepPlayableServers(list = []) {
  const players = Array.isArray(list) ? list : [];
  const kept = [];
  let dropped = 0;
  for (const player of players) {
    const url = String(player?.embedUrl || "").trim();
    if (!url) continue;
    if (isIncompletePlayerUrl(url)) {
      dropped += 1;
      continue;
    }
    kept.push(player);
  }
  return { players: kept, dropped };
}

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
 * True when the URL is any geo.dailymotion.com player URL —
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

/* ---------------- Rumble URL helpers ---------------- */

/**
 * True for any rumble.com URL (either watch page like
 * `https://rumble.com/v7j3378-wdqk-s7-ep-1-eng.html` or embed URL like
 * `https://rumble.com/embed/v7guep2/`).
 */
export function isRumbleUrl(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return false;
  try {
    const u = new URL(url, "https://placeholder.invalid");
    const host = (u.hostname || "").toLowerCase().replace(/^www\./, "");
    return host === "rumble.com" || host.endsWith(".rumble.com");
  } catch {
    return false;
  }
}

/**
 * Extracts the Rumble **embed** ID (e.g. `v7guep2`) ONLY when the URL is ALREADY
 * a `rumble.com/embed/<id>` URL.
 *
 * IMPORTANT: On a Rumble watch page (`rumble.com/v7j3378-wdqk-s7-ep-1-eng.html`),
 * `v7j3378` is the *page* slug ID, NOT the embed ID (`embed/v7j3378` does NOT work —
 * the real embed ID is offset in base36 and returned by Rumble's oEmbed API / page HTML!).
 */
export function getRumbleEmbedId(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return null;
  try {
    const u = new URL(url, "https://placeholder.invalid");
    const host = (u.hostname || "").toLowerCase().replace(/^www\./, "");
    if (host !== "rumble.com" && !host.endsWith(".rumble.com")) return null;
    const m = u.pathname.match(/^\/embed\/(?:[0-9a-z]+\.)?(v?[0-9a-z]+)\/?/i);
    return m && m[1] ? m[1] : null;
  } catch {
    return null;
  }
}

/**
 * True when the URL is a Rumble watch page (e.g. `https://rumble.com/v7j3378-wdqk-s7-ep-1-eng.html`)
 * that has NOT yet been converted to `https://rumble.com/embed/<embedId>/`.
 */
export function isRumbleWatchPageUrl(rawUrl) {
  return isRumbleUrl(rawUrl) && !getRumbleEmbedId(rawUrl);
}

/* ---------------- OK.ru (Odnoklassniki) URL helpers ---------------- */

/**
 * Extracts the numeric OK.ru video ID from ANY OK.ru link:
 *   - Watch URL: `https://ok.ru/video/7034710002228`
 *   - Mobile URL: `https://m.ok.ru/video/7034710002228` / `https://m.ok.ru/dk?st.cmd=movieLayer&st.mvId=7034710002228`
 *   - Embed URL: `https://ok.ru/videoembed/7034710002228`
 *   - Legacy domain: `https://odnoklassniki.ru/video/7034710002228`
 */
export function getOkRuVideoId(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return null;
  try {
    const u = new URL(url.startsWith("//") ? `https:${url}` : url, "https://placeholder.invalid");
    const host = (u.hostname || "").toLowerCase().replace(/^(www|m)\./, "");
    if (
      host !== "ok.ru" &&
      !host.endsWith(".ok.ru") &&
      host !== "odnoklassniki.ru" &&
      !host.endsWith(".odnoklassniki.ru")
    ) {
      return null;
    }
    const mvId = u.searchParams.get("st.mvId");
    if (mvId && /^\d{5,}$/.test(mvId)) return mvId;
    const m = u.pathname.match(/\/(?:videoembed|video|live)\/(\d{5,})/i);
    return m && m[1] ? m[1] : null;
  } catch {
    return null;
  }
}

export function isOkRuUrl(rawUrl) {
  return Boolean(getOkRuVideoId(rawUrl));
}

/* ---------------- Odysee (LBRY) URL helpers ---------------- */

/**
 * True for any Odysee watch or embed URL (`odysee.com/@channel/video`, `odysee.com/$/embed/...`,
 * `odysee.com/$/download/...`, `odysee.com/$/stream/...`, or URL-encoded `%24/embed/...`).
 */
export function isOdyseeUrl(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return false;
  try {
    const u = new URL(url.startsWith("//") ? `https:${url}` : url, "https://placeholder.invalid");
    const host = (u.hostname || "").toLowerCase().replace(/^www\./, "");
    return host === "odysee.com" || host.endsWith(".odysee.com");
  } catch {
    return false;
  }
}

/**
 * Normalizes ANY Odysee URL into a clean, non-404 `https://odysee.com/$/embed/<claimPath>` URL!
 * Fixes the common 404 causes on Odysee embeds:
 *   1. URL-encoded `%24/embed/` (`https://odysee.com/%24/embed/...` -> `/$/embed/...`)
 *   2. URL-encoded `%40channel` or `%3Ahash` inside the claim path
 *   3. Trailing slashes on `/$/embed/claim/` when the claim has no claimId suffix
 *   4. `/$/download/...` or `/$/stream/...` or `/$/play/...` paths pasted instead of watch/embed URLs
 *   5. Double `/$/embed/$/embed/...` prefixes
 */
export function normalizeOdyseeEmbedUrl(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url || !isOdyseeUrl(url)) return url;

  try {
    const parsed = new URL(url.startsWith("//") ? `https:${url}` : url);
    let path = parsed.pathname || "";

    // Decode `%24` (`$`), `%40` (`@`), `%3A` (`:`), `#` fragments encoded as `%23`
    try {
      path = decodeURIComponent(path);
    } catch {
      path = path.replace(/%24/gi, "$").replace(/%40/gi, "@").replace(/%3A/gi, ":");
    }

    // Strip leading slashes and any repeated `$/embed/`, `$/stream/`, `$/download/`, `$/play/` prefixes
    let cleanClaim = path.replace(/^\/+/, "");
    while (/^\$\/(?:embed|stream|download|play)\//i.test(cleanClaim)) {
      cleanClaim = cleanClaim.replace(/^\$\/(?:embed|stream|download|play)\/+/i, "");
    }

    // Strip trailing slashes (Odysee's React router 404s on `/$/embed/<name>/<claimId>//` or trailing slash without `r=`)
    cleanClaim = cleanClaim.replace(/\/+$/, "");

    // Convert LBRY `#claimId` separator (e.g. `@channel/video#abc123` or `video#abc123`) to Odysee `:` separator
    if (parsed.hash && /^#[0-9a-f]{4,40}$/i.test(parsed.hash) && !cleanClaim.includes(":")) {
      cleanClaim = `${cleanClaim}:${parsed.hash.slice(1)}`;
    }

    if (!cleanClaim) return url;

    return `https://odysee.com/$/embed/${cleanClaim}${parsed.search || ""}`;
  } catch {
    return url;
  }
}

/**
 * Extracts the LBRY URI (`lbry://@channel/claim` or `lbry://claim#id`) from any Odysee URL
 * so our server-side LBRY API resolver (`api.na-backend.odysee.com`) can look up the exact
 * `claim_id`, `streaming_url` (direct MP4/HLS!), and canonical embed URL even when AnimeXin's
 * old URL slug changed or lacked a claim ID!
 */
export function extractOdyseeLbryUri(rawUrl) {
  const embed = normalizeOdyseeEmbedUrl(rawUrl);
  if (!embed || !isOdyseeUrl(embed)) return null;

  try {
    const parsed = new URL(embed);
    let claimPart = decodeURIComponent(parsed.pathname || "")
      .replace(/^\/+/, "")
      .replace(/^\$\/embed\/+/i, "")
      .replace(/\/+$/, "");
    if (!claimPart) return null;

    // Odysee embed URLs take 4 main shapes:
    //   Shape A: `@Channel:chanId/video-name:claimId`  -> `lbry://@Channel#chanId/video-name#claimId`
    //   Shape B: `video-name:claimId`                  -> `lbry://video-name#claimId`
    //   Shape C: `video-name/claimId` (40-char hex ID) -> `lbry://video-name#claimId`
    //   Shape D: `@Channel/video-name/claimId` (3 segs)-> `lbry://@Channel/video-name#claimId`
    const segments = claimPart.split("/").filter(Boolean);
    if (
      segments.length === 2 &&
      !segments[0].startsWith("@") &&
      /^[0-9a-f]{6,40}$/i.test(segments[1]) &&
      !segments[0].includes(":")
    ) {
      return `lbry://${segments[0]}#${segments[1]}`;
    }
    if (
      segments.length === 3 &&
      segments[0].startsWith("@") &&
      /^[0-9a-f]{6,40}$/i.test(segments[2]) &&
      !segments[1].includes(":")
    ) {
      const chan = segments[0].replace(/:/g, "#");
      return `lbry://${chan}/${segments[1]}#${segments[2]}`;
    }

    const lbryPath = segments
      .map((seg) => seg.replace(/:/g, "#"))
      .join("/");

    return `lbry://${lbryPath}`;
  } catch {
    return null;
  }
}

/**
 * Synchronous normalization for immediate iframe playback.
 * - Dailymotion links -> `https://geo.dailymotion.com/player/<pid>.html?video=<id>`
 * - Rumble embed links -> canonical `https://rumble.com/embed/<embedId>/`.
 * - OK.ru watch links (`https://ok.ru/video/7034710002228`) -> `https://ok.ru/videoembed/7034710002228`
 *   (watch pages block iframe embedding, AND our player also resolves direct MP4/HLS streams
 *   through `/api/player/okru` so ISP blocks / `ERR_CONNECTION_RESET` on `ok.ru` never break playback!).
 * - Odysee watch links -> `https://odysee.com/$/embed/...`
 */
/** True for any MEGA share/embed host (mega.nz, mega.co.nz, mega.io and subdomains). */
export function isMegaUrl(rawUrl = "") {
  const raw = String(rawUrl || "").trim();
  if (!raw) return false;
  try {
    const url = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
    return /^(?:[\w-]+\.)*(?:mega\.nz|mega\.co\.nz|mega\.io)$/i.test(url.hostname);
  } catch {
    return /mega\.(?:nz|co\.nz|io)\//i.test(raw);
  }
}

/**
 * MEGA only plays inside an iframe from its `/embed/` URL. A normal share link
 * (`mega.nz/file/<id>#<key>`) or the old `mega.nz/#!<id>!<key>` form renders
 * MEGA's own "Content not found" page when embedded, so every shape is rewritten
 * to `/embed/<id>` while the decryption key (the `#…` fragment) is preserved —
 * without that key MEGA cannot decrypt the file and again says "Content not found".
 */
export function normalizeMegaEmbedUrl(rawUrl = "") {
  const raw = String(rawUrl || "").trim();
  if (!raw) return raw;
  let url;
  try {
    url = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
  } catch {
    return raw;
  }
  if (!/^(?:[\w-]+\.)*(?:mega\.nz|mega\.co\.nz|mega\.io)$/i.test(url.hostname)) return raw;

  const host = "https://mega.nz";
  // Old share format: /#!<id>!<key>
  if (url.hash.startsWith("#!") && (url.pathname === "/" || url.pathname === "")) {
    const [id, ...rest] = url.hash.slice(2).split("!");
    if (id) return `${host}/embed/${id}${rest.length ? `#${rest.join("!")}` : ""}`;
  }

  const parts = url.pathname.split("/").filter(Boolean);
  const kind = (parts[0] || "").toLowerCase();

  // Already an embed URL (folder embeds keep their extra path segment).
  if (kind === "embed") return `${host}${url.pathname}${url.hash}`;

  // file/<id>#key and folder/<id>#key both embed through /embed/<id>#key
  if ((kind === "file" || kind === "folder") && parts[1]) {
    return `${host}/embed/${parts[1]}${url.hash}`;
  }

  return raw;
}

/** MEGA embed URLs need the `#<key>` fragment — without it MEGA says "Content not found". */
export function megaEmbedHasKey(rawUrl = "") {
  const raw = String(rawUrl || "").trim();
  if (!isMegaUrl(raw)) return false;
  const hash = raw.includes("#") ? raw.slice(raw.indexOf("#")) : "";
  return hash.replace(/^#!?/, "").length > 6;
}

/**
 * Converts any supported watch/share URL into the URL that is safe inside an iframe.
 */
export function toEmbedUrl(rawUrl) {
  const url = unwrapIframeSrc(rawUrl);
  if (!url) return url;

  const dmId = getDailymotionVideoId(url);
  if (dmId) {
    // The player id in the address is irrelevant now: the player always opens the
    // official Studio player, and a stored custom `/player/<pid>` configuration
    // stopped working on its own. One canonical address is used for every
    // Dailymotion video, new or old, so nothing depends on a stale channel id.
    return `https://geo.dailymotion.com/player/${DEFAULT_DM_PLAYER_ID}.html?video=${dmId}`;
  }

  const rumbleEmbedId = getRumbleEmbedId(url);
  if (rumbleEmbedId) {
    return `https://rumble.com/embed/${rumbleEmbedId}/`;
  }

  const okId = getOkRuVideoId(url);
  if (okId) {
    return `https://ok.ru/videoembed/${okId}`;
  }

  // Normalize ALL Odysee URLs (including `%24/embed/...`, `%40channel`, `/$/download/...`, trailing slashes, etc.)
  if (isOdyseeUrl(url)) {
    return normalizeOdyseeEmbedUrl(url);
  }

  // MEGA: file/folder share links must become `/embed/…` (and keep their key)
  if (isMegaUrl(url)) {
    return normalizeMegaEmbedUrl(url);
  }

  return url;
}

/**
 * JW Player media id from any of its URL shapes:
 *   https://content.jwplatform.com/players/<mediaId>-<playerId>.html
 *   https://cdn.jwplayer.com/players/<mediaId>-<playerId>.html
 *   https://cdn.jwplayer.com/v2/media/<mediaId>
 *   .../jwplayer/<mediaId>
 * Returns "" when the URL is not a JW Player embed.
 */
export function getJwMediaId(rawUrl = "") {
  const url = String(unwrapIframeSrc(rawUrl) || "").trim();
  if (!url) return "";
  if (!/jwplayer|jwplatform/i.test(url)) return "";
  const patterns = [
    /jwplatform\.com\/players\/([A-Za-z0-9]{6,})(?:-([A-Za-z0-9]{6,}))?\.html/i,
    /jwplayer\.com\/players\/([A-Za-z0-9]{6,})(?:-([A-Za-z0-9]{6,}))?\.html/i,
    /jwplayer\.com\/v2\/media\/([A-Za-z0-9]{6,})/i,
    /[?&](?:media|video|id)=([A-Za-z0-9]{6,})/i,
    /\/([A-Za-z0-9]{8})\b/i,
  ];
  for (const re of patterns) {
    const match = url.match(re);
    if (match && match[1]) return match[1];
  }
  return "";
}

export function isJwPlayerUrl(rawUrl = "") {
  return Boolean(getJwMediaId(rawUrl));
}
