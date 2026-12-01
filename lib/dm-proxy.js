import { ProxyAgent, fetch as undiciFetch, Pool } from "undici";
import {
  looksInternalUrl,
  assertPublicTarget,
  pinnedProxyConnect,
} from "./url-safety.js";
import { connectDB } from "./db.js";
import Setting from "../models/Setting.js";

/**
 * Dailymotion proxy pool.
 *
 * The server that hosts the site (Koyeb, etc.) often cannot reach
 * Dailymotion directly (datacenter IPs get rate-limited or silently
 * dropped). A pool of HTTP proxies solves that: each proxy is checked
 * against a live Dailymotion endpoint BEFORE it is saved, so only
 * proxies that can actually reach Dailymotion are kept. The player
 * resolver races direct access against every online proxy.
 */

const SETTING_KEY = "dm_proxies";
const CHECK_TIMEOUT_MS = 8000;
const PROXY_USE_TIMEOUT_MS = 4500;
const MEMO_TTL_MS = 30 * 1000; // how long the in-memory pool copy is trusted

// A real, stable public video used as the reachability probe.
// Any HTTP answer from Dailymotion (200/404/429) proves the proxy
// reaches them; only network failure/timeout means "cannot reach".
// (DM_PROBE_URL env override exists for diagnostics only.)
const PROBE_URL =
  process.env.DM_PROBE_URL || "https://api.dailymotion.com/video/k6hbp1XKDdyzHwNblcy?fields=id";

let memo = { at: 0, data: null };

function normalizeProxyUrl(raw) {
  const url = String(raw || "").trim().replace(/\s+/g, "");
  if (!url) return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname) return null;
  return u.toString().replace(/\/$/, "");
}

/**
 * Loads the pool { direct: {...}, proxies: [...] } from the DB.
 */
export async function loadDmPool() {
  try {
    const conn = await connectDB();
    if (!conn) {
      return { direct: { ok: null, lastChecked: 0, latencyMs: 0, error: "" }, proxies: [], webhook: {} };
    }
    const doc = await Setting.findOne({ key: SETTING_KEY }).lean();
    const v = doc?.value || {};
    return {
      direct: v.direct || { ok: null, lastChecked: 0, latencyMs: 0, error: "" },
      proxies: Array.isArray(v.proxies) ? v.proxies : [],
      webhook: v.webhook || {},
    };
  } catch {
    return { direct: { ok: null, lastChecked: 0, latencyMs: 0, error: "" }, proxies: [], webhook: {} };
  }
}

export async function saveDmPool(pool) {
  try {
    const conn = await connectDB();
    if (!conn) return pool;
    await Setting.findOneAndUpdate({ key: SETTING_KEY }, { value: pool }, { upsert: true });
    return pool;
  } catch (e) {
    console.error("dm_proxies save failed:", e.message);
    return pool;
  }
}

/** In-memory pool (short TTL) to avoid a DB read on every player render. */
export async function getDmPool() {
  if (memo.data && Date.now() - memo.at < MEMO_TTL_MS) return memo.data;
  const data = await loadDmPool();
  memo = { at: Date.now(), data };
  return data;
}

/**
 * SSRF guard for the player endpoints: a client may only pass a proxy URL that
 * already exists in OUR saved pool. Anything else is ignored (direct fetch),
 * so `/api/player/hls?p=http://internal-host` can never make the server tunnel
 * through an attacker-chosen proxy.
 */
export async function isSavedPoolProxy(rawProxy) {
  const candidate = String(rawProxy || "").trim();
  if (!/^https?:\/\/[^\s]+$/i.test(candidate)) return false;
  // Never tunnel through localhost / RFC1918 / metadata addresses, even if such
  // an entry somehow ended up in the pool.
  if (looksInternalUrl(candidate)) return false;
  try {
    const pool = await getDmPool();
    return (pool?.proxies || []).some((p) => String(p?.url || "").trim() === candidate);
  } catch {
    return false;
  }
}

export function touchDmPool(data) {
  memo = { at: Date.now(), data };
}

/**
 * Checks whether a proxy can reach Dailymotion right now.
 * Returns { reachable, latencyMs, status, error }.
 */
