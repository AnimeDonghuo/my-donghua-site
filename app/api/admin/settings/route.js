import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Setting from "@/models/Setting";
import {
  DEFAULT_SITE_SETTINGS,
  getPublicSiteConfig,
  invalidateSiteConfigCache,
} from "@/lib/site-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  // Public safe fields can also be read by public client pages (like /download),
  // while `hasPublishKey` is only included for authenticated admins.
  const admin = await isAdmin(request);

  try {
    const config = await getPublicSiteConfig({ fresh: true });
    return NextResponse.json(
      {
        ...config,
        ...(admin ? { hasPublishKey: Boolean(process.env.PUBLISH_API_KEY) } : {}),
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      }
    );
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
    const current = (await Setting.findOne({ key: "site_settings" }).lean())?.value || {};

    const pickField = (key, allowEmpty = true) => {
      if (typeof body[key] === "string") {
        const val = body[key].trim();
        if (val || allowEmpty) return val;
      }
      if (typeof current[key] === "string") return current[key];
      return DEFAULT_SITE_SETTINGS[key];
    };

    const updated = {
      ...current,
      siteName: pickField("siteName", false),
      siteTagline: pickField("siteTagline", true),
      siteUrl: pickField("siteUrl", false),
      description: pickField("description", true),
      footerDescription: pickField("footerDescription", true),
      copyrightText: pickField("copyrightText", false),
      footerSubtext: pickField("footerSubtext", true),
      contactEmail: pickField("contactEmail", true),
      telegramChannelUrl: pickField("telegramChannelUrl", true),
      telegramBotUrl: pickField("telegramBotUrl", true),
      telegramButtonLabel: pickField("telegramButtonLabel", true),
      telegramCardTitle: pickField("telegramCardTitle", true),
      telegramAnnouncementFooter: pickField("telegramAnnouncementFooter", true),
      apkDownloadUrl: pickField("apkDownloadUrl", true),
      apkFileUrl: pickField("apkFileUrl", true),
      apkButtonLabel: pickField("apkButtonLabel", true),
    };

    await Setting.findOneAndUpdate(
      { key: "site_settings" },
      { value: updated },
      { upsert: true, new: true }
    );

    invalidateSiteConfigCache();
    // Immediately revalidate root layout and every static/dynamic route across the entire site
    // so Navbar, Footer, Metadata, /download, /series/*, /watch/*, and Legal pages update in 0ms!
    try {
      revalidatePath("/", "layout");
    } catch {
      // ignore if outside request scope
    }
    const refreshed = await getPublicSiteConfig({ fresh: true });

    return NextResponse.json({
      ok: true,
      message: "Website & branding settings saved across the entire site!",
      settings: refreshed,
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
