/** A version = sha256 of everything that shapes a card: model, effort, prompt, reply schema, gates, sources, candidate rules, baseline universe. */
import { PEERS_REVISION } from "./peers";
import { TIME_LIMIT_CAP_DAYS, TIME_LIMIT_CAP_SINCE } from "./time-limit";
import { SHARE_COUNT_REVISION } from "./share-count";
import { createHash } from "node:crypto";
import { LIGHT_MODEL, LIGHT_PURPOSES, SCOUT, SECTORS } from "@/config/scout";
import { UNIVERSE } from "@/config/universe";
import { SOURCE_IDS, SOURCE_REVISIONS } from "../sources";
import { CARD_JSON_SCHEMA } from "./card";
import { TRIAGE_JSON_SCHEMA, TRIAGE_SYSTEM_PROMPT } from "./discovery";
import { STORY_JSON_SCHEMA, STORY_SYSTEM_PROMPT } from "./stories";
import { INBOX_JSON_SCHEMA, INBOX_SYSTEM_PROMPT } from "./inbox";
import { SYSTEM_PROMPT } from "./prompt";
import { KNOWN_REVISION } from "./known";
import { PRICE_CHECK_REVISION } from "./price-check";
import { CALL_REVISION } from "./earnings-call";

/**
 * How a paper trade ends: at the card's time limit counted from the entry (or its invalidation). Cards before
 * DEADLINE_FROM_ENTRY_SINCE count it from the card date ("time_limit"); before 22 Nov 2026, the earlier of the day after
 * the catalyst and the time limit.
 */
export const EXIT_RULE = "time_limit_from_entry";
/** Cards written from this ET date count their time limit from the entry. */
export const DEADLINE_FROM_ENTRY_SINCE = "2026-12-01";
/**
 * The book's one trading rule that is part of the frozen rules: a short whose borrow reading at entry is "not
 * shortable" is not opened in the book from this ET entry date (the call is still scored on the Scoreboard). The
 * book's size and any exposure cap are settings (config/book.ts), not rules, and are not in the version.
 */
export const NOT_SHORTABLE_SINCE = "2026-12-01";

export { TIME_LIMIT_CAP_DAYS, TIME_LIMIT_CAP_SINCE, tradeDays } from "./time-limit";
/** How a paper trade starts: at the live price when the card is written while the market is open, else the next open. */
export const ENTRY_RULE = "live_when_open";
/** The entry rule in words, as frozen on 1 Dec 2026 (Vadim's design; the code in lib/scout/live-entry.ts and tracking.ts). */
export const ENTRY_RULE_TEXT = "A card written while the regular session is open enters that same minute at the live price: the stock's last trade (IEX, or the whole market's 1-minute bar when IEX has had no trade for 20 minutes), never the midpoint, with the bid, the ask and the trade's age recorded beside it. A card written outside the session (before the open, after the close, weekends, holidays, and after an early close) enters at the next open. When no live price under 20 minutes old can be had, the card enters at the next open and the reason is logged.";

export function versionSpec(model: string, effort: string) {
  return { model, effort, systemPrompt: SYSTEM_PROMPT, replySchema: CARD_JSON_SCHEMA, triagePrompt: TRIAGE_SYSTEM_PROMPT, triageSchema: TRIAGE_JSON_SCHEMA, storyPrompt: STORY_SYSTEM_PROMPT, storySchema: STORY_JSON_SCHEMA, inboxPrompt: INBOX_SYSTEM_PROMPT, inboxSchema: INBOX_JSON_SCHEMA, rules: SCOUT, sources: SOURCE_IDS, sourceRevisions: SOURCE_REVISIONS, sectors: SECTORS, universe: UNIVERSE, peers: PEERS_REVISION, known: KNOWN_REVISION, priceCheck: PRICE_CHECK_REVISION, probeTerm: 2, earningsCall: CALL_REVISION, shareCount: SHARE_COUNT_REVISION, routing: { light: LIGHT_MODEL, purposes: LIGHT_PURPOSES }, exitRule: EXIT_RULE, entryRule: { id: ENTRY_RULE, rule: ENTRY_RULE_TEXT, price: "last trade", maxTradeAgeMin: 20 }, deadlineFromEntrySince: DEADLINE_FROM_ENTRY_SINCE, timeLimitCap: { days: TIME_LIMIT_CAP_DAYS, since: TIME_LIMIT_CAP_SINCE }, book: { notShortableSince: NOT_SHORTABLE_SINCE } };
}

export function versionHash(spec: unknown): string {
  return createHash("sha256").update(JSON.stringify(spec)).digest("hex");
}
