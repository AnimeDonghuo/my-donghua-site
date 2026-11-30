import {
  isOdyseeUrl,
  normalizeOdyseeEmbedUrl,
  extractOdyseeLbryUri,
} from "./embed-url.js";

/**
 * Odysee / LBRY Direct Stream & Canonical Claim Resolver
 *
 * Why Odysee embeds show "404 Page Not Found" inside iframes:
 *  1. Scraped URLs from AnimeXin frequently have URL-encoded `%24` (`https://odysee.com/%24/embed/...`),
 *     `%40channel`, trailing slashes, or `/$/download/...` / `/$/stream/...` paths that Odysee's
 *     SPA router rejects with its 404 screen!
 *  2. Uploaders rename or move claims across channels (`@OldChannel/ep-12:abc` -> `@NewChannel/ep-12:abc`),
 *     breaking the old `@Channel/slug` embed path even when the 40-char `claim_id` still exists, OR
 *     conversely re-upload under the same `@Channel/slug` with a new `claim_id`!
 *  3. Third-party cookie / cross-site iframe restrictions on `odysee.com/$/embed/...` cause Odysee's
 *     frontend bundle to fail claim resolution inside iframes on mobile/Brave/Safari.
 *
 * How this resolver fixes ALL 3 permanently:
 *  - Queries Odysee's public JSON-RPC backend (`https://api.na-backend.odysee.com/api/v1/proxy`)
 *    with multiple fallback LBRY URI candidates (full URI, bare `name#claimId`, bare `@channel/name`,
 *    and `claim_search` by `claim_id`!) so moved/renamed claims still resolve!
 *  - Calls `get` on the resolved LBRY URI to obtain Odysee's direct `streaming_url` (`.mp4` / `.m3u8`
 *    on `player.odycdn.com`) AND builds the canonical `https://odysee.com/$/embed/<name>/<claim_id>` URL!
 */

const ODYSEE_RPC_ENDPOINTS = [
  "https://api.na-backend.odysee.com/api/v1/proxy",
  "https://api.lbry.tv/api/v1/proxy",
];

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 min cache
const odyseeCache = new Map();

