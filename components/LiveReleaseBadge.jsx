"use client";

import { useState, useEffect } from "react";
import { resolveEpisodeReleaseInfo, formatLiveReleaseTime } from "@/lib/release-time";

/**
 * Renders an episode's release time (`Just now` -> `4m ago` -> `2h ago` -> `Yesterday` -> `3d ago`)
 * and automatically updates on the client every 30 seconds so it never looks stuck or fake!
 */
export default function LiveReleaseBadge({
  ep,
  seriesDate = null,
  fallback = "Recent",
  className = "",
}) {
  const { timestampMs, customLabel } = resolveEpisodeReleaseInfo(ep, seriesDate);

  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (customLabel || !timestampMs) return;
    // Update immediately on mount (accurate to client clock) and tick every 30s
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => clearInterval(timer);
  }, [timestampMs, customLabel]);

  if (customLabel) {
    return <span className={className}>{customLabel}</span>;
  }

  const label = timestampMs ? formatLiveReleaseTime(timestampMs, nowMs) : fallback;
  const fullTooltip = timestampMs ? new Date(timestampMs).toLocaleString() : undefined;

  return (
    <span className={className} suppressHydrationWarning title={fullTooltip}>
      {label}
    </span>
  );
}
