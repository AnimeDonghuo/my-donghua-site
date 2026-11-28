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
    const all = await Series.find().lean();

    const totalSeries = all.filter((x) => x.contentType !== "movie" && x.type !== "Movie").length;
    const totalMovies = all.filter((x) => x.contentType === "movie" || x.type === "Movie").length;

    let totalEpisodes = 0;
    all.forEach((item) => {
      totalEpisodes += (item.episodes || []).length;
    });

    const ongoingCount = all.filter((x) => x.status === "Ongoing").length;
    const completedCount = all.filter((x) => x.status === "Completed").length;
    const upcomingCount = all.filter((x) => x.status === "Upcoming").length;

    const recentPosts = all
      .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
      .slice(0, 5)
      .map((x) => ({
        slug: x.slug,
        title: x.title,
        contentType: x.contentType || (x.type === "Movie" ? "movie" : "series"),
        status: x.status,
        episodesCount: (x.episodes || []).length,
        updatedAt: x.updatedAt,
      }));

    return NextResponse.json({
      totalSeries,
      totalMovies,
      totalEpisodes,
      ongoingCount,
      completedCount,
      upcomingCount,
      totalItems: all.length,
      recentPosts,
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
