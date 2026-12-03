import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Setting from "@/models/Setting";
import Series from "@/models/Series";
import AnnouncementLog from "@/models/AnnouncementLog";
import {
  getTelegramConfig,
  testTelegramConnection,
  sendTelegramAnnouncement,
  hasRealDownloadLinks,
  deleteTelegramMessage,
} from "@/lib/telegram";

export const runtime = "nodejs";

export async function GET(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    const config = await getTelegramConfig();
    const logs = await AnnouncementLog.find()
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();

    // Mask the bot token for security
    const maskedToken = config.token
      ? `${config.token.substring(0, 6)}...${config.token.substring(config.token.length - 4)}`
      : "";

    return NextResponse.json({
      configured: config.isConfigured,
      botTokenMasked: maskedToken,
      hasBotToken: Boolean(config.token),
      channelId: config.channelId,
      autoAnnounce: config.autoAnnounce,
      defaultSubtitle: config.defaultSubtitle,
      apkUrl: config.apkUrl,
      recentLogs: logs,
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

export async function POST(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    const body = await request.json();
    const { action } = body;

    if (action === "test") {
      const config = await getTelegramConfig();
      const token = body.botToken || config.token;
      const channelId = body.channelId || config.channelId;
      const testRes = await testTelegramConnection(token, channelId);
      return NextResponse.json(testRes);
    }

    if (action === "save_settings") {
      const current = await getTelegramConfig();
      const newSettings = {
        botToken: body.botToken !== undefined && !body.botToken.includes("...") ? body.botToken : current.token,
        channelId: body.channelId !== undefined ? body.channelId : current.channelId,
        autoAnnounce: body.autoAnnounce !== undefined ? Boolean(body.autoAnnounce) : current.autoAnnounce,
        defaultSubtitle: body.defaultSubtitle || current.defaultSubtitle || "English",
        apkUrl: body.apkUrl || current.apkUrl || "",
      };

      await Setting.findOneAndUpdate(
        { key: "telegram_settings" },
        { value: newSettings },
        { upsert: true, new: true }
      );

      return NextResponse.json({ ok: true, message: "Telegram settings saved." });
    }

    if (action === "command") {
      // Subtitle default command: /subtitle eng, /subtitle indo, /subtitle both
      const cmd = (body.command || "").trim().toLowerCase();
      let newSub = "English";
      if (cmd.includes("indo")) newSub = "Indonesian";
      else if (cmd.includes("both")) newSub = "Both";
      else if (cmd.includes("eng")) newSub = "English";
      else {
        return NextResponse.json({ error: "Invalid command. Use: /subtitle eng, /subtitle indo, or /subtitle both" }, { status: 400 });
      }

      const current = await getTelegramConfig();
      await Setting.findOneAndUpdate(
        { key: "telegram_settings" },
        {
          value: {
            ...current,
            defaultSubtitle: newSub,
          },
        },
        { upsert: true }
      );

      return NextResponse.json({
        ok: true,
        message: `Default subtitle command processed: set to ${newSub}.`,
        defaultSubtitle: newSub,
      });
    }

    if (action === "broadcast") {
      const {
        title,
        season,
        episodeNumber,
        totalEpisodes,
        subtitle,
        quality,
        contentUrl,
        posterUrl,
        contentType,
        seriesSlug,
      } = body;

      if (!title) {
        return NextResponse.json({ error: "Title is required for announcement." }, { status: 400 });
      }

      let resolvedHasDownload = Boolean(body.hasDownload);
      if (body.hasDownload === undefined && seriesSlug) {
        const doc = await Series.findOne({ slug: seriesSlug }).lean();
        if (doc) {
          const isMov = doc.contentType === "movie" || doc.type === "Movie";
          const epObj = episodeNumber
            ? (doc.episodes || []).find((e) => Number(e.number) === Number(episodeNumber))
            : null;
          resolvedHasDownload = isMov
            ? hasRealDownloadLinks(
                doc.downloadServers,
                ...(Array.isArray(doc.episodes) ? doc.episodes.map((e) => e?.downloadServers) : [])
              )
            : hasRealDownloadLinks(epObj?.downloadServers);
        }
      }

      const result = await sendTelegramAnnouncement({
        title,
        season,
        episodeNumber,
        totalEpisodes,
        subtitle,
        quality,
        contentUrl,
        posterUrl,
        contentType,
        seriesSlug,
        hasDownload: resolvedHasDownload,
      });

      return NextResponse.json(result);
    }

    if (action === "delete_post") {
      // Removes the channel post(s) for a series and/or one episode, and clears
      // the stored message ids so the next save can create a clean new post.
      const { seriesSlug, episodeNumber, all } = body;
      const slug = String(seriesSlug || "").trim().toLowerCase();
      if (!slug) {
        return NextResponse.json({ error: "seriesSlug is required" }, { status: 400 });
      }

      const series = await Series.findOne({ slug });
      if (!series) return NextResponse.json({ error: "Series not found" }, { status: 404 });

      const deleted = [];
      const errors = [];

      const removeOne = async (messageId) => {
        const res = await deleteTelegramMessage({ messageId });
        if (res.ok) deleted.push(String(messageId));
        else errors.push(res.error);
      };

      if (episodeNumber !== undefined && episodeNumber !== null && episodeNumber !== "") {
        const epNum = Number(episodeNumber);
        const ep = (series.episodes || []).find((e) => Number(e.number) === epNum);
        if (!ep) return NextResponse.json({ error: "Episode not found" }, { status: 404 });
        await removeOne(ep.telegramMessageId);
        ep.telegramMessageId = "";
        ep.telegramAnnounced = false;
      } else {
        await removeOne(series.telegramMessageId);
        series.telegramMessageId = "";
        series.telegramAnnounced = false;
        if (all) {
          for (const ep of series.episodes || []) {
            if (!ep.telegramMessageId) continue;
            await removeOne(ep.telegramMessageId);
            ep.telegramMessageId = "";
            ep.telegramAnnounced = false;
          }
        }
      }

      series.markModified("episodes");
      await series.save();

      return NextResponse.json({
        ok: errors.length === 0,
        deletedCount: deleted.length,
        deleted,
        error: errors[0] || "",
      });
    }

    if (action === "retry") {
      const { logId } = body;
      const logItem = await AnnouncementLog.findById(logId);
      if (!logItem) {
        return NextResponse.json({ error: "Log entry not found" }, { status: 404 });
      }

      const result = await sendTelegramAnnouncement({
        title: logItem.title,
        season: logItem.season,
        episodeNumber: logItem.episodeNumber,
        contentType: logItem.contentType,
        seriesSlug: logItem.seriesSlug,
        hasDownload: Boolean(logItem.hasDownload),
      });

      return NextResponse.json(result);
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
