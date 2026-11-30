import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import {
  isAdmin,
  getActivePublishApiConfig,
  generateRandomPublishApiKey,
} from "@/lib/auth";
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
  // while `hasPublishKey` & `publishApiKey` are ONLY returned to authenticated admins!
  const admin = await isAdmin(request);

  try {
    const config = await getPublicSiteConfig({ fresh: admin });
    let adminApiFields = {};
    if (admin) {
      const pubAuth = await getActivePublishApiConfig();
      adminApiFields = {
        hasPublishKey: pubAuth.isConfigured,
        publishApiKey: pubAuth.apiKey,
        publishKeySource: pubAuth.source,
        publishAyuPhrase: pubAuth.ayuPhrase || "AYU",
      };
    }

    return NextResponse.json(
      {
        ...config,
        ...adminApiFields,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      }
    );
  } catch (e) {
    console.error("Settings read error:", e?.message || e);
    return NextResponse.json({ error: "Could not load settings" }, { status: 500 });
  }
}

export async function POST(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    const body = await request.json();

    // Dedicated action for managing / generating / rotating the Private Publishing API Key
    if (body.action === "save_publish_key" || body.action === "generate_publish_key") {
      const nextKey =
        body.action === "generate_publish_key"
          ? generateRandomPublishApiKey()
          : String(body.publishApiKey || "").trim();

      if (!nextKey || nextKey.length < 12) {
        return NextResponse.json(
          { error: "Publish API Key must be at least 12 characters long." },
          { status: 400 }
        );
      }

      await Setting.findOneAndUpdate(
        { key: "publish_api_config" },
        {
          value: {
            apiKey: nextKey,
            ayuPhrase: "AYU",
            updatedAt: new Date().toISOString(),
          },
        },
        { upsert: true, new: true }
      );

      return NextResponse.json({
        ok: true,
        message:
          body.action === "generate_publish_key"
            ? "New Publishing API Key generated & activated immediately!"
            : "Custom Publishing API Key saved & activated immediately!",
        hasPublishKey: true,
        publishApiKey: nextKey,
        publishKeySource: "admin_db",
      });
    }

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
      antiInspectEnabled:
        typeof body.antiInspectEnabled === "boolean"
          ? body.antiInspectEnabled
          : typeof current.antiInspectEnabled === "boolean"
          ? current.antiInspectEnabled
          : true,
    };

    await Setting.findOneAndUpdate(
      { key: "site_settings" },
      { value: updated },
      { upsert: true, new: true }
    );

    invalidateSiteConfigCache();
    try {
      revalidatePath("/", "layout");
    } catch {
      // ignore if outside request scope
    }
    const refreshed = await getPublicSiteConfig({ fresh: true });
    const pubAuth = await getActivePublishApiConfig();

    return NextResponse.json({
      ok: true,
      message: "Website & branding settings saved across the entire site!",
      settings: {
        ...refreshed,
        hasPublishKey: pubAuth.isConfigured,
        publishApiKey: pubAuth.apiKey,
        publishKeySource: pubAuth.source,
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
