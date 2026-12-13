import { Agent, ProxyAgent, Pool } from "undici";
import { assertPublicTarget, createPinnedConnector, pinnedDnsAgent } from "./url-safety.js";

/**
 * Link inspector — admin utility.
 *
 * Opens a URL the way a desktop browser would (normal browser User-Agent and
 * Accept headers), follows the redirect chain hop by hop and reports where the
 * link really ends up, the HTTP status of every hop, the page title and a short
 * text preview.
 *
 * Safety:
 *  • every hop is validated with `assertPublicTarget` (no loopback/metadata/RFC1918);
 *  • redirects are never auto-followed by fetch — we walk them ourselves and stop
 *    at `maxHops`, so a redirect loop cannot hang a request;
 *  • the connection is dialled through the pinned resolver (or through a saved
 *    pool proxy whose own connection is pinned too);
 *  • only the first 64 KB of the final HTML is read, and the body is cancelled
 *    right after, so a big page cannot burn Koyeb memory.
 *
 * It performs exactly ONE visit per call — it is a checker/preview tool, not a
 * traffic generator.
 */

const MAX_HOPS = 6;
const MAX_BYTES = 64 * 1024;

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
};

function readSlice(stream, limit) {
  if (!stream || typeof stream.getReader !== "function") return Promise.resolve("");
  const reader = stream.getReader();
  return (async () => {
    const chunks = [];
    let received = 0;
    try {
      while (received < limit) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        chunks.push(chunk);
        received += chunk.length;
      }
    } catch {
      // keep whatever we already have
    } finally {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
    }
    const total = chunks.reduce((sum, c) => sum + c.length, 0);
    const buffer = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      buffer.set(chunk, offset);
      offset += chunk.length;
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  })();
}

function extractTitle(html) {
  const match = String(html).match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i);
  return match ? match[1].replace(/\s+/g, " ").trim() : "";
}

function extractPreview(html) {
  const text = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 260);
}

/**
 * @param {string} rawUrl
 * @param {{ proxyUrl?: string|null, timeoutMs?: number, maxHops?: number }} options
 */
