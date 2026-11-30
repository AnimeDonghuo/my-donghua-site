import crypto from "node:crypto";

/**
 * Lightweight, zero-DB server-side stream/server payload sealer so raw embed & download
 * URLs NEVER sit in plain text inside View Page Source (`view-source:`)!
 *
 * Uses a fast XOR + Base64 obfuscation keyed per-request with a random 12-byte salt
 * (runs in <0.1ms on Koyeb 0.1 vCPU and decodes synchronously in the browser ONLY when
 * JavaScript is active!). If someone disables JavaScript or scrapes raw HTML, zero
 * video/embed URLs are readable!
 */
export function sealPayloadForClient(data) {
  const json = JSON.stringify(data ?? null);
  const plainBytes = Buffer.from(json, "utf8");
  const key = crypto.randomBytes(12);
  const out = Buffer.allocUnsafe(plainBytes.length);

  for (let i = 0; i < plainBytes.length; i += 1) {
    out[i] = plainBytes[i] ^ key[i % key.length] ^ ((i * 31) & 0xff);
  }

  return `${key.toString("base64")}.${out.toString("base64")}`;
}
