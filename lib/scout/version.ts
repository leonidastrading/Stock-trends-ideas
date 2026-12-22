/** A version = sha256 of everything that shapes a card: model, effort, prompt, reply schema, gates, sources, candidate rules, baseline universe. */
import { PEERS_REVISION } from "./peers";
import { SHARE_COUNT_REVISION } from "./share-count";
import { createHash } from "node:crypto";
import { LIGHT_MODEL, LIGHT_PURPOSES, REVIEW_MODEL, REVIEW_PURPOSES, SCOUT, SECTORS } from "@/config/scout";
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
import { LESSONS_PROMPT, LESSONS_REVISION, LESSONS_SCHEMA, LESSONS_USE, LESSON_MIN_CARDS, WINNER_GAIN_PCT } from "./lessons";
import { SECOND_OPINION_ON, SECOND_OPINION_PROMPT, SECOND_OPINION_VETO, SECOND_OPINION_SCHEMA } from "./second-opinion";
import { NO_FUNDS } from "./funds";
import { NO_UNLISTED } from "./unlisted";
import { NO_DEAL_SHORTS } from "./deal-filter";
import { TOXIC_LONG } from "./card";
import { MGMT_DOUBT, MGMT_DOUBT_PROMPT, MGMT_DOUBT_SCHEMA } from "./mgmt-doubt-rules";
import { LOSS_REVIEW_PROMPT, LOSS_REVIEW_SCHEMA, LOSS_REVIEW_VERSION, LOSS_TRIGGER_PCT } from "./loss-review";
import { MISSED_REVIEW_PROMPT, MISSED_REVIEW_SCHEMA, MISSED_REVIEW_VERSION, MISSED_TRIGGER_PTS } from "./missed-review";
import { FACT_CHECK_OFF, FACT_CHECK_PROMPT, FACT_CHECK_REQUIRED, FACT_CHECK_SCHEMA, FACT_CHECK_THINKING, RETHINK_TEXT, RETHINK_WHEN } from "./fact-check";

/**
 * How a paper trade ends: at the card's time limit counted from the entry (or its invalidation). Cards before
 * DEADLINE_FROM_ENTRY_SINCE count it from the card date ("time_limit"); before 22 Nov 2026, the earlier of the day after
 * the catalyst and the time limit.
 */
export const EXIT_RULE = "time_limit_from_entry";
/** Cards written from this ET date count their time limit from the entry. */
export const DEADLINE_FROM_ENTRY_SINCE = "2026-12-01";

/**
 * Prices the tracker measures with, from the freeze of 10 Dec 2026 (the earlier sessions stay as they were recorded):
 * - From FULL_MARKET_FROM the daily bars are the whole market's, for the stock, SPY and the sector fund alike. Before
 *   it they came from one exchange (IEX, a few percent of trading), whose "open" for a thin stock can be a trade
 *   hours after 9:30 while SPY's is the real open.
 * - A split in a sector fund or a baseline stock is seen when freshly fetched bars disagree with the stored ones by one
 *   ratio: the stored history is put on today's prices and open calls carry the factor beside their sector entry.
 * - An after-close earnings report is public from 16:00 New York time, summer and winter (it was 20:30 UTC all year:
 *   4:30 PM in summer, after the release).
 */
export const FULL_MARKET_FROM = "2026-12-11";
export const PRICE_RULES = { trackerFeed: "sip", fullMarketFrom: FULL_MARKET_FROM, sameFeedFor: ["stock", "SPY", "sector fund"], benchmarkSplits: "stored bars and the sector entry are read on today's prices", earningsAfterCloseCutoffEt: "16:00" };
/**
 * The book's one trading rule that is part of the frozen rules: a short whose borrow reading at entry is "not
 * shortable" is not opened in the book from this ET entry date (the call is still scored on the Scoreboard). The
 * book's size and any exposure cap are settings (config/book.ts), not rules, and are not in the version.
 */
export const NOT_SHORTABLE_SINCE = "2026-12-01";

/** How a paper trade starts: at the live price when the card is written while the market is open, else the next open. */
export const ENTRY_RULE = "live_when_open";
/** The entry rule in words, as frozen on 1 Dec 2026 (Vadim's design; the code in lib/scout/live-entry.ts and tracking.ts). */
export const ENTRY_RULE_TEXT = "A card written while the regular session is open enters that same minute at the live price: the stock's last trade (IEX, or the whole market's 1-minute bar when IEX has had no trade for 20 minutes), never the midpoint, with the bid, the ask and the trade's age recorded beside it. A card written outside the session (before the open, after the close, weekends, holidays, and after an early close) enters at the next open. When no live price under 20 minutes old can be had, the card enters at the next open and the reason is logged.";

