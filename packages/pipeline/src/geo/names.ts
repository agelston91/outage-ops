const ABBREVIATIONS: Record<string, string> = { st: "saint", ste: "sainte", ft: "fort", mt: "mount" };
const TRAILING = new Set(["county", "township", "twp"]);
const REGION_WORDS = new Set(["canton", "county", "department", "of", "prefecture", "province", "region", "state"]);

/**
 * The form place names are compared in: no accents, lower case, punctuation as spaces,
 * St/Ft/Mt spelled out, and a trailing County/Township/Twp dropped.
 */
export function normalizeName(raw: string): string {
  const words = raw
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll("ß", "ss")
    .replace(/['’ʻ`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => ABBREVIATIONS[w] ?? w);
  while (words.length > 1 && TRAILING.has(words[words.length - 1] as string)) words.pop();
  return words.join(" ");
}

/** Region names also lose words like "Prefecture" or "Canton of", so "Yamaguchi Prefecture" matches "Yamaguchi". */
export function normalizeRegionName(raw: string): string {
  const words = normalizeName(raw).split(" ").filter(Boolean);
  const kept = words.filter((w) => !REGION_WORDS.has(w));
  return (kept.length > 0 ? kept : words).join(" ");
}
