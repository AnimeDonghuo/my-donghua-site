import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import Setting from "@/models/Setting";

export const runtime = "nodejs";

export async function GET(request) {
  if (!(await isAdmin(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    const siteSettings = (await Setting.findOne({ key: "site_settings" }).lean())?.value || {};
    return NextResponse.json({
      siteName: siteSettings.siteName || process.env.NEXT_PUBLIC_SITE_NAME || "Anime Donghuo",
      siteUrl: siteSettings.siteUrl || process.env.NEXT_PUBLIC_SITE_URL || "https://app.animedonghua.nx.kg",
      description: siteSettings.description || "The premier mobile-first platform for original Donghua streaming.",
      contactEmail: siteSettings.contactEmail || "contact@animedonghua.nx.kg",
      telegramChannelUrl: siteSettings.telegramChannelUrl || "https://t.me/AnimeDonghuo",
      apkDownloadUrl: siteSettings.apkDownloadUrl || "/download",
      hasPublishKey: Boolean(process.env.PUBLISH_API_KEY),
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
    const current = (await Setting.findOne({ key: "site_settings" }).lean())?.value || {};

    const updated = {
      ...current,
      siteName: body.siteName || current.siteName || "Anime Donghuo",
      siteUrl: body.siteUrl || current.siteUrl || "https://app.animedonghua.nx.kg",
      description: body.description || current.description || "",
      contactEmail: body.contactEmail || current.contactEmail || "contact@animedonghua.nx.kg",
      telegramChannelUrl: body.telegramChannelUrl || current.telegramChannelUrl || "https://t.me/AnimeDonghuo",
      apkDownloadUrl: body.apkDownloadUrl || current.apkDownloadUrl || "/app",
    };

    await Setting.findOneAndUpdate(
      { key: "site_settings" },
      { value: updated },
      { upsert: true, new: true }
    );

    return NextResponse.json({ ok: true, message: "Website settings saved successfully." });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
