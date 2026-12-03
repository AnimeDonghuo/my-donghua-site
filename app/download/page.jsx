import { getPublicSiteConfig } from "@/lib/site-config";
import DownloadClient from "@/components/DownloadClient";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const site = await getPublicSiteConfig();
  return {
    title: `Download Android App & APK — ${site.siteName}`,
    description: `Download the official ${site.siteName} Android APK or install the instant Progressive Web App for ad-free 4K Donghua streaming.`,
  };
}

export default async function AppPage() {
  const site = await getPublicSiteConfig();
  const resolvedApkFile =
    (site.apkFileUrl && String(site.apkFileUrl).trim()) ||
    (site.apkDownloadUrl &&
    /^https?:\/\//i.test(String(site.apkDownloadUrl).trim()) &&
    !/\/download\/?$/i.test(String(site.apkDownloadUrl).trim())
      ? String(site.apkDownloadUrl).trim()
      : "");

  return (
    <DownloadClient
      siteName={site.siteName}
      apkFileUrl={resolvedApkFile}
      apkButtonLabel={site.apkButtonLabel}
      telegramChannelUrl={site.telegramChannelUrl}
      telegramBotUrl={site.telegramBotUrl}
    />
  );
}
