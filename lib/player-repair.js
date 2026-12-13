/**
 * REPAIRING PLAYERS THAT WERE SAVED WITH HALF A URL.
 *
 * Some episodes already in the database carry a player address with no video id
 * (`https://geo.dailymotion.com/player/`, `https://ok.ru/videoembed/`). The id is
 * not stored anywhere, so it cannot be recovered from the row itself — it has to
 * be read again from the page the episode came from.
 *
 * This module holds the decision logic only (no network, no database) so it can
 * be tested directly:
 *   • findBrokenPlayers — which stored rows can never play
 *   • pickRepairUrl     — the exact replacement for one of those rows
 *
 * `pickRepairUrl` NEVER guesses a video. It accepts another address only when
 * the page has exactly one candidate for that provider, or when the candidate's
 * label matches the stored one. Anything ambiguous stays unrepaired and is
 * reported, because playing the wrong episode is far worse than a red flag.
 */

import {
  getDailymotionVideoId,
  getOkRuVideoId,
  getRumbleEmbedId,
  isIncompletePlayerUrl,
  unwrapIframeSrc,
} from "./embed-url.js";

/**
 * Which player host a URL (or a player label) belongs to. Two rows only count as
 * the same provider when this matches.
 */
export function providerOf(rawUrl = "", rawLabel = "") {
  const url = String(unwrapIframeSrc(rawUrl) || "").toLowerCase();
  const label = String(rawLabel || "").toLowerCase();
  const both = `${url} ${label}`;
  if (/dailymotion|dai\.ly/.test(both)) return "dailymotion";
  if (/ok\.ru|odnoklassniki/.test(both)) return "okru";
  if (/rumble/.test(both)) return "rumble";
  if (/odysee/.test(both)) return "odysee";
  if (/mega\.nz/.test(both)) return "mega";
  return "";
}

/** The words that carry no meaning when comparing two player labels. */
const LABEL_NOISE = /\b(?:hardsub|softsub|sub|subtitles?|english|eng|fast|hd|sd|proxy|studio|player|server|mirror|video|embed|ax|full)\b/gi;

function labelTokens(label = "") {
  return String(label || "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(LABEL_NOISE, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function sameLabel(a = "", b = "") {
  const ta = labelTokens(a);
  const tb = labelTokens(b);
  if (!ta.length || !tb.length) return false;
  return ta.join(" ") === tb.join(" ");
}

/** True when the address carries every id that provider needs. */
export function isCompletePlayerUrl(rawUrl = "", _label = "") {
  const url = String(unwrapIframeSrc(rawUrl) || "").trim();
  if (!url) return false;
  if (isIncompletePlayerUrl(url)) return false;
  const provider = providerOf(url);
  if (provider === "dailymotion") return Boolean(getDailymotionVideoId(url));
  if (provider === "okru") return Boolean(getOkRuVideoId(url));
  if (provider === "rumble") return Boolean(getRumbleEmbedId(url));
  return true;
}

/**
 * Every stored player that can never play, across the whole catalogue.
 *
 * `docs` are lean Series documents (`{ slug, title, episodes }`). The result is a
 * flat list, one entry per broken row, so the admin can be told exactly which
 * episode and which server is at fault.
 */
export function findBrokenPlayers(docs = []) {
  const out = [];
  for (const doc of Array.isArray(docs) ? docs : []) {
    const slug = String(doc?.slug || "");
    const title = String(doc?.title || slug);
    const episodes = Array.isArray(doc?.episodes) ? doc.episodes : [];
    episodes.forEach((ep, episodeIndex) => {
      const servers = Array.isArray(ep?.servers) ? ep.servers : [];
      servers.forEach((server, serverIndex) => {
        const url = String(server?.embedUrl || "").trim();
        if (!url || !isIncompletePlayerUrl(url)) return;
        out.push({
          slug,
          title,
          episodeIndex,
          episodeNumber: Number(ep?.number) || episodeIndex + 1,
          episodeTitle: String(ep?.title || ""),
          serverIndex,
          serverName: String(server?.name || ""),
          embedUrl: url,
          provider: providerOf(url, server?.name),
        });
      });
    });
  }
  return out;
}

/**
 * Picks the replacement address for one broken row out of the players found on
 * the page that episode came from.
 *
 * Returns `{ url, reason }`; `url` is "" when the row cannot be repaired safely,
 * and `reason` always says why.
 */
export function pickRepairUrl(broken = {}, mirrors = []) {
  const wantedProvider = broken?.provider || providerOf(broken?.embedUrl, broken?.serverName);
  const candidates = (Array.isArray(mirrors) ? mirrors : [])
    .map((m) => ({
      url: String(m?.embedUrl || "").trim(),
      name: String(m?.name || m?.originalLabel || ""),
      provider: m?.provider || providerOf(m?.embedUrl, m?.name),
    }))
    .filter((m) => m.url && isCompletePlayerUrl(m.url) && m.url !== String(broken?.embedUrl || "").trim());

  if (!candidates.length) {
    return { url: "", reason: "That page has no player with a video id." };
  }

  const sameProvider = wantedProvider
    ? candidates.filter((m) => m.provider === wantedProvider)
    : candidates;

  if (!sameProvider.length) {
    return {
      url: "",
      reason: `That page has no ${wantedProvider || "matching"} player any more.`,
    };
  }

  // 1) Exact same server (label), same provider — the strongest signal.
  const byLabel = sameProvider.find((m) => sameLabel(m.name, broken?.serverName));
  if (byLabel) return { url: byLabel.url, reason: "Matched the same server on the page." };

  // 2) Only one candidate for that provider on the page: it IS this episode's
  //    video, because the page was read for this episode.
  if (sameProvider.length === 1) {
    return { url: sameProvider[0].url, reason: "The page has a single player of that kind." };
  }

  // 3) Several candidates and none matches by label: never guess.
  return {
    url: "",
    reason: `The page has ${sameProvider.length} different players of that kind and none matches “${broken?.serverName || "this server"}” — pick one by hand.`,
  };
}

/**
 * Folds a repair plan into a copy of the document's servers.
 * Returns the new server list plus what changed, without touching anything else.
 */
export function applyRepairsToServers(servers = [], replacements = {}) {
  const list = Array.isArray(servers) ? servers : [];
  const applied = [];
  const next = list.map((server, index) => {
    const replacement = replacements[index];
    if (!replacement) return server;
    applied.push({ index, from: String(server?.embedUrl || ""), to: replacement });
    return { ...server, embedUrl: replacement };
  });
  return { servers: next, applied };
}