/**
 * The scout reads its own losers (lib/scout/lessons.ts), from this ET date: the research step is shown the latest
 * lessons set and its loss reviews on the same stock. The method is frozen here (the review's and the lessons'
 * instructions, how a lesson qualifies, how the block tells research to use it); the lessons themselves grow.
 */
export const LESSONS_SINCE = "2026-12-03";
const LESSONS_SPEC = {
  since: LESSONS_SINCE, revision: LESSONS_REVISION, prompt: LESSONS_PROMPT, schema: LESSONS_SCHEMA, use: LESSONS_USE, minCards: LESSON_MIN_CARDS, winnerGainPct: WINNER_GAIN_PCT,
  review: { version: LOSS_REVIEW_VERSION, prompt: LOSS_REVIEW_PROMPT, schema: LOSS_REVIEW_SCHEMA, triggerPct: LOSS_TRIGGER_PCT },
  missedReview: { version: MISSED_REVIEW_VERSION, prompt: MISSED_REVIEW_PROMPT, schema: MISSED_REVIEW_SCHEMA, triggerPts: MISSED_TRIGGER_PTS },
};

/** A card another AI calls "broken" before it is logged is logged but not promoted (lib/scout/second-opinion.ts). */
/** Fact check before a card is logged, and the scout's one rewrite (lib/scout/fact-check.ts), from 9 Dec 2026. */
const FACT_CHECK = { since: "2026-12-09", prompt: FACT_CHECK_PROMPT, schema: FACT_CHECK_SCHEMA, rethink: RETHINK_TEXT, rounds: 1, rethinkWhen: RETHINK_WHEN, thinking: FACT_CHECK_THINKING };
const SECOND_OPINION_GATE = { since: "2026-12-07", asks: SECOND_OPINION_ON ? "every card, before it is logged" : "no card since 2026-12-11: switched off", blocks: SECOND_OPINION_VETO ? "broken: posted, not promoted; the note says fully or partly" : "nothing since 2026-12-09: a record only, written after the card",  prompt: SECOND_OPINION_PROMPT, schema: SECOND_OPINION_SCHEMA, providers: ["OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"] };

export function versionSpec(model: string, effort: string) {
  return { model, effort, systemPrompt: SYSTEM_PROMPT, replySchema: CARD_JSON_SCHEMA, triagePrompt: TRIAGE_SYSTEM_PROMPT, triageSchema: TRIAGE_JSON_SCHEMA, storyPrompt: STORY_SYSTEM_PROMPT, storySchema: STORY_JSON_SCHEMA, inboxPrompt: INBOX_SYSTEM_PROMPT, inboxSchema: INBOX_JSON_SCHEMA, rules: SCOUT, sources: SOURCE_IDS, sourceRevisions: SOURCE_REVISIONS, sectors: SECTORS, universe: UNIVERSE, peers: PEERS_REVISION, known: KNOWN_REVISION, priceCheck: PRICE_CHECK_REVISION, probeTerm: 2, earningsCall: CALL_REVISION, shareCount: SHARE_COUNT_REVISION, routing: { light: LIGHT_MODEL, purposes: LIGHT_PURPOSES, review: REVIEW_MODEL, reviewPurposes: REVIEW_PURPOSES }, exitRule: EXIT_RULE, entryRule: { id: ENTRY_RULE, rule: ENTRY_RULE_TEXT, price: "last trade", maxTradeAgeMin: 20 }, deadlineFromEntrySince: DEADLINE_FROM_ENTRY_SINCE, book: { notShortableSince: NOT_SHORTABLE_SINCE }, lessons: LESSONS_SPEC, secondOpinionGate: SECOND_OPINION_GATE, factCheck: FACT_CHECK, prices: PRICE_RULES, noFunds: NO_FUNDS, noUnlisted: NO_UNLISTED, noDealShorts: NO_DEAL_SHORTS, mgmtDoubt: { rules: MGMT_DOUBT, prompt: MGMT_DOUBT_PROMPT, schema: MGMT_DOUBT_SCHEMA }, factCheckRequired: FACT_CHECK_REQUIRED, factCheckOff: FACT_CHECK_OFF, oneLossReviewPerCard: "2026-12-11", toxicLong: TOXIC_LONG };
}

export function versionHash(spec: unknown): string {
  return createHash("sha256").update(JSON.stringify(spec)).digest("hex");
}
