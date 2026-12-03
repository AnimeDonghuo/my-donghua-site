/**
 * Client-side decoder for `sealPayloadForClient` payloads.
 * Runs ONLY in active JavaScript runtime — raw HTML / `view-source:` / JS-disabled
 * browsers cannot read sealed player or download server URLs!
 */
export function unsealPayloadOnClient(sealed, fallback = []) {
  if (!sealed || typeof sealed !== "string" || !sealed.includes(".")) {
    return fallback;
  }

  // HARD RULE: never decode on the server. If this ran during SSR the real embed
  // URLs would be rendered straight into the HTML (which is exactly what
  // "View Page Source" / 1DM reads). Decryption is browser-only.
  if (typeof window === "undefined") return fallback;

  try {
    const [keyB64, dataB64] = sealed.split(".");
    if (!keyB64 || !dataB64) return fallback;

    const decodeB64 = (b64) => {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
      return arr;
    };

    const key = decodeB64(keyB64);
    const enc = decodeB64(dataB64);
    if (!key.length) return fallback;

    const plain = new Uint8Array(enc.length);
    for (let i = 0; i < enc.length; i += 1) {
      plain[i] = enc[i] ^ key[i % key.length] ^ ((i * 31) & 0xff);
    }

    const decodedStr = new TextDecoder("utf-8").decode(plain);
    return JSON.parse(decodedStr);
  } catch {
    return fallback;
  }
}
