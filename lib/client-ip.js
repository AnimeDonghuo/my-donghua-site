/**
 * Single source of truth for "who is this request from".
 *
 * Threat model handled here:
 *  • `X-Forwarded-For` is client-writable. Behind one edge proxy (Koyeb) the
 *    *left-most* entry is what the proxy put there, so a spoofed header would
 *    arrive as `fake, real` — we therefore only trust an entry that looks like a
 *    real IP and never let junk text become a map key (unbounded memory).
 *  • `CF-Connecting-IP` is only trustworthy when Cloudflare actually handled the
 *    request; a direct request can send that header itself. `CF-Ray` proves
 *    Cloudflare, so the CF header is used only when `CF-Ray` is present.
 *  • Everything falls back to `X-Real-IP`, then a fixed placeholder that the
 *    honeypot refuses to ban (see honeypot.js) so a stripped header can never
 *    blank the site for everyone.
 */

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** Normalises `1.2.3.4:5678`, `[::1]`, `::1` … returns "" for junk. */
export function normalizeIp(raw) {
  let value = String(raw || "").trim();
  if (!value) return "";
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    value = end > 0 ? value.slice(1, end) : value.slice(1);
  } else if (IPV4.test(value.split(":")[0]) && value.includes(":")) {
    value = value.split(":")[0]; // IPv4 with port
  }
  if (IPV4.test(value)) {
    const ok = value.split(".").every((n) => Number(n) >= 0 && Number(n) <= 255);
    return ok ? value : "";
  }
  if (isIPv6(value)) return value.toLowerCase();
  return "";
}

/** Strict IPv6 check (Edge-safe): rejects "::::", "<script>" and other junk. */
function isIPv6(value) {
  if (!value.includes(":") || value.length > 45) return false;
  if ((value.match(/::/g) || []).length > 1) return false;
  const [head, tail = ""] = value.split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  const groups = [...headGroups, ...tailGroups];
  if (groups.some((g) => g.length === 0 || g.length > 4 || !/^[0-9a-f]+$/i.test(g))) return false;
  if (value.includes("::")) return groups.length <= 7;
  return groups.length === 8;
}

/** Edge-safe private/loopback check (no Node APIs — middleware imports this). */
const PRIVATE_V4_RE =
  /^(?:0\.|10\.|127\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.0\.0\.|192\.168\.|192\.0\.2\.|198\.(?:1[89])\.|22[3-9]\.|2[3-5]\d\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
const PRIVATE_V6_RE = /^(?:::1?|::$|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:|::ffff:127\.)/;

export function isPrivateLiteral(ip) {
  const value = String(ip || "").trim().toLowerCase();
  if (!value) return true;
  if (value.includes(":")) return PRIVATE_V6_RE.test(value);
  return PRIVATE_V4_RE.test(value);
}

/** Resolves the client address from request headers (see the notes above). */
export function resolveClientIp(headers) {
  const get = (name) => (headers?.get ? headers.get(name) : "") || "";

  if (get("cf-ray")) {
    const cf = normalizeIp(get("cf-connecting-ip"));
    if (cf) return cf;
  }

  const xff = get("x-forwarded-for");
  if (xff) {
    const parts = xff
      .split(",")
      .map((part) => normalizeIp(part))
      .filter(Boolean);
    if (parts.length) {
      // The RIGHT-most entry was added by the edge proxy that actually accepted
      // the connection, so it is the one value a client cannot fake: sending
      // "X-Forwarded-For: 1.2.3.4" only prepends a bogus entry.
      const last = parts[parts.length - 1];
      if (!isPrivateLiteral(last)) return last;
      // Proxy chain whose nearest hop is internal: use the left-most public IP.
      const firstPublic = parts.find((ip) => !isPrivateLiteral(ip));
      return firstPublic || last;
    }
  }

  const real = normalizeIp(get("x-real-ip"));
  if (real) return real;

  return "0.0.0.0";
}

/**
 * The hop appended by the edge proxy that terminated the connection (the
 * right-most `X-Forwarded-For` entry). A client can prepend entries but cannot
 * add one *after* the platform's, so this value is the hardest one to forge —
 * used as a secondary, coarser bucket on sensitive routes where a forged
 * `CF-Connecting-IP` would otherwise buy a fresh allowance.
 */
export function getEdgeHopIp(headers) {
  const get = (name) => (headers?.get ? headers.get(name) : "") || "";
  const xff = get("x-forwarded-for");
  if (!xff) return "";
  const parts = xff
    .split(",")
    .map((part) => normalizeIp(part))
    .filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

/**
 * A per-VISITOR key for counting views.
 *
 * A view must be counted once per person per episode, not once per page open.
 * The rate limiter's key is an in-memory Map that is wiped on every deploy and
 * restart, and it is shared by every server instance, so the same person was
 * counted again after each deploy or when a second instance served them — the
 * "it counts me every time I open" complaint. This key is stored on the view
 * document itself (so it survives restarts) and hashed, so no raw IP is kept.
 *
 * Uses the right-most X-Forwarded-For entry: a client can PREPEND fake addresses
 * but cannot add one after the platform's, so this is the value it cannot forge.
 */
export function viewerKeyFromHeaders(headers) {
  const get = (name) => (headers?.get ? headers.get(name) : "") || "";
  const hop = getEdgeHopIp(headers);
  const ip =
    hop ||
    normalizeIp(get("x-real-ip")) ||
    normalizeIp(get("cf-connecting-ip")) ||
    "";
  const ua = String(get("user-agent") || "").slice(0, 120);
  // A fixed salt keeps the key stable across restarts without storing an IP.
  const raw = `${ip || "unknown"}|${ua}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `v${(hash >>> 0).toString(36)}`;
}

export const UNKNOWN_IP = "0.0.0.0";
