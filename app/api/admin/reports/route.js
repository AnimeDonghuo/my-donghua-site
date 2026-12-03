import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Report from "@/models/Report";
import { publicError } from "@/lib/public-data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/reports?status=open|fixed|dismissed|all&limit=100
 * -> { ok, reports: [...], counts: { open, fixed, dismissed, total } }
 *
 * PATCH /api/admin/reports  { id, status?: "open"|"fixed"|"dismissed", adminNote? }
 * DELETE /api/admin/reports?id=<id>   (or ?status=open to clear all open)
 */
export async function GET(request) {
  try {
    if (!(await isAdmin(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const status = String(searchParams.get("status") || "open").toLowerCase();
    const limit = Math.min(Math.max(Number(searchParams.get("limit")) || 100, 1), 300);

    const conn = await connectDB();
    if (!conn) {
      return NextResponse.json({
        ok: true,
        reports: [],
        counts: { open: 0, fixed: 0, dismissed: 0, total: 0 },
        warning: "Database not configured",
      });
    }

    const query = ["open", "fixed", "dismissed"].includes(status) ? { status } : {};

    const [rows, open, fixed, dismissed, total] = await Promise.all([
      Report.find(query).sort({ createdAt: -1 }).limit(limit).lean(),
      Report.countDocuments({ status: "open" }),
      Report.countDocuments({ status: "fixed" }),
      Report.countDocuments({ status: "dismissed" }),
      Report.countDocuments({}),
    ]);

    return NextResponse.json({
      ok: true,
      reports: rows.map((r) => ({ ...r, _id: String(r._id), ipHash: undefined })),
      counts: { open, fixed, dismissed, total },
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, reports: [], error: publicError(e, "Could not load reports") },
      { status: 500 }
    );
  }
}

export async function PATCH(request) {
  try {
    if (!(await isAdmin(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const body = await request.json().catch(() => ({}));
    const id = String(body.id || "").trim();
    const status = String(body.status || "").trim().toLowerCase();
    if (!id) return NextResponse.json({ error: "Missing report id" }, { status: 400 });
    if (status && !["open", "fixed", "dismissed"].includes(status)) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }

    const conn = await connectDB();
    if (!conn) return NextResponse.json({ error: "Database not configured" }, { status: 503 });

    const patch = {};
    if (status) {
      patch.status = status;
      patch.handledAt = status === "open" ? null : new Date();
    }
    if (typeof body.adminNote === "string") patch.adminNote = body.adminNote.slice(0, 500);

    const updated = await Report.findByIdAndUpdate(id, patch, { new: true }).lean();
    if (!updated) return NextResponse.json({ error: "Report not found" }, { status: 404 });

    return NextResponse.json({ ok: true, report: { ...updated, _id: String(updated._id) } });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: publicError(e, "Could not update the report") },
      { status: 500 }
    );
  }
}

export async function DELETE(request) {
  try {
    if (!(await isAdmin(request))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const id = String(searchParams.get("id") || "").trim();
    const clear = String(searchParams.get("status") || "").toLowerCase();

    const conn = await connectDB();
    if (!conn) return NextResponse.json({ error: "Database not configured" }, { status: 503 });

    if (id) {
      await Report.findByIdAndDelete(id);
      return NextResponse.json({ ok: true, deleted: 1 });
    }
    if (["fixed", "dismissed"].includes(clear)) {
      const res = await Report.deleteMany({ status: clear });
      return NextResponse.json({ ok: true, deleted: res.deletedCount || 0 });
    }
    return NextResponse.json({ error: "Missing report id" }, { status: 400 });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: publicError(e, "Could not delete the report") },
      { status: 500 }
    );
  }
}