export async function inspectLink(rawUrl, options = {}) {
  const { proxyUrl = null, timeoutMs = 12000, maxHops = MAX_HOPS, holdMs = 0 } = options;
  const holdWindow = Math.max(0, Math.min(8000, Number(holdMs) || 0));
  const startedAt = Date.now();
  const chain = [];

  let current;
  try {
    current = new URL(String(rawUrl));
  } catch {
    return { ok: false, error: "Invalid URL", chain, ms: 0 };
  }
  if (current.protocol !== "http:" && current.protocol !== "https:") {
    return { ok: false, error: "Only http(s) links can be checked", chain, ms: 0 };
  }

  let dispatcher = pinnedDnsAgent;
  let proxyAgent = null;

  if (proxyUrl) {
    try {
      await assertPublicTarget(proxyUrl);
      proxyAgent = new ProxyAgent({
        uri: proxyUrl,
        connections: 1,
        keepAliveTimeout: 5000,
        clientFactory: (origin) =>
          new Pool(origin, { connections: 1, connect: createPinnedConnector({ timeout: 10000 }) }),
      });
      dispatcher = proxyAgent;
    } catch (e) {
      return {
        ok: false,
        error: `Proxy refused: ${e?.message || "not a public host"}`,
        chain,
        ms: Date.now() - startedAt,
        viaProxy: true,
      };
    }
  }

  try {
    for (let hop = 0; hop <= maxHops; hop += 1) {
      try {
        await assertPublicTarget(current.toString());
      } catch (e) {
        return {
          ok: false,
          error: `Blocked destination: ${e?.message || "not public"}`,
          chain,
          ms: Date.now() - startedAt,
          viaProxy: Boolean(proxyUrl),
        };
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const hopStartedAt = Date.now();
      let res;
      try {
        res = await fetch(current, {
          method: "GET",
          redirect: "manual",
          headers: BROWSER_HEADERS,
          signal: controller.signal,
          cache: "no-store",
          dispatcher,
        });
      } catch (e) {
        const reason =
          e?.name === "AbortError"
            ? `Timed out after ${Math.round(timeoutMs / 1000)}s`
            : e?.cause?.code || e?.cause?.message || e?.message || "Request failed";
        chain.push({ url: current.toString(), status: 0, location: "", ms: Date.now() - hopStartedAt, error: reason });
        return { ok: false, error: reason, chain, ms: Date.now() - startedAt, viaProxy: Boolean(proxyUrl) };
      } finally {
        clearTimeout(timer);
      }

      const rawLocation = res.headers.get("location");
      let nextUrl = null;
      if (rawLocation) {
        try {
          nextUrl = new URL(rawLocation, current);
        } catch {
          nextUrl = null;
        }
      }

      const isRedirect = res.status >= 300 && res.status < 400 && nextUrl;
      chain.push({
        url: current.toString(),
        status: res.status,
        location: isRedirect ? nextUrl.toString() : "",
        ms: Date.now() - hopStartedAt,
      });

      if (isRedirect) {
        try {
          await res.body?.cancel?.();
        } catch {
          // ignore
        }
        current = nextUrl;
        continue;
      }

      // Final response: read just enough to describe the page.
      const contentType = res.headers.get("content-type") || "";
      let title = "";
      let preview = "";
      if (/text\/html|application\/xhtml/i.test(contentType)) {
        const html = await readSlice(res.body, MAX_BYTES);
        title = extractTitle(html);
        preview = extractPreview(html);
      } else {
        try {
          await res.body?.cancel?.();
        } catch {
          // ignore
        }
      }

      // Optional stability check: wait, then ask again on the same route. A proxy
      // that answers once but drops its session a second later fails here.
      let stayActive = null;
      let stayStatus = 0;
      let stayMs = null;
      let stayError = "";
      if (holdWindow > 0) {
        await new Promise((resolve) => setTimeout(resolve, holdWindow));
        const probeStartedAt = Date.now();
        const probeController = new AbortController();
        const probeTimer = setTimeout(() => probeController.abort(), timeoutMs);
        try {
          let probe = await fetch(current, {
            method: "HEAD",
            redirect: "manual",
            headers: BROWSER_HEADERS,
            signal: probeController.signal,
            cache: "no-store",
            dispatcher,
          });
          if (probe.status === 405 || probe.status === 501) {
            probe = await fetch(current, {
              method: "GET",
              redirect: "manual",
              headers: { ...BROWSER_HEADERS, Range: "bytes=0-1023" },
              signal: probeController.signal,
              cache: "no-store",
              dispatcher,
            });
          }
          stayStatus = probe.status;
          stayActive = probe.status > 0 && probe.status < 500;
          try {
            await probe.body?.cancel?.();
          } catch {
            // ignore
          }
        } catch (e) {
          stayActive = false;
          stayError =
            e?.name === "AbortError"
              ? `No answer within ${Math.round(timeoutMs / 1000)}s`
              : e?.cause?.code || e?.cause?.message || e?.message || "Connection dropped";
        } finally {
          clearTimeout(probeTimer);
          stayMs = Date.now() - probeStartedAt;
        }
      }

      return {
        ok: res.status >= 200 && res.status < 400,
        startUrl: String(rawUrl),
        finalUrl: current.toString(),
        status: res.status,
        redirected: chain.length > 1,
        contentType,
        title,
        preview,
        chain,
        ms: Date.now() - startedAt,
        viaProxy: Boolean(proxyUrl),
        holdMs: holdWindow,
        stayActive,
        stayStatus: stayStatus || null,
        stayMs: typeof stayMs === "number" ? stayMs : null,
        stayError: stayError || "",
      };
    }

    return {
      ok: false,
      error: `Too many redirects (limit ${maxHops})`,
      chain,
      ms: Date.now() - startedAt,
      viaProxy: Boolean(proxyUrl),
    };
  } catch (e) {
    return {
      ok: false,
      error: e?.cause?.message || e?.message || "Request failed",
      chain,
      ms: Date.now() - startedAt,
      viaProxy: Boolean(proxyUrl),
    };
  } finally {
    if (proxyAgent) {
      try {
        await proxyAgent.close();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Hosts we run or depend on. A proxy sweep (one visit per proxy) is only allowed
 * against these — i.e. "can my proxy pool actually reach the player / the mirror /
 * our own site". It is deliberately NOT allowed against arbitrary third-party
 * links, because N proxies visiting someone else's link is traffic inflation, not
 * a health check.
 */
const OWN_HOSTS = [
  "dailymotion.com",
  "animexin.dev",
  "animexin.vip",
  "animexin.top",
  "animexin.xyz",
  "animexin.co",
  "animexinax.com",
];

function siteHosts() {
  const hosts = new Set();
  // Our own registered domain, always — independent of how the deployment sets
  // its URL. Without this, `https://animedonghua.nx.kg/...` was treated as a
  // third-party site while `app.animedonghua.nx.kg` was not: a proxy sweep or
  // an embed relay could then be pointed at our own pages.
  hosts.add("animedonghua.nx.kg");
  for (const raw of [
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.SITE_URL,
    "https://app.animedonghua.nx.kg",
  ]) {
    const value = String(raw || "").trim();
    if (!value) continue;
    try {
      hosts.add(new URL(value.includes("://") ? value : `https://${value}`).hostname.toLowerCase());
    } catch {
      // ignore malformed env values
    }
  }
  return hosts;
}

/**
 * Extra hosts an admin may opt into for sweeps, via env:
 *   LINK_CHECK_SWEEP_EXTRA_HOSTS="example.com,friend-site.dev"
 * Only for domains whose owner asked you to test them — e.g. a mirror you run or a
 * project's own site. This is deployment config, not a UI switch, so enabling it is
 * a deliberate, reviewable decision rather than a checkbox.
 */
function extraSweepHosts() {
  return String(process.env.LINK_CHECK_SWEEP_EXTRA_HOSTS || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Referral / affiliate attribution. A sweep is a reachability test, so it is fine on
 * a normal link; it is not fine when the visit credits someone (Amazon `tag=`,
 * affiliate params, share/affiliate hosts). Detecting that keeps the tool a checker.
 */
const AFFILIATE_PARAMS = [
  "tagj",
  "affk",
  "afkf_id",
  "partnerk",
  "partner_kid",
  "referrajl",
  "invite",
  "invite_code",
  "coupon_code",
];

const AFFILIATE_HOSTS = ["earnkaro.com", "cuelinks.com", "inrdeals.com", "gyftr.com"];

/** Returns { detected, reason } for a URL that carries referral/affiliate attribution. */
export function detectReferralAttribution(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    return { detected: false, reason: "" };
  }
  const host = url.hostname.toLowerCase();
  const hostHit = AFFILIATE_HOSTS.find((base) => host === base || host.endsWith(`.${base}`));
  if (hostHit) {
    return { detected: true, reason: `${hostHit} is a referral / affiliate link service` };
  }
  for (const [key, value] of url.searchParams) {
    if (AFFILIATE_PARAMS.includes(key.toLowerCase())) {
      return {
        detected: true,
        reason: `the link carries referral attribution (${key}=${String(value).slice(0, 40)})`,
      };
    }
    if (/votka/i.test(value) && /^(tag|ref|aff|utm_source)$/i.test(key)) {
      return {
        detected: true,
        reason: `the link carries referral attribution (${key}=${String(value).slice(0, 40)})`,
      };
    }
  }
  return { detected: false, reason: "" };
}

/** Hosts a sweep may run against right now (read-only, shown in the admin panel). */
export function listSweepHosts() {
  return [...new Set([...siteHosts(), ...OWN_HOSTS, ...extraSweepHosts()])].sort();
}

/** True when the target belongs to our own site / player / mirror hosts. */
export function isOwnInfrastructureUrl(rawUrl) {
  let host;
  try {
    host = new URL(String(rawUrl)).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (siteHosts().has(host)) return true;
  const bases = [...OWN_HOSTS, ...extraSweepHosts()];
  return bases.some((base) => host === base || host.endsWith(`.${base}`));
}

export const LINK_CHECK_LIMITS = { MAX_HOPS, MAX_BYTES };
export const _test = { extractTitle, extractPreview, BROWSER_HEADERS, Agent };
