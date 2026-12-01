/**
 * Canonical player/server labels.
 *
 * AnimeXin mirror labels arrive as things like "Hardsub English Ok.ru" (and were
 * sometimes duplicated: "Hardsub English Ok.ru Hardsub English Ok.ru"). Visitors
 * should only ever see the short provider name, so every player row is normalised
 * here — on public display *and* whenever an admin saves an episode.
 */

const PROVIDER_LABELS = [
  { key: "okru", label: "Ok.ru", test: /(?:\bok\.?\s*ru\b|odnoklassniki|okcdn)/i },
  { key: "dailymotion", label: "Dailymotion (Fast HD)", test: /dailymotion|\bdai\.ly\b/i },
  { key: "odysee", label: "ODYSEE", test: /odysee|lbr y/i },
  { key: "rumble", label: "Rumble", test: /rumble/i },
  { key: "youtube", label: "YouTube", test: /youtube|youtu\.be/i },
  { key: "telegram", label: "Telegram", test: /t\.me\/|telegram/i },
];

/** "Ok.ru Ok.ru" / "Rumble  Rumble" -> "Ok.ru" / "Rumble" */
function collapseRepeatedLabel(label) {
  const parts = label.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return label;
  const half = parts.length / 2;
  if (Number.isInteger(half)) {
    const first = parts.slice(0, half).join(" ").toLowerCase();
    const second = parts.slice(half).join(" ").toLowerCase();
    if (first === second) return parts.slice(0, half).join(" ");
  }
  return label;
}

/**
 * @param {string} name     stored/labeled server name
 * @param {string} embedUrl the player URL (used to detect the provider when the label is junk)
 * @returns {string} the short name that should be shown to visitors
 */
export function canonicalServerName(name = "", embedUrl = "") {
  const label = String(name || "").trim();
  const combined = `${label} ${embedUrl}`.toLowerCase();

  for (const provider of PROVIDER_LABELS) {
    if (provider.test.test(combined)) {
      // A clean custom label that does not repeat the provider name is kept
      // (e.g. "Ok.ru (Backup)" stays as-is).
      if (label && !/hardsub|hardsubbed|english|indonesian|subtitle|\bax\b/i.test(label)) {
        const collapsed = collapseRepeatedLabel(label);
        if (collapsed.length <= 28) return collapsed;
      }
      return provider.label;
    }
  }

  return collapseRepeatedLabel(label) || "Server";
}

/** Normalises a whole player list (names only, URLs untouched). */
export function canonicalServerList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => s && typeof s === "object")
    .map((s) => ({ ...s, name: canonicalServerName(s.name, s.embedUrl) }));
}
