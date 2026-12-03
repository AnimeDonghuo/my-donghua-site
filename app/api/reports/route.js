import { NextResponse } from "next/server";
import crypto from "crypto";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import Report from "@/models/Report";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { publicError } from "@/lib/public-data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_MESSAGE = 600;

// Local dev fallback when MongoDB is not configured
const memoryReports = [];

const hashIp = (ip) =>
  crypto.createHash("sha256").update(String(ip || "") + "::donghua-report").digest("hex").slice(0, 32);

/**
 * POST /api/reports
 * Public: a visitor reports a broken / wrong stream from the player.
 * Body: { seriesSlug, title?, episodeNumber?, reason, message?, serverName?, pageUrl? }
 *
 * The report is stored and immediately visible in Admin -> 🚩 Reports.
 * Always answers 200-ish so a bot probing the endpoint learns nothing.
 */
export async function POST(request) {
  try {
    const ip = getClientIp(request);
    const rate = checkRateLimit(`report:${ip}`, 6, 10 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Too many reports — please try again in ${rate.resetInSeconds}s.` },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const seriesSlug = String(body.seriesSlug || body.slug || "").trim().toLowerCase().slice(0, 160);
    const reason = String(body.reason || "").trim().slice(0, 140);
    const message = String(body.message || "").trim().slice(0, MAX_MESSAGE);
    const serverName = String(body.serverName || "").trim().slice(0, 80);
    const pageUrl = String(body.pageUrl || "").trim().slice(0, 300);
    const rawEp = body.episodeNumber;
    const episodeNumber =
      rawEp === null || rawEp === undefined || rawEp === "" ? null : Number(rawEp) || null;

    if (!seriesSlug) {
      return NextResponse.json({ error: "Missing episode target." }, { status: 400 });
    }
    if (!reason && !message) {
      return NextResponse.json({ error: "Please choose what is wrong." }, { status: 400 });
    }

    const ipHash = hashIp(ip);
    const userAgent = String(request.headers.get("user-agent") || "").slice(0, 300);

    // Resolve the real title server-side so the admin always sees something useful.
    let seriesTitle = String(body.title || "").trim().slice(0, 160);
    let contentType = "series";

    const conn = await connectDB();

    if (conn) {
      const doc = await Series.findOne({ slug: seriesSlug }, { title: 1, contentType: 1 }).lean();
      if (doc) {
        seriesTitle = doc.title || seriesTitle;
        contentType = doc.contentType || "series";
      }
    }

    const payload = {
      seriesSlug,
      seriesTitle,
      episodeNumber,
      contentType,
      reason: reason || "Other issue",
      message,
      serverName,
      pageUrl,
      userAgent,
      ipHash,
      status: "open",
    };

    if (!conn) {
      memoryReports.unshift({
        ...payload,
        _id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
      });
      return NextResponse.json({ ok: true, message: "Report received. Thank you!" }, { status: 201 });
    }

    // Collapse obvious double-submits from the same visitor (same target + reason).
    const recent = await Report.findOne({
      seriesSlug,
      episodeNumber,
      reason: payload.reason,
      ipHash,
      createdAt: { $gte: new Date(Date.now() - 10 * 60 * 1000) },
    }).lean();

    if (recent) {
      return NextResponse.json(
        { ok: true, duplicate: true, message: "We already got this report — it is being checked." },
        { status: 200 }
      );
    }

    await Report.create(payload);
    return NextResponse.json({ ok: true, message: "Report received. Thank you!" }, { status: 201 });
  } catch (e) {
    return NextResponse.json(
      { error: publicError(e, "Could not send the report right now.") },
      { status: 500 }
    );
  }
}
