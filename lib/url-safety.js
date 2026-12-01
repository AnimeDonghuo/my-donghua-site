import { lookup as dnsLookupCb } from "node:dns";
import { isIP } from "node:net";
import { Agent, buildConnector } from "undici";

/**
 * Outbound-request safety (SSRF defence for the streaming proxy paths).
 *
 * Three layers:
 *   1. `assertPublicTarget()` — scheme/host/address classification, including
 *      every legacy IPv4 spelling (`2130706433`, `0x7f000001`, `0177.0.0.1`,
 *      `127.1`) and IPv4-mapped IPv6 (`::ffff:127.0.0.1`, `::ffff:7f00:1`).
 *   2. A **pinned DNS resolver** in the undici Agent used for these fetches: the
 *      address that was validated is the address that is dialled, so a TOCTOU /
 *      DNS-rebinding flip between check and connect cannot happen (the resolver
 *      itself rejects private answers, connection fails closed).
 *   3. `safeFollowFetch()` — redirects are not followed by undici; every hop is
 *      re-validated (and re-pinned) by layers 1 + 2.
 */

/* ------------------------------------------------------------------ */
/* Address classification                                             */
/* ------------------------------------------------------------------ */

const V4_RESERVED = [
  /^0\./,
  /^10\./,
  /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // CGNAT 100.64/10
  /^127\./,
  /^169\.254\./, // link-local + cloud metadata
  /^172\.(?:1[6-9]|2\d|3[01])\./,
  /^192\.0\.0\./,
  /^192\.0\.2\./, // TEST-NET-1
  /^192\.88\.99\./,
  /^192\.168\./,
  /^198\.(?:1[89])\./, // benchmarking
  /^198\.51\.100\./, // TEST-NET-2
  /^203\.0\.113\./, // TEST-NET-3
  /^22[4-9]\./, // multicast 224/4
  /^2[3-5]\d\./, // multicast tail + reserved 240/4
];

export function isPrivateV4(ip) {
  return !ip || V4_RESERVED.some((re) => re.test(ip));
}

const V6_RESERVED = [
  /^::$/, // unspecified
  /^::1$/, // loopback
  /^f[cd][0-9a-f]{2}:/, // unique-local fc00::/7
  /^fe[89ab][0-9a-f]:/, // link-local fe80::/10
  /^ff[0-9a-f]{2}:/, // multicast ff00::/8
  /^2001:db8:/, // documentation
  /^2001::$/,
  /^100::/,
  /^64:ff9b:/, // NAT64 (checked deeper below)
];

/** 0x7f000001 / 2130706433 / 0177.0.0.1 / 127.1 -> "127.0.0.1" (inet_aton rules). */
export function parseLegacyIpv4(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (!value) return "";

  const toNum = (part) => {
    if (/^0x[0-9a-f]+$/.test(part)) return Number.parseInt(part.slice(2), 16);
    if (/^0[0-7]+$/.test(part)) return Number.parseInt(part.slice(1), 8);
    if (/^\d+$/.test(part)) return Number.parseInt(part, 10);
    return NaN;
  };

  if (/^(?:0x[0-9a-f]+|\d+)$/.test(value)) {
    const n = toNum(value);
    if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) return "";
    return [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join(".");
  }

  const parts = value.split(".");
  if (parts.length > 4) return "";
  const nums = parts.map(toNum);
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return "";
  if (nums.length === 1) return parseLegacyIpv4(String(nums[0]));
  // The last group fills the remaining bytes (e.g. 127.1 -> 127.0.0.1).
  const head = nums.slice(0, -1);
  const tail = nums[nums.length - 1];
  const headBytes = 4 - (head.length + 1);
  if (head.some((n) => n > 255)) return "";
  const tailLimit = 2 ** (8 * (4 - head.length)) - 1;
  if (tail > tailLimit) return "";
  const bytes = [...head];
  for (let i = 0; i < 4 - head.length - 1; i += 1) bytes.push((tail >>> (8 * (3 - head.length - i))) & 255);
  bytes.push(tail & 255);
  if (headBytes < 0) return "";
  return bytes.slice(0, 4).join(".");
}