async function callOdyseeRpc(method, params, timeoutMs = 5500) {
  for (const endpoint of ODYSEE_RPC_ENDPOINTS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${endpoint}?m=${encodeURIComponent(method)}`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json-rpc",
          Accept: "application/json",
          "User-Agent": UA,
          Origin: "https://odysee.com",
          Referer: "https://odysee.com/",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method,
          params,
        }),
      });
      if (!res.ok) continue;
      const json = await res.json();
      if (json?.result && !json?.error) {
        return json.result;
      }
    } catch {
      // try fallback endpoint
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/**
 * Generates candidate LBRY URIs + optional hex claimId from an Odysee URL so even if
 * the channel handle changed or the short claim hash changed, we still find the video!
 */
function buildCandidateLbryQueries(rawUrl) {
  const primaryUri = extractOdyseeLbryUri(rawUrl);
  const candidates = [];
  let extractedClaimId = "";

  if (primaryUri) {
    candidates.push(primaryUri);

    const withoutProto = primaryUri.replace(/^lbry:\/\//i, "");
    const parts = withoutProto.split("/").filter(Boolean);

    // Extract any `#claimId` from the last segment (video claim)
    const lastSeg = parts[parts.length - 1] || "";
    const hashMatch = lastSeg.match(/#([0-9a-f]{4,40})$/i);
    if (hashMatch) {
      extractedClaimId = hashMatch[1];
    }

    // Fallback 1: If `@channel#id/video#claimId`, also try bare `lbry://video#claimId` (survives channel rename!)
    if (parts.length >= 2 && lastSeg.includes("#")) {
      candidates.push(`lbry://${lastSeg}`);
    }

    // Fallback 2: If `@channel/video#oldClaimId`, also try `@channel/video` without the hash (survives re-upload!)
    if (parts.length >= 2 && lastSeg.includes("#")) {
      const channelSeg = parts[0];
      const videoNameOnly = lastSeg.split("#")[0];
      if (channelSeg && videoNameOnly) {
        candidates.push(`lbry://${channelSeg}/${videoNameOnly}`);
      }
    }
  }

  // Also check if URL path itself ends with a 40-char hex claim_id
  const hex40 = String(rawUrl || "").match(/\b([0-9a-f]{40})\b/i);
  if (hex40 && !extractedClaimId) {
    extractedClaimId = hex40[1];
  }

  return {
    uris: Array.from(new Set(candidates)),
    claimIdPrefix: extractedClaimId,
    claimNameSlug: (() => {
      if (!primaryUri) return "";
      const withoutProto = primaryUri.replace(/^lbry:\/\//i, "");
      const parts = withoutProto.split("/").filter(Boolean);
      const lastSeg = parts[parts.length - 1] || "";
      return lastSeg.split("#")[0] || "";
    })(),
  };
}

export async function extractOdyseeVideo(rawUrl, { forceRefresh = false } = {}) {
  if (!rawUrl || !isOdyseeUrl(rawUrl)) return null;

  const cleanEmbedInput = normalizeOdyseeEmbedUrl(rawUrl);
  const cacheKey = cleanEmbedInput.toLowerCase();

  if (!forceRefresh && odyseeCache.has(cacheKey)) {
    const cached = odyseeCache.get(cacheKey);
    if (Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.data;
    }
  }

  // Also capture `?r=...` signature query param if present on unlisted/signed Odysee embeds
  let querySuffix = "";
  try {
    const parsed = new URL(cleanEmbedInput);
    querySuffix = parsed.search || "";
  } catch {}

  const { uris, claimIdPrefix, claimNameSlug } = buildCandidateLbryQueries(cleanEmbedInput);

  let claimObj = null;

  // Step 1: Resolve all candidate LBRY URIs in a single fast RPC call
  if (uris.length > 0) {
    const resolvedMap = await callOdyseeRpc("resolve", { urls: uris });
    if (resolvedMap && typeof resolvedMap === "object") {
      for (const u of uris) {
        const entry = resolvedMap[u];
        if (entry && !entry.error && (entry.claim_id || entry.value_type === "stream")) {
          claimObj = entry;
          break;
        }
      }
    }
  }

  // Step 2: If URI resolution missed (e.g. channel deleted/moved or video slug changed) and we have a claim_id / prefix, search by claim_id!
  if (!claimObj && claimIdPrefix && claimIdPrefix.length >= 4) {
    const searchParams =
      claimIdPrefix.length === 40
        ? { claim_id: claimIdPrefix, page_size: 1, no_totals: true }
        : { claim_ids: [claimIdPrefix], page_size: 3, no_totals: true };
    const searchRes = await callOdyseeRpc("claim_search", searchParams);
    const items = Array.isArray(searchRes?.items) ? searchRes.items : [];
    const matched =
      items.find(
        (it) =>
          claimNameSlug &&
          String(it.name || "").toLowerCase() === claimNameSlug.toLowerCase()
      ) || items[0];
    if (matched && matched.claim_id) {
      claimObj = matched;
    }
  }

  // Step 3: If uploader re-uploaded under a brand-new channel with the exact same video claim name (`claim_search` by `name`)!
  if (!claimObj && claimNameSlug && claimNameSlug.length >= 5 && !claimNameSlug.startsWith("@")) {
    const byNameRes = await callOdyseeRpc("claim_search", {
      name: claimNameSlug,
      claim_type: ["stream"],
      page_size: 1,
      order_by: ["release_time"],
      no_totals: true,
    });
    const firstByName = Array.isArray(byNameRes?.items) ? byNameRes.items[0] : null;
    if (firstByName && firstByName.claim_id) {
      claimObj = firstByName;
    }
  }

  // If Odysee no longer has this claim at all (deleted by uploader), report `notFound: true`
  // while still returning the normalized `/$/embed/...` URL.
  if (!claimObj || !claimObj.claim_id) {
    return {
      found: false,
      embedUrl: cleanEmbedInput,
      streamUrl: "",
      streamType: "",
      poster: "",
      title: "",
    };
  }

  const claimId = claimObj.claim_id;
  const claimName = claimObj.name || "video";
  const canonicalUri =
    claimObj.canonical_url ||
    claimObj.permanent_url ||
    `lbry://${claimName}#${claimId}`;

  // Canonical Odysee embed format: `https://odysee.com/$/embed/<name>/<claim_id>`
  // (Using the full 40-char `claim_id` never 404s on special characters or channel renames!)
  const canonicalEmbedUrl = `https://odysee.com/$/embed/${encodeURIComponent(
    claimName
  )}/${claimId}${querySuffix}`;

  const poster =
    claimObj.value?.thumbnail?.url ||
    "";
  const title =
    claimObj.value?.title ||
    claimName;

  // Step 3: Call Odysee `get` RPC to obtain the direct playable CDN stream URL (`player.odycdn.com/...`)!
  let streamUrl = "";
  let streamType = "mp4";

  const getRes = await callOdyseeRpc("get", {
    uri: `lbry://${claimName}#${claimId}`,
    save_file: false,
  });

  if (getRes?.streaming_url && /^https?:\/\//i.test(getRes.streaming_url)) {
    streamUrl = getRes.streaming_url;
  } else {
    // Standard Odysee CDN stream endpoint fallback using exact `claim_name` + `claim_id`
    streamUrl = `https://player.odycdn.com/api/v3/streams/free/${encodeURIComponent(
      claimName
    )}/${claimId}`;
  }

  if (/\.m3u8(\?|$)/i.test(streamUrl)) {
    streamType = "hls";
  }

  // Quick Range probe on `streamUrl` to check if it redirects to HLS `.m3u8` vs progressive MP4
  if (streamUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const probe = await fetch(streamUrl, {
        method: "GET",
        signal: controller.signal,
        redirect: "follow",
        headers: {
          "User-Agent": UA,
          "Accept-Encoding": "identity",
          Range: "bytes=0-1023",
          Referer: "https://odysee.com/",
        },
      });
      if (probe.ok || probe.status === 206) {
        const finalUrl = probe.url || streamUrl;
        const ct = (probe.headers.get("content-type") || "").toLowerCase();
        streamUrl = finalUrl;
        if (/mpegurl|m3u8/i.test(ct) || /\.m3u8(\?|$)/i.test(finalUrl)) {
          streamType = "hls";
        } else {
          const buf = await probe.arrayBuffer().catch(() => null);
          const headText = buf ? Buffer.from(buf).toString("utf8", 0, 64).trimStart() : "";
          streamType = headText.startsWith("#EXTM3U") ? "hls" : "mp4";
        }
      } else if (probe.status === 404 || probe.status === 403) {
        streamUrl = "";
      }
      try {
        await probe.body?.cancel?.();
      } catch {}
    } catch {
      // keep streamUrl as returned by `get` RPC if probe timed out
    } finally {
      clearTimeout(timer);
    }
  }

  const data = {
    found: true,
    claimId,
    claimName,
    canonicalUri,
    embedUrl: canonicalEmbedUrl,
    streamUrl,
    streamType,
    poster,
    title,
  };

  if (odyseeCache.size >= 150) {
    const oldestKey = odyseeCache.keys().next().value;
    if (oldestKey) odyseeCache.delete(oldestKey);
  }
  odyseeCache.set(cacheKey, { at: Date.now(), data });
  return data;
}

export function isAllowedOdyseeCdnHost(rawUrl = "") {
  try {
    const u = new URL(rawUrl);
    const h = u.hostname.toLowerCase();
    return (
      h === "odysee.com" ||
      h.endsWith(".odysee.com") ||
      h.endsWith(".odycdn.com") ||
      h.endsWith(".lbryplayer.xyz") ||
      h.endsWith(".lbry.tv")
    );
  } catch {
    return false;
  }
}
