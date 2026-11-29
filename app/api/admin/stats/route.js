import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";

export const runtime = "nodejs";

export async function GET(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();

    const [aggRes, recentDocs] = await Promise.all([
      Series.aggregate([
        {
          $project: {
            isMovie: {
              $or: [
                { $eq: ["$contentType", "movie"] },
                { $eq: ["$type", "Movie"] },
              ],
            },
            status: 1,
            episodesCount: { $size: { $ifNull: ["$episodes", []] } },
          },
        },
        {
          $group: {
            _id: null,
            totalItems: { $sum: 1 },
            totalMovies: { $sum: { $cond: ["$isMovie", 1, 0] } },
            totalSeries: { $sum: { $cond: ["$isMovie", 0, 1] } },
            totalEpisodes: { $sum: "$episodesCount" },
            ongoingCount: {
              $sum: { $cond: [{ $eq: ["$status", "Ongoing"] }, 1, 0] },
            },
            completedCount: {
              $sum: { $cond: [{ $eq: ["$status", "Completed"] }, 1, 0] },
            },
            upcomingCount: {
              $sum: { $cond: [{ $eq: ["$status", "Upcoming"] }, 1, 0] },
            },
          },
        },
      ]),
      Series.find(
        {},
        {
          slug: 1,
          title: 1,
          contentType: 1,
          type: 1,
          status: 1,
          updatedAt: 1,
          "episodes.number": 1,
        }
      )
        .sort({ updatedAt: -1 })
        .limit(5)
        .lean(),
    ]);

    const summary = aggRes[0] || {
      totalSeries: 0,
      totalMovies: 0,
      totalEpisodes: 0,
      ongoingCount: 0,
      completedCount: 0,
      upcomingCount: 0,
      totalItems: 0,
    };

    const recentPosts = (recentDocs || []).map((x) => ({
      slug: x.slug,
      title: x.title,
      contentType: x.contentType || (x.type === "Movie" ? "movie" : "series"),
      status: x.status,
      episodesCount: (x.episodes || []).length,
      updatedAt: x.updatedAt,
    }));

    return NextResponse.json({
      totalSeries: summary.totalSeries,
      totalMovies: summary.totalMovies,
      totalEpisodes: summary.totalEpisodes,
      ongoingCount: summary.ongoingCount,
      completedCount: summary.completedCount,
      upcomingCount: summary.upcomingCount,
      totalItems: summary.totalItems,
      recentPosts,
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
