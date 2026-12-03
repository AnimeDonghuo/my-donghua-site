import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createToken } from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { getEdgeHopIp } from "@/lib/client-ip";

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

  // Second, coarser bucket: caps a distributed attempt across many IPs too.
  const globalRate = checkRateLimit("login_attempt:global", 40, 15 * 60 * 1000);
  if (!globalRate.allowed) {
    return NextResponse.json(
      { error: `Too many login attempts right now. Try again in ${globalRate.resetInSeconds} seconds.` },
      { status: 429, headers: { "Cache-Control": "no-store" } }
    );
  }

  // Third bucket keyed on the edge-appended hop: rotating `CF-Connecting-IP`
  // (only possible when the origin is reached without Cloudflare) cannot mint a
  // fresh allowance here, because the client cannot append a hop after Koyeb's.
  const edgeIp = getEdgeHopIp(request.headers);
  if (edgeIp) {
    const edgeRate = checkRateLimit(`login_attempt:edge:${edgeIp}`, 15, 15 * 60 * 1000);
    if (!edgeRate.allowed) {
      console.warn("[SECURITY] Login edge-hop rate limit exceeded");
      return NextResponse.json(
        { error: `Too many login attempts right now. Try again in ${edgeRate.resetInSeconds} seconds.` },
        { status: 429, headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  try {
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      return NextResponse.json(
        { error: "Expected a JSON body." },
        { status: 415, headers: { "Cache-Control": "no-store" } }
      );
    }
    const raw = await request.text();
    if (raw.length > 4096) {
      return NextResponse.json(
        { error: "Request body too large." },
        { status: 413, headers: { "Cache-Control": "no-store" } }
      );
    }
    let parsedBody = {};
    try {
      parsedBody = JSON.parse(raw || "{}");
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const password = typeof parsedBody?.password === "string" ? parsedBody.password : "";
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
    const response = NextResponse.json(
      { ok: true, message: "Logged in successfully" },
      { headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" } }
    );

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
    return NextResponse.json(
      { error: "Login failed. Please try again." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
