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
// A proxy that cannot answer a tiny JSON probe in 3.5s is not fast enough to
// stream video through, so this bound is also a useful filter. A single check
// gives a timeout one longer second chance; a bulk list does not (see
// `checkProxyList`) — that is what keeps 25,000 lines practical.
const CHECK_TIMEOUT_MS = 3500;
const CHECK_RETRY_TIMEOUT_MS = 6000;
// A bulk list is judged faster: a proxy that needs more than 2.5s for a tiny
// JSON probe cannot carry a video stream anyway, and thousands of 3.5s waits is
// the difference between a list finishing tonight or next week.
const BULK_TIMEOUT_MS = 2500;
// A tunnel check is one cheap request; 6s is plenty even for a far-away proxy.
const PROBE_TIMEOUT_MS = 6000;
const PROXY_USE_TIMEOUT_MS = 4500;
// How many failed checks in a row before a proxy is called offline (not just
// unlucky). One bad check must never take a working proxy out of the pool.
const OFFLINE_AFTER_FAILURES = 3;
// A proxy that keeps failing (or a refused handshake) is dropped after this long.
const DEAD_AFTER_MS = 24 * 60 * 60 * 1000;
// Sockets used at once while checking a big list. A tunnel check is one cheap
// request, so a hundred at once is fine and is what makes a 25,000-line file
// finish in tens of minutes instead of days. Override with
// PROXY_CHECK_CONCURRENCY. The site stays fast because these are tiny probes.
const BATCH_CONCURRENCY = Math.max(1, Math.min(Number(process.env.PROXY_CHECK_CONCURRENCY) || 100, 200));
// Per-call slice of a long check, so one HTTP request never hangs for minutes.
const BATCH_SLICE_MS = 15000;
const MEMO_TTL_MS = 30 * 1000; // how long the in-memory pool copy is trusted

// A real, stable public video used as the reachability probe.
// Any HTTP answer from Dailymotion (200/404/429) proves the proxy
// reaches them; only network failure/timeout means "cannot reach".
// (DM_PROBE_URL env override exists for diagnostics only.)
const PROBE_URL =
  process.env.DM_PROBE_URL || "https://api.dailymotion.com/video/k6hbp1XKDdyzHwNblcy?fields=id";

let memo = { at: 0, data: null };

