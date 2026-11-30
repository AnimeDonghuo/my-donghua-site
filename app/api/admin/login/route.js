import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createToken } from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const runtime = "nodejs";

export async function POST(request) {
  const ip = getClientIp(request);
  // Max 5 attempts per 15 minutes per IP
  const rate = checkRateLimit(`login_attempt:${ip}`, 5, 15 * 60 * 1000);
  if (!rate.allowed) {
    console.warn(`[SECURITY] Login rate limit exceeded from ${ip}`);
    return NextResponse.json(
      { error: `Too many failed attempts. Try again in ${rate.resetInSeconds} seconds.` },
      { status: 429 }
    );
  }

  try {
    const { password } = await request.json();
    const expected = process.env.ADMIN_PASSWORD || "";

    if (!expected) {
      console.error("[SECURITY] ADMIN_PASSWORD environment variable is not configured.");
      return NextResponse.json(
        { error: "Admin login is not configured on this server." },
        { status: 500 }
      );
    }

    const a = Buffer.from(String(password || ""));
    const b = Buffer.from(expected);
    const valid = expected.length > 0 && a.length === b.length && timingSafeEqual(a, b);

    if (!valid) {
      console.warn(`[SECURITY] Failed admin login attempt from ${ip}`);
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }

    const token = await createToken({ role: "admin", ip });
    const response = NextResponse.json({ ok: true, message: "Logged in successfully" });

    response.cookies.set("admin_token", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 43200, // 12 hours
    });

    return response;
  } catch (e) {
    console.error("[SECURITY] Admin login error:", e?.message || e);
    return NextResponse.json({ error: "Login failed. Please try again." }, { status: 500 });
  }
}
