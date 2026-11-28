import { SignJWT, jwtVerify } from "jose";
import { timingSafeEqual } from "node:crypto";
import { checkRateLimit, getClientIp } from "./rate-limit.js";

const secret = () => {
  const s = process.env.JWT_SECRET || (process.env.NODE_ENV === "production" ? "" : "anime_donghuo_development_jwt_secret_must_be_32_chars_long!");
  if (!s || s.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters long");
  }
  return new TextEncoder().encode(s);
};

export async function createToken(payload = { role: "admin" }) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("24h")
    .sign(secret());
}

export async function isAdmin(request) {
  try {
    // 1. Check HTTP-only cookie
    const token = request.cookies?.get?.("admin_token")?.value;
    if (token) {
      const { payload } = await jwtVerify(token, secret());
      if (payload.role === "admin") return true;
    }

    // 2. Check Authorization Bearer header
    const authHeader = request.headers?.get?.("authorization");
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const bearerToken = authHeader.substring(7).trim();
      const { payload } = await jwtVerify(bearerToken, secret());
      if (payload.role === "admin") return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Validates Private Publishing API request:
 * Requirements:
 * 1. Strong server-side API key authentication (PUBLISH_API_KEY)
 * 2. Required AYU phrase validation (header X-AYU-Phrase or body ayuPhrase / ayu)
 * 3. Rate limiting
 * 4. Authentication failure logging
 */
export async function validatePublishAuth(request, bodyData = {}) {
  const ip = getClientIp(request);
  const rate = checkRateLimit(`publish_api:${ip}`, 30, 60 * 1000); // 30 req/min

  if (!rate.allowed) {
    return {
      authorized: false,
      status: 429,
      error: `Too many publishing requests. Retry in ${rate.resetInSeconds} seconds.`,
    };
  }

  const expectedKey = process.env.PUBLISH_API_KEY;
  if (!expectedKey) {
    console.error(`[SECURITY] Private publishing API called from ${ip} but PUBLISH_API_KEY is not configured.`);
    return {
      authorized: false,
      status: 503,
      error: "Publishing API is disabled: PUBLISH_API_KEY is not configured on the server.",
    };
  }

  // Check API key from header X-API-Key or Authorization Bearer
  const providedKey =
    request.headers.get("x-api-key") ||
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
    bodyData?.apiKey;

  if (!providedKey) {
    console.warn(`[SECURITY FAIL] Publishing attempt without API key from ${ip}`);
    return {
      authorized: false,
      status: 401,
      error: "Missing API Key. Provide via X-API-Key header or Bearer token.",
    };
  }

  // Constant-time comparison for API key
  const bufExpected = Buffer.from(expectedKey);
  const bufProvided = Buffer.from(String(providedKey));
  const keyMatches =
    bufExpected.length === bufProvided.length &&
    timingSafeEqual(bufExpected, bufProvided);

  if (!keyMatches) {
    console.warn(`[SECURITY FAIL] Invalid API key attempt from ${ip}`);
    return {
      authorized: false,
      status: 403,
      error: "Invalid API key.",
    };
  }

  // Required AYU phrase validation
  const providedAyu =
    request.headers.get("x-ayu-phrase") ||
    request.headers.get("x-ayu") ||
    bodyData?.ayuPhrase ||
    bodyData?.ayu;

  if (!providedAyu || !String(providedAyu).includes("AYU")) {
    console.warn(`[SECURITY FAIL] API key valid but missing required AYU phrase from ${ip}`);
    return {
      authorized: false,
      status: 403,
      error: "Verification failed: required AYU security phrase missing or invalid.",
    };
  }

  return { authorized: true };
}