/** Expands an IPv6 string to its 8 numeric groups ("" when unparsable). */
function expandV6(raw) {
  let value = String(raw || "").trim().toLowerCase().split("%")[0];
  if (!value.includes(":")) return null;
  if ((value.match(/::/g) || []).length > 1) return null;

  // Embedded dotted IPv4 tail (::ffff:127.0.0.1)
  let tailGroups = [];
  const lastColon = value.lastIndexOf(":");
  const maybeV4 = value.slice(lastColon + 1);
  if (maybeV4.includes(".")) {
    const v4 = parseLegacyIpv4(maybeV4);
    if (!v4) return null;
    const [a, b, c, d] = v4.split(".").map(Number);
    tailGroups = [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
    value = value.slice(0, lastColon + 1);
    if (value.endsWith("::")) value = value.slice(0, -1);
  }

  const [headRaw, tailRaw] = value.split("::");
  const head = headRaw ? headRaw.split(":").filter(Boolean) : [];
  const tail = (tailRaw ? tailRaw.split(":").filter(Boolean) : []).concat(tailGroups);
  const groups = [...head, ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  if (value.includes("::")) {
    const fill = 8 - groups.length;
    if (fill < 1) return null;
    const headLen = head.length;
    return [...head, ...Array(fill).fill("0"), ...tail].map((g) => Number.parseInt(g, 16));
  }
  if (groups.length !== 8) return null;
  return groups.map((g) => Number.parseInt(g, 16));
}

export function isPrivateV6(raw) {
  const value = String(raw || "").trim().toLowerCase().split("%")[0];
  if (V6_RESERVED.some((re) => re.test(value))) return true;
  const groups = expandV6(value);
  if (!groups) return true; // unparsable -> treat as unsafe
  // IPv4-mapped ::ffff:a.b.c.d  and IPv4-compatible ::a.b.c.d
  const mapped =
    groups.slice(0, 5).every((g) => g === 0) &&
    (groups[5] === 0xffff || groups[5] === 0);
  if (mapped) {
    const v4 = [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
    return isPrivateV4(v4);
  }
  // NAT64 64:ff9b::/96 embeds an IPv4 in the last 32 bits.
  if (groups[0] === 0x64 && groups[1] === 0xff9b) {
    const v4 = [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
    return isPrivateV4(v4);
  }
  // 6to4 2002::/16 embeds the IPv4 in groups 1-2.
  if (groups[0] === 0x2002) {
    const v4 = [groups[1] >> 8, groups[1] & 255, groups[2] >> 8, groups[2] & 255].join(".");
    return isPrivateV4(v4);
  }
  return false;
}

/** True when the address is private / loopback / link-local / multicast / reserved. */
export function isPrivateAddress(raw) {
  const ip = String(raw || "").trim().toLowerCase().split("%")[0];
  if (!ip) return true;
  const version = isIP(ip);
  if (version === 4) return isPrivateV4(ip);
  if (version === 6) return isPrivateV6(ip);
  const legacy = parseLegacyIpv4(ip);
  if (legacy) return isPrivateV4(legacy);
  return true; // not an address at all -> unsafe
}

const INTERNAL_HOST_RE =
  /^(?:localhost|localhost\.[\w.-]+|[\w-]+\.local|[\w-]+\.internal|[\w-]+\.lan|[\w-]+\.home\.arpa|metadata|metadata\.google\.internal|instance-data|[\w-]+\.ec2\.internal)$/i;

/* ------------------------------------------------------------------ */
/* Pinned, validating DNS resolver (kills TOCTOU / DNS rebinding)      */
/* ------------------------------------------------------------------ */

function lookupAll(hostname, callback) {
  dnsLookupCb(hostname, { all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [];
    const safe = list.filter((a) => a && a.address && !isPrivateAddress(a.address));
    if (safe.length === 0) {
      return callback(new Error("Blocked: host does not resolve to a public address"));
    }
    // Prefer IPv4 (cheaper on the free tier) but keep everything usable.
    safe.sort((a, b) => (a.family === 4 ? -1 : 1) - (b.family === 4 ? -1 : 1));
    callback(null, safe);
  });
}

/**
 * `lookup` implementation (Node `net` signature) that only ever returns public
 * addresses — used for every SSRf-guarded connection, including the connection
 * to an admin-configured pool proxy. Node calls it on every new socket, so
 * reconnects after keep-alive expiry are re-validated automatically.
 */
export function pinnedLookup(hostname, options, callback) {
  lookupAll(hostname, (err, addresses) => {
    if (err) return callback(err);
    if (options && typeof options === "object" && options.all) return callback(null, addresses);
    const first = addresses[0];
    return callback(null, first.address, first.family);
  });
}

/** The address that is validated here is exactly the address that gets dialled. */
export const pinnedDnsAgent = new Agent({ connect: { lookup: pinnedLookup } });

/**
 * Builds a connect function (undici connector) that resolves through
 * `pinnedLookup` **and** verifies the peer address of the socket that actually
 * came up. The second check matters because Node never calls `lookup` for a
 * literal IP, and a resolver could still hand back something unexpected; the
 * socket is destroyed and the connect fails instead. Node builds a fresh socket
 * through this connector on every (re)connect, so keep-alive expiry is
 * re-validated too.
 */
export function createPinnedConnector(options = {}) {
  const base = buildConnector({ ...options, lookup: pinnedLookup });
  return function pinnedConnect(connectOpts, callback) {
    base(connectOpts, (err, socket) => {
      if (err) return callback(err);
      const remote = String(socket?.remoteAddress || socket?.socket?.remoteAddress || "");
      if (!remote || isPrivateAddress(remote)) {
        try {
          socket?.destroy?.();
        } catch {}
        return callback(new Error("Blocked: connection resolved to a non-public address"));
      }
      return callback(null, socket);
    });
  };
}

/** Connector for the connection to an admin-configured pool proxy. */
export const pinnedProxyConnect = createPinnedConnector({ keepAlive: true, timeout: 10000 });

/* ------------------------------------------------------------------ */
/* URL checks                                                          */
/* ------------------------------------------------------------------ */

const hostResolveCache = new Map(); // host -> { at, public }
const HOST_CACHE_TTL_MS = 5 * 60 * 1000;
const HOST_CACHE_MAX = 300;

async function hostResolvesPublic(hostname) {
  const cached = hostResolveCache.get(hostname);
  if (cached && Date.now() - cached.at < HOST_CACHE_TTL_MS) return cached.public;
  const isPublic = await new Promise((resolve) => {
    lookupAll(hostname, (err, addresses) => resolve(!err && addresses.length > 0));
  });
  if (hostResolveCache.size >= HOST_CACHE_MAX) hostResolveCache.clear();
  hostResolveCache.set(hostname, { at: Date.now(), public: isPublic });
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

  // Literal address in any spelling (1.2.3.4, ::1, ::ffff:127.0.0.1, 2130706433,
  // 0x7f000001, 127.1 …).
  const asAddress = isIP(host) ? host : parseLegacyIpv4(host);
  if (asAddress) {
    if (isPrivateAddress(asAddress)) throw new Error("Blocked: private address");
    return url;
  }

  if (!(await hostResolvesPublic(host))) {
    throw new Error("Blocked: host does not resolve to a public address");
  }
  return url;
}

/** Synchronous best-effort check for literal-IP / localhost proxy URLs. */
export function looksInternalUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl));
    if (url.protocol !== "http:" && url.protocol !== "https:") return true;
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!host) return true;
    if (INTERNAL_HOST_RE.test(host)) return true;
    const asAddress = isIP(host) ? host : parseLegacyIpv4(host);
    if (asAddress && isPrivateAddress(asAddress)) return true;
    return false;
  } catch {
    return true;
  }
}

/**
 * `fetch` with manual redirect handling and a pinned resolver: every hop is
 * re-validated, and the connection is dialled to the exact address that passed
 * validation (no DNS flip between check and connect).
 */
export async function safeFollowFetch(url, options = {}, maxHops = 3) {
  let current;
  try {
    current = new URL(String(url));
  } catch {
    return null;
  }
  for (let hop = 0; hop <= maxHops; hop += 1) {
    // The first URL is validated too: `net.connect` never calls the lookup for a
    // literal IP, so the pinned resolver alone would not stop `http://127.0.0.1/`.
    try {
      await assertPublicTarget(current.toString());
    } catch {
      return null;
    }
    const res = await fetch(current, {
      ...options,
      redirect: "manual",
      dispatcher: options.dispatcher || pinnedDnsAgent,
    });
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
  return null; // redirect loop / too many hops
}
