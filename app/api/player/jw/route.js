import { NextResponse } from "next/server";
import { getJwMediaId } from "@/lib/embed-url";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

/**
 * Resolves a JW Player embed (or the page that hosts one) to its real stream.
 *
 * Older episodes are often hosted on JW Player, whose iframe shows pop-up ads,
 * redirects and "verify you are human" interstitials. The public JW config
 * (`cdn.jwplayer.com/v2/media/<id>`) exposes the direct HLS/MP4 file, which we
 * play in our own player — no third-party page, no ads, no redirects.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cache-Control": "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600",
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

const MEDIA_ID_RE = /^[A-Za-z0-9]{6,32}$/;

function rateLimit(request) {
  const ip = getClientIp(request);
  const rate = checkRateLimit(`jw:${ip}`, 120, 60 * 1000);
  if (rate.allowed) return null;
  return NextResponse.json(
    { ok: false, error: "Too many stream requests. Slow down." },
    { status: 429, headers: { ...CORS_HEADERS, "Retry-After": String(rate.resetInSeconds) } }
  );
}

/** Refuse anything that is not a public http(s) host (no SSRF). */
function isSafePublicUrl(value) {
  try {
    const u = new URL(value);
    if (!/^https?:$/.test(u.protocol)) return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local")) return false;
    if (/^(?:10|127|169\.254|192\.168)\./.test(host)) return false;
    if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(host)) return false;
    if (host === "0.0.0.0" || host === "[::1]") return false;
    return true;
  } catch {
    return false;
  }
}

/** Reads the public JW config of one media id and picks the best playable source. */
async function fetchJwConfig(mediaId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`https://cdn.jwplayer.com/v2/media/${mediaId}`, {
      signal: controller.signal,
      headers: { "User-Agent": UA, Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = await res.json();
    const playlist = Array.isArray(data?.playlist) ? data.playlist : [];
    const entry = playlist[0] || {};
    const sources = Array.isArray(entry.sources) ? entry.sources : [];

    const hls = sources.find((s) => /mpegurl/i.test(String(s?.type || s?.mimeType || "")));
    const mp4List = sources
      .filter((s) => /video\/mp4|\.mp4(\?|$)/i.test(`${s?.type || ""} ${s?.file || ""}`))
      .sort((a, b) => Number(b?.height || b?.bitrate || 0) - Number(a?.height || a?.bitrate || 0));
    const mp4 = mp4List[0];
    const streamUrl = hls?.file || mp4?.file || entry?.playbackUrl || "";
    if (!streamUrl) return null;

    return {
      mediaId,
      streamType: hls?.file ? "hls" : "mp4",
      streamUrl,
      hlsUrl: hls?.file || "",
      mp4Url: mp4?.file || "",
      poster: entry?.image || data?.poster || "",
      title: entry?.title || data?.title || "",
      duration: Number(entry?.duration || data?.duration || 0) || 0,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Some old episodes store the *page* that hosts a JW player instead of the
 * player URL. Fetch it once and pull the real media id / HLS manifest out.
 */
async function resolveFromPage(pageUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(pageUrl, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml",
        Referer: "https://www.google.com/",
      },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const html = await res.text();

    const jwMatch =
      html.match(/jwplatform\.com\/players\/([A-Za-z0-9]{6,})/i) ||
      html.match(/"mediaId"\s*:\s*"([A-Za-z0-9]{6,})"/i) ||
      html.match(/mediaid\s*[:=]\s*["']([A-Za-z0-9]{6,})["']/i);
    if (jwMatch) return { mediaId: jwMatch[1] };

    const manifest =
      html.match(/https?:\/\/[^"'\s]+?\.m3u8[^"'\s]*/i) ||
      html.match(/https?:\/\/[^"'\s]+?\.mp4[^"'\s]*/i);
    if (manifest) {
      const url = manifest[0].replace(/\\\//g, "/");
      return {
        streamType: /\.m3u8/i.test(url) ? "hls" : "mp4",
        streamUrl: url,
        poster: "",
        title: "",
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(request) {
  const limited = rateLimit(request);
  if (limited) return limited;

  const { searchParams } = new URL(request.url);
  const rawUrl = searchParams.get("url") || "";
  const rawMedia = searchParams.get("media") || "";
  const mediaId = MEDIA_ID_RE.test(rawMedia) ? rawMedia : getJwMediaId(rawUrl);

  if (mediaId) {
    const config = await fetchJwConfig(mediaId);
    if (!config) {
      return NextResponse.json(
        { ok: false, found: false, error: "No playable source in that JW media." },
        { status: 404, headers: CORS_HEADERS }
      );
    }
    return NextResponse.json({ ok: true, ...config }, { headers: CORS_HEADERS });
  }

  // Page mode: the stored link is the page that contains the player.
  if (rawUrl && isSafePublicUrl(rawUrl)) {
    const fromPage = await resolveFromPage(rawUrl);
    if (fromPage?.streamUrl) {
      return NextResponse.json({ ok: true, ...fromPage }, { headers: CORS_HEADERS });
    }
    if (fromPage?.mediaId) {
      const config = await fetchJwConfig(fromPage.mediaId);
      if (config) {
        return NextResponse.json({ ok: true, ...config, page: rawUrl }, { headers: CORS_HEADERS });
      }
    }
  }

  return NextResponse.json(
    { ok: false, error: "Not a JW Player media id." },
    { status: 400, headers: CORS_HEADERS }
  );
}
