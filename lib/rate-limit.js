/**
 * In-memory sliding window rate limiter
 */
const rateLimitMap = new Map();

// Periodic cleanup of stale buckets every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, record] of rateLimitMap.entries()) {
    if (now - record.windowStart > record.windowMs * 2) {
      rateLimitMap.delete(key);
    }
  }
}, 5 * 60 * 1000).unref();

/**
 * Checks if a given identifier exceeds limit within window
 * @param {string} key Identifier e.g. IP or IP+route
 * @param {number} limit Max allowed hits
 * @param {number} windowMs Window duration in milliseconds
 * @returns {{ allowed: boolean, remaining: number, resetInSeconds: number }}
 */
export function checkRateLimit(key, limit = 10, windowMs = 60 * 1000) {
  const now = Date.now();
  let record = rateLimitMap.get(key);

  if (!record || now - record.windowStart > windowMs) {
    if (!record && rateLimitMap.size >= 4000) {
      const oldestKey = rateLimitMap.keys().next().value;
      if (oldestKey) rateLimitMap.delete(oldestKey);
    }
    record = {
      windowStart: now,
      windowMs,
      count: 1,
    };
    rateLimitMap.set(key, record);
    return {
      allowed: true,
      remaining: limit - 1,
      resetInSeconds: Math.ceil(windowMs / 1000),
    };
  }

  if (record.count >= limit) {
    const resetInSeconds = Math.ceil((record.windowStart + windowMs - now) / 1000);
    return {
      allowed: false,
      remaining: 0,
      resetInSeconds: Math.max(1, resetInSeconds),
    };
  }

  record.count += 1;
  return {
    allowed: true,
    remaining: limit - record.count,
    resetInSeconds: Math.ceil((record.windowStart + windowMs - now) / 1000),
  };
}

export function getClientIp(request) {
  // Cloudflare (front proxy) reports the true client address here.
  const cf = request.headers.get("cf-connecting-ip");
  if (cf && cf.trim()) return cf.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "127.0.0.1";
}
