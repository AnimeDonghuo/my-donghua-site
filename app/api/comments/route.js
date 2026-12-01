import { NextResponse } from "next/server";
import { publicError } from "@/lib/public-data";
import { connectDB } from "@/lib/db";
import Comment from "@/models/Comment";
import { isAdmin } from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const runtime = "nodejs";

// In-memory fallback store only when MongoDB is not configured in local dev
const memoryComments = [];

/**
 * GET /api/comments?slug=<slug>&ep=<number>
 * Or (admin only): GET /api/comments?all=1
 * Returns public comments for an episode PLUS `isAdmin` boolean so ONLY the logged-in
 * admin sees Delete / Remove controls in the UI.
 */
export async function GET(request) {
  try {
    const adminAuth = await isAdmin(request);
    const { searchParams } = new URL(request.url);
    const all = searchParams.get("all") === "1";
    const slug = String(searchParams.get("slug") || "").trim().toLowerCase();
    const ep = Number(searchParams.get("ep") || 0);

    const conn = await connectDB();

    if (all) {
      if (!adminAuth) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (!conn) {
        return NextResponse.json(
          { comments: [...memoryComments].reverse(), isAdmin: true },
          { headers: { "Cache-Control": "private, no-store" } }
        );
      }
      const rows = await Comment.find()
        .sort({ createdAt: -1 })
        .limit(150)
        .lean();
      return NextResponse.json(
        { comments: rows.map((c) => ({ ...c, _id: String(c._id) })), isAdmin: true },
        { headers: { "Cache-Control": "private, no-store" } }
      );
    }

    if (!slug || !ep) {
      return NextResponse.json({ error: "slug and ep are required" }, { status: 400 });
    }

    if (!conn) {
      const filtered = memoryComments
        .filter((c) => c.seriesSlug === slug && Number(c.episodeNumber) === ep)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return NextResponse.json({ comments: filtered, isAdmin: adminAuth });
    }

    const rows = await Comment.find({ seriesSlug: slug, episodeNumber: ep })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    return NextResponse.json({
      comments: rows.map((c) => ({ ...c, _id: String(c._id) })),
      isAdmin: adminAuth,
    });
  } catch (e) {
    return NextResponse.json({ comments: [], isAdmin: false, error: publicError(e, "Could not load comments") }, { status: 500 });
  }
}

/**
 * POST /api/comments
 * Public endpoint: any visitor can post a comment on an episode.
 * Body: { seriesSlug, seriesTitle, episodeNumber, authorName, message }
 */
export async function POST(request) {
  try {
    const ip = getClientIp(request);
    // Max 8 comments per minute per IP to prevent spam bots
    const rate = checkRateLimit(`post_comment:${ip}`, 8, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Please wait ${rate.resetInSeconds}s before posting another comment.` },
        { status: 429 }
      );
    }

    const adminAuth = await isAdmin(request);
    const body = await request.json().catch(() => ({}));
    const seriesSlug = String(body.seriesSlug || "").trim().toLowerCase();
    const seriesTitle = String(body.seriesTitle || "").trim().slice(0, 120);
    const episodeNumber = Number(body.episodeNumber || 0);
    let authorName = String(body.authorName || "").trim().slice(0, 40);
    const message = String(body.message || "").trim().slice(0, 1000);

    if (!seriesSlug || !episodeNumber) {
      return NextResponse.json({ error: "Episode target is required." }, { status: 400 });
    }
    if (!message || message.length < 1) {
      return NextResponse.json({ error: "Please write a comment before posting." }, { status: 400 });
    }

    if (!authorName) {
      authorName = adminAuth ? "Admin" : "Donghua Fan";
    } else if (!adminAuth && /^admin$/i.test(authorName)) {
      // Prevent regular visitors from impersonating "Admin"
      authorName = "Donghua Fan";
    }

    const conn = await connectDB();
    if (!conn) {
      const item = {
        _id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        seriesSlug,
        seriesTitle,
        episodeNumber,
        authorName,
        message,
        isAdminAuthor: adminAuth,
        createdAt: new Date().toISOString(),
      };
      memoryComments.push(item);
      return NextResponse.json({ ok: true, comment: item }, { status: 201 });
    }

    const created = await Comment.create({
      seriesSlug,
      seriesTitle,
      episodeNumber,
      authorName,
      message,
      isAdminAuthor: adminAuth,
    });

    const plain = created.toObject();
    plain._id = String(plain._id);

    return NextResponse.json({ ok: true, comment: plain }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: publicError(e, "Failed to post comment") }, { status: 500 });
  }
}

/**
 * DELETE /api/comments
 * STRICTLY ADMIN ONLY (`isAdmin(request)`). Regular visitors cannot delete any comment.
 * Body or query: { commentId } / ?id=<commentId>
 */
export async function DELETE(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json(
      { error: "Unauthorized: only the site admin can delete comments." },
      { status: 403 }
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    let commentId = searchParams.get("id") || "";
    if (!commentId) {
      const body = await request.json().catch(() => ({}));
      commentId = String(body.commentId || body.id || "").trim();
    }

    if (!commentId) {
      return NextResponse.json({ error: "commentId is required" }, { status: 400 });
    }

    const conn = await connectDB();
    if (!conn) {
      const idx = memoryComments.findIndex((c) => c._id === commentId);
      if (idx >= 0) memoryComments.splice(idx, 1);
      return NextResponse.json({ ok: true, deletedId: commentId });
    }

    await Comment.findByIdAndDelete(commentId);
    return NextResponse.json({ ok: true, deletedId: commentId });
  } catch (e) {
    return NextResponse.json({ error: publicError(e, "Failed to delete comment") }, { status: 500 });
  }
}
