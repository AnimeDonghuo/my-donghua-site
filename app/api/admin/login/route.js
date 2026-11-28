import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createToken } from "@/lib/auth";
export const runtime = "nodejs";
export async function POST(request) {
  try {
    const {password} = await request.json();
    const expected = process.env.ADMIN_PASSWORD || "";
    const a = Buffer.from(String(password || ""));
    const b = Buffer.from(expected);
    const valid = expected.length > 0 && a.length === b.length && timingSafeEqual(a,b);
    if (!valid) return NextResponse.json({error:"Invalid password"},{status:401});
    const token = await createToken();
    const response = NextResponse.json({ok:true});
    response.cookies.set("admin_token", token, {httpOnly:true,secure:process.env.NODE_ENV==="production",sameSite:"lax",path:"/",maxAge:43200});
    return response;
  } catch (e) { return NextResponse.json({error:e.message || "Login failed"},{status:500}); }
}