export async function checkProxy(rawUrl) {
  const url = normalizeProxyUrl(rawUrl);
  if (!url) return { reachable: false, latencyMs: 0, error: "Invalid proxy URL (use http://host:port)" };

  const started = Date.now();
  const agent = new ProxyAgent(url);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    try {
      const res = await undiciFetch(PROBE_URL, {
        dispatcher: agent,
        signal: controller.signal,
        headers: { "User-Agent": "Mozilla/5.0 (DonghuaHealthCheck)" },
      });
      const latencyMs = Date.now() - started;
      const ct = (res.headers?.get?.("content-type") || "").toLowerCase();
      // Only 2xx (or genuine Dailymotion JSON 404 if probe video is removed)
      // proves the proxy is NOT blocked by Squid/DataDome/CloudFront (403/407/429/5xx).
      const reachable =
        (res.status >= 200 && res.status < 300) ||
        (res.status === 404 && ct.includes("application/json"));
      return {
        reachable,
        latencyMs,
        status: res.status,
        error: reachable ? "" : `HTTP ${res.status} (blocked or bad gateway)`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return {
      reachable: false,
      latencyMs: Date.now() - started,
      error: e?.name === "AbortError" ? `Timed out after ${CHECK_TIMEOUT_MS / 1000}s` : e.message,
    };
  } finally {
    try {
      await agent.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Checks direct (no proxy) reachability to Dailymotion.
 */
export async function checkDirect() {
  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    try {
      const res = await fetch(PROBE_URL, { signal: controller.signal, cache: "no-store" });
      const latencyMs = Date.now() - started;
      const ct = (res.headers?.get?.("content-type") || "").toLowerCase();
      const reachable =
        (res.status >= 200 && res.status < 300) ||
        (res.status === 404 && ct.includes("application/json"));
      return { reachable, latencyMs, status: res.status, error: reachable ? "" : `HTTP ${res.status}` };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return {
      reachable: false,
      latencyMs: Date.now() - started,
      error: e?.name === "AbortError" ? `Timed out after ${CHECK_TIMEOUT_MS / 1000}s` : e.message,
    };
  }
}

/**
 * Adds a proxy ONLY if it can reach Dailymotion right now (auto-save rule).
 * Re-checks an existing entry instead of duplicating it.
 */
export async function addAndCheckProxy(rawUrl) {
  const url = normalizeProxyUrl(rawUrl);
  if (!url) return { saved: false, error: "Invalid proxy URL (use http://host:port)" };

  const pool = await loadDmPool();
  const existing = pool.proxies.find((p) => p.url === url);

  const result = await checkProxy(url);
  if (!result.reachable) {
    // Never save a proxy that cannot reach Dailymotion
    return {
      saved: false,
      reason: "blocked",
      error: `Cannot reach Dailymotion (${result.error || "unknown error"})`,
      result,
    };
  }

  const now = Date.now();
  const entry = {
    url,
    addedAt: existing?.addedAt || now,
    lastChecked: now,
    lastSuccess: now,
    latencyMs: result.latencyMs,
    status: "online",
    lastError: "",
  };
  const idx = pool.proxies.findIndex((p) => p.url === url);
  if (idx >= 0) pool.proxies[idx] = entry;
  else pool.proxies.push(entry);

  await saveDmPool(pool);
  touchDmPool(pool);
  return { saved: true, entry, result };
}

/**
 * Saves several already-checked proxies in one write (used when a whole
 * file/list is checked at once). `good` = [{ url, latencyMs }].
 */
export async function saveProxiesBatch(good) {
  const pool = await loadDmPool();
  const now = Date.now();
  for (const g of good) {
    const url = normalizeProxyUrl(g.url);
    if (!url) continue;
    const idx = pool.proxies.findIndex((p) => p.url === url);
    const entry = {
      url,
      lastChecked: now,
      lastSuccess: now,
      latencyMs: g.latencyMs || 0,
      status: "online",
      lastError: "",
    };
    if (idx >= 0) pool.proxies[idx] = { ...pool.proxies[idx], ...entry };
    else pool.proxies.push({ ...entry, addedAt: now });
  }
  await saveDmPool(pool);
  touchDmPool(pool);
  return pool;
}

/** Re-checks every saved proxy; offline ones are kept but skipped. */
export async function checkAllProxies() {
  const pool = await loadDmPool();
  let online = 0;
  for (const p of pool.proxies) {
    const r = await checkProxy(p.url);
    p.lastChecked = Date.now();
    if (r.reachable) {
      p.status = "online";
      p.lastSuccess = Date.now();
      p.latencyMs = r.latencyMs;
      p.lastError = "";
      online++;
    } else {
      p.status = "offline";
      p.lastError = r.error || "unreachable";
    }
  }
  await saveDmPool(pool);
  touchDmPool(pool);
  return { pool, online, total: pool.proxies.length };
}

export async function removeProxy(rawUrl) {
  const url = normalizeProxyUrl(rawUrl);
  const pool = await loadDmPool();
  pool.proxies = pool.proxies.filter((p) => p.url !== url);
  await saveDmPool(pool);
  touchDmPool(pool);
  return { pool };
}

export async function clearProxies() {
  const pool = await loadDmPool();
  pool.proxies = [];
  await saveDmPool(pool);
  touchDmPool(pool);
  return { pool };
}

/** Last incoming Telegram webhook update (for the admin status bar). */
export async function readWebhookHit() {
  try {
    await connectDB();
    const doc = await Setting.findOne({ key: "dm_webhook_status" }).lean();
    return doc?.value || null;
  } catch {
    return null;
  }
}

export async function setDirectStatus(status) {
  const pool = await loadDmPool();
  pool.direct = { ...status, lastChecked: Date.now() };
  await saveDmPool(pool);
  touchDmPool(pool);
  return pool;
}

export function setWebhookStatus(webhook) {
  // fire-and-forget persistence of webhook connection state
  loadDmPool()
    .then((pool) => {
      pool.webhook = { ...pool.webhook, ...webhook };
      return saveDmPool(pool);
    })
    .then(() => touchDmPool())
    .catch(() => {});
}

// Reuse ProxyAgent instances per proxy URL so streaming response bodies (MP4 byte-ranges & HLS segments)
// are NEVER prematurely destroyed when `fetchViaProxy` returns headers!
const MAX_PROXY_AGENTS = 25;
const proxyAgentPool = new Map();

function getOrCreateProxyAgent(proxyUrl) {
  // Cheap synchronous gate before anything is dialled or cached.
  if (looksInternalUrl(proxyUrl)) {
    throw new Error("Blocked: proxy URL points at a non-public host");
  }
  let agent = proxyAgentPool.get(proxyUrl);
  if (agent) {
    // Refresh LRU order
    proxyAgentPool.delete(proxyUrl);
    proxyAgentPool.set(proxyUrl, agent);
    return agent;
  }

  if (proxyAgentPool.size >= MAX_PROXY_AGENTS) {
    const oldestKey = proxyAgentPool.keys().next().value;
    const oldestAgent = proxyAgentPool.get(oldestKey);
    proxyAgentPool.delete(oldestKey);
    // Let in-flight streams finish gracefully before closing idle sockets
    setTimeout(() => {
      try {
        oldestAgent?.close?.();
      } catch {}
    }, 60000).unref();
  }

  agent = new ProxyAgent({
    uri: proxyUrl,
    connections: 4,
    keepAliveTimeout: 15000,
    keepAliveMaxTimeout: 30000,
    // The proxy host itself is admin-configurable, so its connection is guarded
    // too: DNS is resolved through the pinned resolver (private answers are
    // refused) and the socket that actually comes up is checked against its
    // remote address. Node calls this connector for every new socket, so a
    // reconnect after keep-alive expiry is re-validated as well.
    clientFactory: (origin) =>
      new Pool(origin, {
        connections: 4,
        keepAliveTimeout: 15000,
        keepAliveMaxTimeout: 30000,
        connect: pinnedProxyConnect,
      }),
  });
  proxyAgentPool.set(proxyUrl, agent);
  return agent;
}

/**
 * Fetches a URL through a proxy with a connect/header timeout (default 4.5s, configurable via `options.timeoutMs`).
 * IMPORTANT: Does NOT close the shared `ProxyAgent` in `finally`, so callers that stream `res.body`
 * (like OK.ru MP4 Range requests and HLS `.ts`/`.m4s` video segments!) keep receiving bytes cleanly!
 */
export async function fetchViaProxy(proxyUrl, url, options = {}) {
  const { timeoutMs = PROXY_USE_TIMEOUT_MS, maxHops = 3, ...fetchOpts } = options;
  // The proxy host must be public too: a proxy is a tunnel into whatever it can
  // reach, so an internal proxy URL is just as dangerous as an internal target.
  try {
    await assertPublicTarget(proxyUrl);
  } catch {
    return null;
  }
  const agent = getOrCreateProxyAgent(proxyUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // The proxy resolves the target itself, so a 3xx answered by the proxy could
    // point anywhere. Redirects are therefore handled here and every hop must be
    // a public http(s) target before it is requested (SSRF via ProxyAgent).
    let current;
    try {
      current = new URL(String(url));
    } catch {
      clearTimeout(timer);
      return null;
    }
    for (let hop = 0; hop <= maxHops; hop += 1) {
      try {
        await assertPublicTarget(current.toString());
      } catch {
        clearTimeout(timer);
        return null;
      }
      const res = await undiciFetch(current, {
        dispatcher: agent,
        signal: controller.signal,
        redirect: "manual",
        ...fetchOpts,
      });
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        try {
          await res.body?.cancel?.();
        } catch {}
        try {
          current = new URL(location, current);
        } catch {
          clearTimeout(timer);
          return null;
        }
        continue;
      }
      clearTimeout(timer);
      return res;
    }
    clearTimeout(timer);
    return null;
  } catch {
    clearTimeout(timer);
    return null;
  }
}
