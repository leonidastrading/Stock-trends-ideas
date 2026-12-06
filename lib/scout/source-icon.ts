/**
 * Which platform an inbox document came from, for the icon on its row: read from the file name first
 * ("2026-12-05-youtube-meetkevin-grok" is YouTube), then from the kind of source its ideas were stored with.
 */
export type Platform = "youtube" | "discord" | "reddit" | "x" | "stocktwits" | "telegram" | "substack" | "podcast" | "tiktok" | "polymarket" | "news" | "press_release" | "filing" | "website" | "pasted" | "other";

export const PLATFORM_NAME: Record<Platform, string> = {
  youtube: "YouTube", discord: "Discord", reddit: "Reddit", x: "X (Twitter)", stocktwits: "Stocktwits", telegram: "Telegram", substack: "Substack or newsletter", podcast: "Podcast",
  tiktok: "TikTok", polymarket: "Polymarket", news: "News", press_release: "Press release", filing: "Filing", website: "Website or blog", pasted: "Pasted or posted", other: "Other",
};

const BY_WORD: Array<[RegExp, Platform]> = [
  [/^(youtube|yt)$/, "youtube"], [/^discord$/, "discord"], [/^(reddit|wsb|wallstreetbets)$/, "reddit"], [/^(x|twitter|tweets?)$/, "x"], [/^stocktwits$/, "stocktwits"],
  [/^telegram$/, "telegram"], [/^(substack|newsletter)$/, "substack"], [/^podcast$/, "podcast"], [/^tiktok$/, "tiktok"], [/^polymarket$/, "polymarket"],
  [/^(news|headlines)$/, "news"], [/^(pr|press)$/, "press_release"], [/^(filings?|sec|edgar)$/, "filing"], [/^(website|web|site|blog)$/, "website"],
];
const BY_TYPE: Record<string, Platform> = {
  youtube: "youtube", discord: "discord", reddit: "reddit", x: "x", stocktwits: "stocktwits", telegram: "telegram", substack: "substack", newsletter: "substack", podcast: "podcast", tiktok: "tiktok",
  news: "news", press_release: "press_release", filing: "filing", blog: "website", company: "website", forum: "website",
};

/** Pure: the platform named in a file name's words (the first one that is a platform), else null. */
export function platformInName(label: string): Platform | null {
  const words = (label.split("/").pop() ?? label).replace(/\.[^.]+$/, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (const w of words) {
    const hit = BY_WORD.find(([re]) => re.test(w));
    if (hit) return hit[1];
  }
  return null;
}

/** Pure: a document's platform: its file name first, then its ideas' most common stored source type, then "other". */
export function platformOf(label: string, how: string, storedType?: string | null): Platform {
  return platformInName(label) ?? (storedType ? BY_TYPE[storedType] ?? null : null) ?? (how === "github" ? "other" : "pasted");
}
