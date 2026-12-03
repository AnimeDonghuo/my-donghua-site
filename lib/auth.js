import { SignJWT, jwtVerify } from "jose";
import { timingSafeEqual, randomBytes } from "node:crypto";
import { checkRateLimit, getClientIp } from "./rate-limit.js";
import { connectDB } from "./db.js";
import Setting from "../models/Setting.js";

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
      const { payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] });
      if (payload.role === "admin") return true;
    }

    // 2. Check Authorization Bearer header
    const authHeader = request.headers?.get?.("authorization");
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const bearerToken = authHeader.substring(7).trim();
      const { payload } = await jwtVerify(bearerToken, secret(), { algorithms: ["HS256"] });
      if (payload.role === "admin") return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Resolves the active Publishing API Key:
 * 1. Admin-managed key saved in MongoDB (`Setting` key `"publish_api_config"`)
 * 2. Fallback to `process.env.PUBLISH_API_KEY`
 * Also supports generating/rotating the key directly from the Admin Panel!
 */
export async function getActivePublishApiConfig() {
  let dbKey = "";
  let dbAyuPhrase = "AYU";
  try {
    await connectDB();
    const doc = await Setting.findOne({ key: "publish_api_config" }).lean();
    if (doc?.value?.apiKey) {
      dbKey = String(doc.value.apiKey).trim();
    }
    if (doc?.value?.ayuPhrase) {
      dbAyuPhrase = String(doc.value.ayuPhrase).trim() || "AYU";
    }
  } catch {
    // ignore DB errors and fall back to env
  }

  const envKey = String(process.env.PUBLISH_API_KEY || "").trim();
  const activeKey = dbKey || envKey;

  return {
    apiKey: activeKey,
    source: dbKey ? "admin_db" : envKey ? "env" : "none",
    ayuPhrase: dbAyuPhrase || "AYU",
    isConfigured: Boolean(activeKey),
  };
}

export function generateRandomPublishApiKey() {
  return `adk_${randomBytes(24).toString("hex")}`;
}

/**
 * Validates Private Publishing API request:
 * Requirements:
 * 1. Strong server-side API key authentication (Admin DB key or PUBLISH_API_KEY env)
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

  const { apiKey: expectedKey } = await getActivePublishApiConfig();
  if (!expectedKey) {
    console.error(`[SECURITY] Private publishing API called from ${ip} but no Publish API Key is configured.`);
    return {
      authorized: false,
      status: 503,
      error:
        "Publishing API is not configured yet. Open Admin Panel -> Settings -> Private Publishing API and click 'Generate API Key' (or set PUBLISH_API_KEY env var).",
    };
  }

  // Check API key from header X-API-Key, Authorization Bearer, or JSON body apiKey
  const providedKey =
    request.headers.get("x-api-key") ||
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
    bodyData?.apiKey;

  if (!providedKey) {
    console.warn(`[SECURITY FAIL] Publishing attempt without API key from ${ip}`);
    return {
      authorized: false,
      status: 401,
      error: "Missing API Key. Provide via X-API-Key header, Authorization: Bearer <KEY>, or JSON body 'apiKey'.",
    };
  }

  // Constant-time comparison for API key
  const bufExpected = Buffer.from(expectedKey);
  const bufProvided = Buffer.from(String(providedKey).trim());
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

  if (!providedAyu || !String(providedAyu).toUpperCase().includes("AYU")) {
    console.warn(`[SECURITY FAIL] API key valid but missing required AYU phrase from ${ip}`);
    return {
      authorized: false,
      status: 403,
      error: "Verification failed: required AYU security phrase missing. Pass header 'X-AYU-Phrase: AYU' or JSON field '\"ayuPhrase\": \"AYU\"'.",
    };
  }

  return { authorized: true };
}
