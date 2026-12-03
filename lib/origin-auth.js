/**
 * Optional Cloudflare → origin authentication.
 *
 * The Koyeb deployment always has a public `*.koyeb.app` hostname in front of
 * the app, so a client that knows that hostname can reach the origin without
 * Cloudflare and forge `CF-Ray` / `CF-Connecting-IP`. A Cloudflare **Request
 * Header Transform Rule** can overwrite a private header on every request that
 * goes through the edge (`Set static` replaces any client-supplied value), so
 * the presence of the exact secret proves the request came through Cloudflare.
 *
 * When `ORIGIN_AUTH_SECRET` is set the edge (middleware) rejects every request
 * that does not carry the matching header. When it is not set the app behaves
 * exactly as before, so this is opt-in and cannot lock anyone out by accident.
 *
 * Edge-safe: no Node built-ins (middleware imports this).
 */

export const ORIGIN_AUTH_HEADER = "x-origin-auth";

/**
 * Paths that must stay reachable for platform health checks (Koyeb probes the
 * container directly, without going through Cloudflare). They reveal nothing
 * beyond "the process is up".
 */
const HEALTH_PATHS = ["/api/health"];

export function getOriginAuthSecret() {
  const value =
    typeof process !== "undefined" && process.env ? process.env.ORIGIN_AUTH_SECRET || "" : "";
  return String(value).trim();
}

export function isOriginAuthEnabled(secret = getOriginAuthSecret()) {
  return secret.length > 0;
}

export function isOriginAuthExempt(pathname) {
  const path = String(pathname || "");
  return HEALTH_PATHS.some((health) => path === health || path.startsWith(`${health}/`));
}

/** Length-independent comparison; never throws, never logs the value. */
export function constantTimeEqual(a, b) {
  const left = String(a ?? "");
  const right = String(b ?? "");
  if (left.length !== right.length || left.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * True when the request carries the shared origin secret.
 * A disabled gate (`secret` empty) always passes.
 */
export function hasValidOriginAuth(headers, secret = getOriginAuthSecret()) {
  if (!isOriginAuthEnabled(secret)) return true;
  const provided = (headers?.get ? headers.get(ORIGIN_AUTH_HEADER) : "") || "";
  return constantTimeEqual(provided, secret);
}
