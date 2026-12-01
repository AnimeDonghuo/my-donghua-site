import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Outbound-request safety (SSRF defence for the streaming proxy paths).
 *
 * The player routes already restrict *initial* targets to a host allowlist
 * (Dailymotion / OK.ru CDNs) and to proxies saved in our own pool. What was
 * still open were the two things an allowlisted host or an approved proxy can
 * do:
 *   1. answer with a redirect to `http://169.254.169.254/…` or `http://10.0.0.5`
 *   2. resolve to an internal address (DNS rebinding)
 * `assertPublicTarget()` blocks both, and `safeFollowFetch()` validates every
 * redirect hop instead of letting fetch follow it blindly.
 */

const PRIVATE_V4 = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(?:1[6-9]|2\d|3[01])\./,
  /^192\.0\.0\./,
  /^192\.168\./,
  /^192\.0\.2\./,
  /^198\.(?:1[89])\./,
  /^22[3-9]\./,
  /^23\d\./,
  /^24\d\./,
  /^25[0-5]\./,
  /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // CGNAT
];

const PRIVATE_V6 = [/^::1?$/, /^::$/, /^f[cd][0-9a-f]{2}:/, /^fe[89ab][0-9a-f]:/, /^::ffff:127\./];

export function isPrivateAddress(raw) {
  const ip = String(raw || "").trim().toLowerCase();
  if (!ip) return true;
  if (isIP(ip) === 4) return PRIVATE_V4.some((re) => re.test(ip));
  if (isIP(ip) === 6) return PRIVATE_V6.some((re) => re.test(ip));
  return true;
}

const INTERNAL_HOST_RE =
  /^(?:localhost|localhost\.[\w.-]+|[\w-]+\.local|[\w-]+\.internal|[\w-]+\.lan|[\w-]+\.home\.arpa|metadata|metadata\.google\.internal|instance-data|[\w-]+\.ec2\.internal)$/i;

const dnsCache = new Map(); // host -> { at, public }
const DNS_TTL_MS = 5 * 60 * 1000;
const DNS_MAX = 300;

async function hostResolvesPublic(hostname) {
  const cached = dnsCache.get(hostname);
  if (cached && Date.now() - cached.at < DNS_TTL_MS) return cached.public;
  let isPublic = false;
  try {
    const records = await lookup(hostname, { all: true });
    isPublic = records.length > 0 && records.every((r) => !isPrivateAddress(r.address));
  } catch {
    isPublic = false;
  }
  if (dnsCache.size >= DNS_MAX) dnsCache.clear();
  dnsCache.set(hostname, { at: Date.now(), public: isPublic });
  return isPublic;
}

/** Throws unless the URL is http(s) and points at a public address. */
export async function assertPublicTarget(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    throw new Error("Blocked: invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Blocked: unsupported protocol");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) throw new Error("Blocked: missing host");
  if (INTERNAL_HOST_RE.test(host)) throw new Error("Blocked: internal host");
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new Error("Blocked: private address");
    return url;
  }
  if (!(await hostResolvesPublic(host))) throw new Error("Blocked: host does not resolve to a public address");
  return url;
}

/** Synchronous best-effort check for literal-IP / localhost proxy URLs. */
export function looksInternalUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl));
    // Only http(s) proxies are ever usable; anything else counts as unsafe.
    if (url.protocol !== "http:" && url.protocol !== "https:") return true;
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!host) return true;
    if (INTERNAL_HOST_RE.test(host)) return true;
    if (isIP(host) && isPrivateAddress(host)) return true;
    return false;
  } catch {
    return true;
  }
}

/**
 * `fetch` with manual redirect handling: every hop is re-validated, so a 302 to
 * an internal address is refused instead of quietly followed by undici.
 */
export async function safeFollowFetch(url, options = {}, maxHops = 3) {
  let current;
  try {
    current = new URL(String(url));
  } catch {
    return null;
  }
  for (let hop = 0; hop <= maxHops; hop += 1) {
    const res = await fetch(current, { ...options, redirect: "manual" });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      try {
        await res.body?.cancel?.();
      } catch {}
      let next;
      try {
        next = new URL(location, current);
      } catch {
        return null;
      }
      try {
        await assertPublicTarget(next.toString());
      } catch {
        return null; // redirect to a private / bogus target -> refuse
      }
      current = next;
      continue;
    }
    return res;
  }
  return null;
}
