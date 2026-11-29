/** The kinds of source an inbox idea can come from (no imports: the inbox prompt, the file format and the idea store all use it). */
export const SOURCE_TYPES = ["youtube", "x", "reddit", "stocktwits", "discord", "telegram", "substack", "newsletter", "podcast", "news", "press_release", "blog", "filing", "company", "analyst", "government", "court", "data", "forum", "tiktok", "other"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];