export function normalizeProxyUrl(raw) {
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
/**
 * Sorts a failed check into the kinds the admin cares about, so the panel can
 * show the same words the link checker uses instead of a bare "offline":
 *   dead     -> the proxy refuses the connection / host does not exist
 *   timeout  -> it accepted the connection but never answered in time
 *   blocked  -> it answered, but Dailymotion (or a middlebox) said no
 */
function classifyFailure(e) {
  const code = String(e?.code || "").toUpperCase();
  const msg = String(e?.message || "");
  if (e?.name === "AbortError" || /timeout|timed out/i.test(msg)) return "timeout";
  if (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EHOSTUNREACH" || code === "ENETUNREACH") {
    return "dead";
  }
  if (/socket hang up|other side closed|ECONNRESET|EPIPE/i.test(`${code} ${msg}`)) return "dead";
  if (/certificate|ssl|tls/i.test(msg)) return "blocked";
  return "bad_gateway";
}

/**
 * One attempt against Dailymotion. `timeoutMs` lets a slow-but-alive proxy get a
 * second, longer chance before it is written off.
 */
async function checkProxyOnce(url, timeoutMs) {
  const started = Date.now();
  const agent = new ProxyAgent(url);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await undiciFetch(PROBE_URL, {
        dispatcher: agent,
        signal: controller.signal,
        headers: { "User-Agent": "Mozilla/5.0 (DonghuaHealthCheck)" },
      });
      // The body is irrelevant; release the socket straight away.
      try {
        await res.body?.cancel?.();
      } catch {}
      const latencyMs = Date.now() - started;
      const ct = (res.headers?.get?.("content-type") || "").toLowerCase();
      // Only 2xx (or genuine Dailymotion JSON 404 if the probe video is removed)
      // proves the proxy is NOT blocked by Squid/DataDome/CloudFront (403/407/429/5xx).
      const reachable =
        (res.status >= 200 && res.status < 300) ||
        (res.status === 404 && ct.includes("application/json"));
      return {
        reachable,
        latencyMs,
        httpStatus: res.status,
        reason: reachable ? "" : res.status === 407 ? "blocked" : "blocked",
        error: reachable ? "" : `HTTP ${res.status} (proxy answered, Dailymotion refused)`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return {
      reachable: false,
      latencyMs: Date.now() - started,
      httpStatus: 0,
      reason: classifyFailure(e),
      error: e?.name === "AbortError" ? `Timed out after ${timeoutMs / 1000}s` : e.message,
    };
  } finally {
    // Same trap as the tunnel probe: close() waits on the dead proxy's socket.
    try {
      await destroyAgent(agent);
    } catch {
      // ignore
    }
  }
}

export async function checkProxy(rawUrl, { retryTimeouts = true, timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  const url = normalizeProxyUrl(rawUrl);
  if (!url) {
    return { reachable: false, latencyMs: 0, reason: "invalid", error: "Invalid proxy URL (use http://host:port)" };
  }

  const first = await checkProxyOnce(url, timeoutMs);
  if (first.reachable) return first;

  // A timeout is ambiguous (the proxy may simply be far away), so it gets one
  // more, longer chance. A refused connection or a hard block does not. In a
  // bulk list the retry is skipped: 25,000 lines at 10s each would never finish,
  // and a proxy that slow is useless for streaming anyway.
  if (first.reason === "timeout" && retryTimeouts) {
    const second = await checkProxyOnce(url, CHECK_RETRY_TIMEOUT_MS);
    if (second.reachable) return second;
    return second;
  }
  return first;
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

  // A proxy is usable when it can tunnel a request at all — that is the rule the
  // bulk list check and the player both use. Refusing here on a Dailymotion-only
  // test rejected most of a bought list.
  const result = await checkProxyTunnel(url);
  if (!result.reachable) {
    // Never save a proxy that cannot tunnel. An existing entry is marked with the
    // real reason (dead / timeout / blocked) but kept: only the daily sweep
    // decides whether it is dropped.
    if (existing) {
      applyResult(existing, result);
      await saveDmPool(pool);
      touchDmPool(pool);
    }
    return {
      saved: false,
      reason: result.reason || "blocked",
      error: `Cannot tunnel a request through this proxy (${result.error || "unknown error"})`,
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
    lastReason: "",
    failStreak: 0,
    checkCount: Number(existing?.checkCount || 0) + 1,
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
      lastReason: "",
      failStreak: 0,
      checkCount: Number((idx >= 0 ? pool.proxies[idx]?.checkCount : 0) || 0) + 1,
    };
    if (idx >= 0) pool.proxies[idx] = { ...pool.proxies[idx], ...entry };
    else pool.proxies.push({ ...entry, addedAt: now });
  }
  await saveDmPool(pool);
  touchDmPool(pool);
  return pool;
}

/**
 * Checks a proxy from an ADMIN ACTION (a pasted list, "Re-check All").
 *
 * The probe is a tiny 204 host, not Dailymotion: a proxy that answers it is a
 * working tunnel, and it costs nothing upstream. Whether Dailymotion then likes
 * that proxy is a separate question the player answers by trying it — checking
 * 25,000 bought proxies against Dailymotion is far too slow (it used to be one
 * answer every 200 ms) and it threw away perfectly usable proxies.
 *
 * `reachable` = the tunnel answered (any HTTP status). That is the same rule the
 * link checker uses for a hop, so the panel can show one vocabulary.
 */
const ADMIN_PROBE_URL = "http://cp.cloudflare.com/generate_204";

/**
 * Can THIS server reach the probe URL directly, with no proxy at all?
 *
 * This is the guard that stops a sweep from deleting a healthy pool when the
 * server itself has lost its network. It probes the SAME URL the per-proxy check
 * probes: probing a different host made "the pool is dead" and "we are offline"
 * indistinguishable.
 */
export async function checkDirectProbe({ timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(ADMIN_PROBE_URL, {
        signal: controller.signal,
        cache: "no-store",
        headers: { "User-Agent": "Mozilla/5.0 (ProxyCheck)" },
      });
      try {
        await res.body?.cancel?.();
      } catch {}
      return {
        reachable: res.status > 0,
        latencyMs: Date.now() - started,
        status: res.status,
        error: res.status > 0 ? "" : "no answer",
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return {
      reachable: false,
      latencyMs: Date.now() - started,
      status: 0,
      error: e?.name === "AbortError" ? `Timed out after ${timeoutMs / 1000}s` : e?.message || "unreachable",
    };
  }
}

export async function checkProxyTunnel(rawUrl, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const url = normalizeProxyUrl(rawUrl);
  if (!url) {
    return { reachable: false, latencyMs: 0, httpStatus: 0, reason: "invalid", error: "Invalid proxy URL (use http://host:port)" };
  }
  const started = Date.now();
  const agent = new ProxyAgent({ uri: url, connections: 1 });
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await undiciFetch(ADMIN_PROBE_URL, {
        dispatcher: agent,
        signal: controller.signal,
        headers: { "User-Agent": "Mozilla/5.0 (ProxyCheck)" },
      });
      try {
        await res.body?.cancel?.();
      } catch {}
      // Any answer proves the tunnel works and the upstream answered through it.
      // 407 means the proxy refused OUR credentials, which is a real failure.
      const refusedAuth = res.status === 407;
      return {
        reachable: !refusedAuth && res.status > 0,
        latencyMs: Date.now() - started,
        httpStatus: res.status,
        reason: refusedAuth ? "blocked" : "",
        error: refusedAuth ? "HTTP 407 (proxy needs a username/password)" : "",
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return {
      reachable: false,
      latencyMs: Date.now() - started,
      httpStatus: 0,
      reason: classifyFailure(e),
      error: e?.name === "AbortError" ? `Timed out after ${timeoutMs / 1000}s` : e?.message || "unreachable",
    };
  } finally {
    // `close()` waits for the socket a dead proxy left behind, so a whole batch
    // of dead proxies could hold the request open until the platform killed it
    // (the 504 the panel showed). `destroy()` drops them immediately.
    try {
      await destroyAgent(agent);
    } catch {
      // ignore
    }
  }
}

/** Tears a dispatcher down without waiting for half-open proxy sockets. */
function destroyAgent(agent) {
  if (!agent) return Promise.resolve();
  if (typeof agent.destroy === "function") {
    try {
      return Promise.resolve(agent.destroy());
    } catch {
      return Promise.resolve();
    }
  }
  try {
    return Promise.resolve(agent.close());
  } catch {
    return Promise.resolve();
  }
}

/**
 * Applies one check result to a stored entry and decides what the entry IS now.
 *
 * Three states, so the panel never has to guess:
 *   online   -> answered just now
 *   offline  -> failed, but not often enough to be written off
 *   dead     -> failed a whole day AND several times in a row -> dropped
 *
 * A proxy that keeps failing for more than a day is removed automatically, which
 * is what stops a bought list from slowly filling up with corpses. A refused
 * connection is proof the host is gone, so it gets a shorter 6-hour grace.
 */
function applyResult(entry, r) {
  const now = Date.now();
  entry.lastChecked = now;
  entry.checkCount = Number(entry.checkCount || 0) + 1;
  entry.lastReason = r.reason || (r.reachable ? "" : "error");

  entry.httpStatus = r.httpStatus || 0;

  if (r.reachable) {
    entry.status = "online";
    entry.lastSuccess = now;
    entry.latencyMs = r.latencyMs || 0;
    entry.failStreak = 0;
    entry.lastError = "";
    return { keep: true, status: "online" };
  }

  entry.failStreak = Number(entry.failStreak || 0) + 1;
  entry.lastError = r.error || "unreachable";
  entry.lastFailed = now;

  const hardDead = r.reason === "dead" || r.reason === "invalid";
  const graceMs = hardDead ? 6 * 60 * 60 * 1000 : DEAD_AFTER_MS;
  // Measure the failure from the last time it actually worked, not from the
  // first failed check, so a flapping proxy is not deleted for a blip.
  const failingSince = Number(entry.lastSuccess || entry.addedAt || 0);
  const failingFor = now - failingSince;

  const shouldDrop =
    entry.failStreak >= OFFLINE_AFTER_FAILURES && failingFor > graceMs;

  if (shouldDrop) {
    entry.status = "dead";
    return { keep: false, status: "dead", reason: r.reason || "unreachable" };
  }
  entry.status = "offline";
  return { keep: true, status: "offline" };
}

/**
 * Checks a set of proxies with a small, fixed number of sockets and writes the
 * results in ONE save at the end.
 *
 * It also stops politely: when `sliceMs` has passed or SIGTERM arrives (a deploy)
 * it returns what it finished plus a resume token, so a 25,000-line list is
 * checked a piece at a time instead of overloading the container or the site.
 */
export async function checkProxyList(
  urls,
  { concurrency = BATCH_CONCURRENCY, sliceMs = BATCH_SLICE_MS, onProgress, retryTimeouts = false, mode = "tunnel" } = {}
) {
  const list = (Array.isArray(urls) ? urls : []).map(normalizeProxyUrl).filter(Boolean);
  const unique = [...new Set(list)];
  const deadline = Date.now() + Math.max(1500, sliceMs);
  const results = new Map();
  let cursor = 0;
  let stopped = false;

  // Never keep working through a deploy/shutdown.
  const onAbort = () => {
    stopped = true;
  };
  if (typeof process !== "undefined" && process.on) process.once("SIGTERM", onAbort);

  async function worker() {
    while (!stopped && Date.now() < deadline) {
      const idx = cursor;
      if (idx >= unique.length) return;
      cursor += 1;
      const url = unique[idx];
      // eslint-disable-next-line no-await-in-loop
      const r = mode === "dailymotion"
        ? await checkProxy(url, { retryTimeouts, timeoutMs: retryTimeouts ? CHECK_TIMEOUT_MS : BULK_TIMEOUT_MS })
        : await checkProxyTunnel(url);
      results.set(url, r);
      if (typeof onProgress === "function") {
        try {
          onProgress(url, r);
        } catch {}
      }
    }
  }

  try {
    const lanes = Math.max(1, Math.min(concurrency, unique.length));
    await Promise.all(Array.from({ length: lanes }, () => worker()));
  } finally {
    if (typeof process !== "undefined" && process.off) process.off("SIGTERM", onAbort);
  }

  const checked = unique.filter((u) => results.has(u));
  const remaining = unique.filter((u) => !results.has(u));
  return {
    results,
    checked,
    remaining,
    done: remaining.length === 0,
    total: unique.length,
    reachable: checked.filter((u) => results.get(u)?.reachable).length,
  };
}

/**
 * Checks every SAVED proxy (used by "Re-check All"), in resumable slices, and
 * writes the results back — including dropping proxies that have been dead for
 * over a day. Returns a promise that resolves once the caller's slice is done.
 */
export async function checkSavedProxies({ sliceMs = BATCH_SLICE_MS, concurrency = BATCH_CONCURRENCY } = {}) {
  const pool = await loadDmPool();
  const targets = (pool.proxies || []).map((p) => p.url).filter(Boolean);
  const run = await checkProxyList(targets, { sliceMs, concurrency });

  // Re-read right before saving so a concurrent add/remove is not overwritten.
  const fresh = await loadDmPool();
  const now = Date.now();
  const kept = [];
  const dropped = [];
  for (const entry of fresh.proxies || []) {
    const r = run.results.get(entry.url);
    if (!r) {
      // Not reached in this slice: keep exactly as it is.
      kept.push(entry);
      continue;
    }
    const verdict = applyResult(entry, r);
    if (verdict.keep) kept.push(entry);
    else dropped.push({ url: entry.url, reason: verdict.reason || "unreachable", since: entry.lastSuccess || 0 });
  }
  fresh.proxies = kept;
  fresh.lastSweepAt = now;
  await saveDmPool(fresh);
  touchDmPool(fresh);

  const online = kept.filter((p) => p.status === "online").length;
  return {
    pool: fresh,
    total: targets.length,
    checked: run.checked.length,
    remaining: run.remaining.length,
    online,
    offline: kept.length - online,
    dropped,
  };
}

/**
 * The daily tidy-up the admin asked for: only OFFLINE proxies are re-checked
 * (online ones are left alone), an offline one gets a few attempts spread over
 * the day, and one that has been failing for more than a day is discarded.
 *
 * Runs automatically once a day from the proxy endpoint (no cron needed on the
 * host) and can also be triggered by hand.
 */
export async function sweepOfflineProxies({ force = false, sliceMs = BATCH_SLICE_MS } = {}) {
  const pool = await loadDmPool();
  if (!pool.proxies?.length) return { checked: 0, online: 0, dropped: [], skipped: true };

  const sweepAge = Date.now() - Number(pool.lastSweepAt || 0);
  const due = force || sweepAge > 20 * 60 * 60 * 1000;

  // Dead entries are dropped even when the sweep is not due: there is no point
  // keeping a proxy that has already failed for a day.
  if (!due) {
    const keep = [];
    const dropped = [];
    for (const entry of pool.proxies) {
      const failingFor = Date.now() - Number(entry.lastSuccess || entry.addedAt || 0);
      const hardDead = entry.lastReason === "dead" || entry.lastReason === "invalid";
      const grace = hardDead ? 6 * 60 * 60 * 1000 : DEAD_AFTER_MS;
      if (
        entry.status !== "online" &&
        (Number(entry.failStreak || 0) >= OFFLINE_AFTER_FAILURES ||
          Number(entry.checkCount || 0) === 0) &&
        failingFor > grace
      ) {
        dropped.push({ url: entry.url, reason: entry.lastReason || "unreachable" });
      } else {
        keep.push(entry);
      }
    }
    if (dropped.length) {
      pool.proxies = keep;
      await saveDmPool(pool);
      touchDmPool(pool);
    }
    return { checked: 0, online: 0, dropped, skipped: true, nextSweepIn: Math.max(0, 20 * 60 * 60 * 1000 - sweepAge) };
  }

  // Only the offline ones are dialled, so the pool never wastes a check on a
  // proxy that answered a minute ago.
  // Safety: if THIS server cannot reach the probe at all, every proxy would look
  // dead and good ones would be deleted. In that state the sweep only reports.
  const self = await checkDirectProbe();
  if (!self.reachable) {
    return {
      checked: 0,
      online: 0,
      dropped: [],
      skipped: true,
      blocked: true,
      message:
        "This server cannot reach the checker's own probe right now, so nothing was discarded (a network problem here must never empty your pool).",
      nextSweepIn: 20 * 60 * 60 * 1000,
    };
  }

  const offline = pool.proxies.filter((p) => p.status !== "online").map((p) => p.url);
  const run = await checkProxyList(offline, { sliceMs });

  const fresh = await loadDmPool();
  const kept = [];
  const dropped = [];
  for (const entry of fresh.proxies || []) {
    const r = run.results.get(entry.url);
    if (!r) {
      kept.push(entry);
      continue;
    }
    const verdict = applyResult(entry, r);
    if (verdict.keep) kept.push(entry);
    else dropped.push({ url: entry.url, reason: verdict.reason || "unreachable" });
  }
  fresh.proxies = kept;
  fresh.lastSweepAt = Date.now();
  await saveDmPool(fresh);
  touchDmPool(fresh);

  return {
    checked: run.checked.length,
    remaining: run.remaining.length,
    online: run.reachable,
    dropped,
    skipped: false,
    nextSweepIn: 20 * 60 * 60 * 1000,
  };
}

/**
 * Re-checks the SAVED pool in resumable slices.
 *
 * `urls` is optional: the panel keeps the list it started with, so each call can
 * carry on at `nextIndex` instead of re-checking the same first slice forever
 * (which is exactly what made "Re-check All" look like it did nothing).
 */
export async function checkSavedProxiesSliced({ urls = null, start = 0, sliceMs = BATCH_SLICE_MS } = {}) {
  const pool = await loadDmPool();
  const list = Array.isArray(urls) && urls.length
    ? [...new Set(urls.map(normalizeProxyUrl).filter(Boolean))]
    : [...new Set((pool.proxies || []).map((p) => normalizeProxyUrl(p.url)).filter(Boolean))];

  const from = Math.max(0, Math.min(Number(start) || 0, list.length));
  const remaining = list.slice(from);
  const run = await checkProxyList(remaining, { sliceMs });
  const nextIndex = from + run.checked.length;

  const rows = run.checked.map((url) => {
    const r = run.results.get(url) || {};
    return {
      url,
      reachable: Boolean(r.reachable),
      latencyMs: r.latencyMs || 0,
      httpStatus: r.httpStatus || 0,
      reason: r.reason || "",
      error: r.error || "",
    };
  });
  const batch = rows.length ? await recordProxyBatch(rows) : null;

  return {
    urls: list,
    checked: rows.length,
    checkedInThisSlice: run.reachable,
    nextIndex: nextIndex >= list.length ? 0 : nextIndex,
    remaining: Math.max(0, list.length - nextIndex),
    done: nextIndex >= list.length,
    total: list.length,
    online: (batch?.pool.proxies || pool.proxies || []).filter((p) => p.status === "online").length,
    pool: batch?.pool || pool,
  };
}

/**
 * Records a bulk check in ONE write: every proxy that answered is saved as
 * online (and a re-run of an existing entry is refreshed, never duplicated), and
 * every proxy that failed is UPDATED on the entry it already has — it is not
 * silently dropped, so the admin can always see that it was tried and why it
 * failed.
 *
 * Returns counts so the panel can show "checked 236 · 41 working · 195 dead".
 */
export async function recordProxyBatch(checked = []) {
  const pool = await loadDmPool();
  const now = Date.now();
  const byUrl = new Map((pool.proxies || []).map((p) => [p.url, p]));
  let added = 0;
  let refreshed = 0;

  for (const row of checked) {
    const url = normalizeProxyUrl(row?.url);
    if (!url) continue;
    const existing = byUrl.get(url);
    const ok = Boolean(row?.reachable);
    if (ok) {
      if (existing) {
        // The ONE health rule, so a proxy cannot be "online" here but dropped by
        // the sweep a minute later.
        applyResult(existing, {
          reachable: true,
          latencyMs: Number(row?.latencyMs) || 0,
          httpStatus: Number(row?.httpStatus) || 0,
        });
        if (row?.source) existing.source = row.source;
        refreshed += 1;
      } else {
        const entry = {
          url,
          addedAt: now,
          lastChecked: now,
          lastSuccess: now,
          latencyMs: Number(row?.latencyMs) || 0,
          httpStatus: Number(row?.httpStatus) || 202,
          status: "online",
          lastError: "",
          lastReason: "",
          failStreak: 0,
          checkCount: 1,
          source: row?.source || "list",
        };
        pool.proxies.push(entry);
        byUrl.set(url, entry);
        added += 1;
      }
      continue;
    }

    // A failure: only touch an entry that already exists. A proxy from a pasted
    // list that never worked is not saved (there would be nothing to use), but it
    // IS reported back to the panel so the count is honest.
    if (existing) {
      applyResult(existing, {
        reachable: false,
        httpStatus: Number(row?.httpStatus) || 0,
        reason: row?.reason || "unreachable",
        error: row?.error || "unreachable",
      });
      refreshed += 1;
    }
  }

  pool.lastBulkCheckAt = now;
  await saveDmPool(pool);
  touchDmPool(pool);
  return { pool, added, refreshed, total: pool.proxies.length };
}

/** Re-checks every saved proxy; offline ones are kept but skipped. */
export async function checkAllProxies() {
  const out = await checkSavedProxies({ sliceMs: 20000 });
  return { pool: out.pool, online: out.online, total: out.pool.proxies.length };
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
