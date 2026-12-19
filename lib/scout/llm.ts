/** The research model call. Network side effects live here; prompt and parsing are pure modules. */
import { INBOX_JSON_SCHEMA, INBOX_SYSTEM_PROMPT } from "./inbox";
import { INBOX_DIGEST_PROMPT, INBOX_DIGEST_SCHEMA } from "./inbox-digest";
import { TRUTH_PROMPT, TRUTH_SCHEMA } from "./truth";
import { RUMORS_PROMPT, RUMORS_SCHEMA } from "./rumors";
import { EARN_PROMPT, EARN_SCHEMA } from "./earnings";
import { RUMOR_CHECK_PROMPT, RUMOR_CHECK_SCHEMA } from "./rumor-check";
import { INVALIDATION_PROMPT, INVALIDATION_SCHEMA } from "./invalidation";
import { THEMES_PROMPT, THEMES_SCHEMA } from "./themes";
import { MARKET_CALL_PROMPT, MARKET_CALL_SCHEMA } from "./market-call";
import { DOTS_PROMPT, DOTS_SCAN_PROMPT, DOTS_SCAN_SCHEMA, DOTS_SCHEMA } from "./dots";
import { IMAGE_PROMPT, IMAGE_SCHEMA } from "./image-read";
import { FILING_DIFF_PROMPT, FILING_DIFF_SCHEMA } from "./filing-diff";
import { FILING_READ_PROMPT, FILING_READ_SCHEMA } from "./filing-read";
import { READTHROUGH_PROMPT, READTHROUGH_SCHEMA } from "./readthrough";
import { SITE_DIGEST_PROMPT, SITE_DIGEST_SCHEMA } from "./site-digest";
import { INVESTIGATE_LEADS_PROMPT, INVESTIGATE_LEADS_SCHEMA, INVESTIGATE_PLAN_PROMPT, INVESTIGATE_PLAN_SCHEMA, INVESTIGATE_REPORT_PROMPT, INVESTIGATE_REPORT_SCHEMA } from "./investigate";
import Anthropic from "@anthropic-ai/sdk";
import { callCost, modelFor } from "@/config/scout";
import { RECHECK_PROMPT, RECHECK_SCHEMA } from "./recheck";
import { BUBBLE_PROMPT, BUBBLE_SCHEMA } from "./bubbles";
import { OLD_NEWS_PROMPT, OLD_NEWS_SCHEMA } from "./pr-desk";
import { MGMT_DOUBT_PROMPT, MGMT_DOUBT_SCHEMA } from "./mgmt-doubt-rules";
import { SITE_CHANGE_PROMPT, SITE_CHANGE_SCHEMA } from "./site-watch";
import { TOP_NEWS_PROMPT, TOP_NEWS_SCHEMA } from "./top-news-prompt";
import { CARD_JSON_SCHEMA } from "./card";
import { TRIAGE_JSON_SCHEMA, TRIAGE_SYSTEM_PROMPT } from "./discovery";
import { SYSTEM_PROMPT } from "./prompt";
import { REVIEW_JSON_SCHEMA, REVIEW_SYSTEM_PROMPT } from "./review";
import { LOSS_REVIEW_PROMPT, LOSS_REVIEW_SCHEMA } from "./loss-review";
import { LESSONS_PROMPT, LESSONS_SCHEMA } from "./lessons";
import { MISSED_REVIEW_PROMPT, MISSED_REVIEW_SCHEMA } from "./missed-review";
import { FACT_CHECK_PROMPT, FACT_CHECK_SCHEMA } from "./fact-check";
import { STORY_JSON_SCHEMA, STORY_SYSTEM_PROMPT } from "./stories";
import { SECOND_OPINION_PROMPT, SECOND_OPINION_SCHEMA } from "./second-opinion";
import { THESIS_CHECK_PROMPT, THESIS_CHECK_SCHEMA } from "./thesis-check";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelReply {
  text: string;
  stopReason: string | null;
  modelServed: string;
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
  costUsd: number | null;
}

export type Purpose = "research" | "mgmt_doubt" | "triage" | "stories" | "review" | "inbox" | "inbox_digest" | "truth" | "rumors" | "investigate_plan" | "investigate_filing" | "investigate_leads" | "investigate_report" | "filing_diff" | "readthrough" | "site_digest" | "earnings_card" | "rumor_check" | "invalidation" | "themes" | "image_read" | "dots" | "dots_scan" | "recheck" | "bubbles" | "old_news" | "site_change" | "top_news" | "loss_review" | "missed_review" | "lessons" | "second_opinion" | "thesis_check" | "fact_check" | "rethink" | "market_call";
export type CallModel = (args: { model: string; effort: Effort; user: string; purpose?: Purpose; images?: Array<{ mediaType: string; data: string }> }) => Promise<ModelReply>;

const PROMPTS: Record<Purpose, { system: string; schema: Record<string, unknown> }> = {
  research: { system: SYSTEM_PROMPT, schema: CARD_JSON_SCHEMA as unknown as Record<string, unknown> },
  rethink: { system: SYSTEM_PROMPT, schema: CARD_JSON_SCHEMA as unknown as Record<string, unknown> },
  fact_check: { system: FACT_CHECK_PROMPT, schema: FACT_CHECK_SCHEMA as unknown as Record<string, unknown> },
  triage: { system: TRIAGE_SYSTEM_PROMPT, schema: TRIAGE_JSON_SCHEMA as unknown as Record<string, unknown> },
  stories: { system: STORY_SYSTEM_PROMPT, schema: STORY_JSON_SCHEMA as unknown as Record<string, unknown> },
  review: { system: REVIEW_SYSTEM_PROMPT, schema: REVIEW_JSON_SCHEMA as unknown as Record<string, unknown> },
  loss_review: { system: LOSS_REVIEW_PROMPT, schema: LOSS_REVIEW_SCHEMA as unknown as Record<string, unknown> },
  missed_review: { system: MISSED_REVIEW_PROMPT, schema: MISSED_REVIEW_SCHEMA as unknown as Record<string, unknown> },
  lessons: { system: LESSONS_PROMPT, schema: LESSONS_SCHEMA as unknown as Record<string, unknown> },
  second_opinion: { system: SECOND_OPINION_PROMPT, schema: SECOND_OPINION_SCHEMA as unknown as Record<string, unknown> },
  thesis_check: { system: THESIS_CHECK_PROMPT, schema: THESIS_CHECK_SCHEMA as unknown as Record<string, unknown> },
  inbox: { system: INBOX_SYSTEM_PROMPT, schema: INBOX_JSON_SCHEMA as unknown as Record<string, unknown> },
  inbox_digest: { system: INBOX_DIGEST_PROMPT, schema: INBOX_DIGEST_SCHEMA as unknown as Record<string, unknown> },
  truth: { system: TRUTH_PROMPT, schema: TRUTH_SCHEMA as unknown as Record<string, unknown> },
  rumors: { system: RUMORS_PROMPT, schema: RUMORS_SCHEMA as unknown as Record<string, unknown> },
  investigate_plan: { system: INVESTIGATE_PLAN_PROMPT, schema: INVESTIGATE_PLAN_SCHEMA as unknown as Record<string, unknown> },
  image_read: { system: IMAGE_PROMPT, schema: IMAGE_SCHEMA as unknown as Record<string, unknown> },
  dots_scan: { system: DOTS_SCAN_PROMPT, schema: DOTS_SCAN_SCHEMA as unknown as Record<string, unknown> },
  dots: { system: DOTS_PROMPT, schema: DOTS_SCHEMA as unknown as Record<string, unknown> },
  themes: { system: THEMES_PROMPT, schema: THEMES_SCHEMA as unknown as Record<string, unknown> },
  market_call: { system: MARKET_CALL_PROMPT, schema: MARKET_CALL_SCHEMA as unknown as Record<string, unknown> },
  site_change: { system: SITE_CHANGE_PROMPT, schema: SITE_CHANGE_SCHEMA as unknown as Record<string, unknown> },
  top_news: { system: TOP_NEWS_PROMPT, schema: TOP_NEWS_SCHEMA as unknown as Record<string, unknown> },
  mgmt_doubt: { system: MGMT_DOUBT_PROMPT, schema: MGMT_DOUBT_SCHEMA as unknown as Record<string, unknown> },
  old_news: { system: OLD_NEWS_PROMPT, schema: OLD_NEWS_SCHEMA as unknown as Record<string, unknown> },
  bubbles: { system: BUBBLE_PROMPT, schema: BUBBLE_SCHEMA as unknown as Record<string, unknown> },
  recheck: { system: RECHECK_PROMPT, schema: RECHECK_SCHEMA as unknown as Record<string, unknown> },
  invalidation: { system: INVALIDATION_PROMPT, schema: INVALIDATION_SCHEMA as unknown as Record<string, unknown> },
  rumor_check: { system: RUMOR_CHECK_PROMPT, schema: RUMOR_CHECK_SCHEMA as unknown as Record<string, unknown> },
  earnings_card: { system: EARN_PROMPT, schema: EARN_SCHEMA as unknown as Record<string, unknown> },
  filing_diff: { system: FILING_DIFF_PROMPT, schema: FILING_DIFF_SCHEMA as unknown as Record<string, unknown> },
  site_digest: { system: SITE_DIGEST_PROMPT, schema: SITE_DIGEST_SCHEMA as unknown as Record<string, unknown> },
  readthrough: { system: READTHROUGH_PROMPT, schema: READTHROUGH_SCHEMA as unknown as Record<string, unknown> },
  investigate_filing: { system: FILING_READ_PROMPT, schema: FILING_READ_SCHEMA as unknown as Record<string, unknown> },
  investigate_leads: { system: INVESTIGATE_LEADS_PROMPT, schema: INVESTIGATE_LEADS_SCHEMA as unknown as Record<string, unknown> },
  investigate_report: { system: INVESTIGATE_REPORT_PROMPT, schema: INVESTIGATE_REPORT_SCHEMA as unknown as Record<string, unknown> },
};

/**
 * The reply limit (thinking and answer together) where 16,000 is not enough. The lessons set reads every review, so it
 * grows: its replies had reached 14,600. 21,000 is the most the SDK sends without streaming.
 */
const MAX_TOKENS: Partial<Record<Purpose, number>> = { lessons: 21000 };

/** Models that accept the server-side refusal fallback. */
export const FALLBACK_MODELS = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

/** Pure: text with any half of a two-part character (an emoji cut by a length limit) replaced, because the API refuses a request that holds one. */
export const wellFormed = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");

/**
 * The system prompt's cache lasts an hour for the card-writing calls, from 11 Dec 2026. Research calls come minutes
 * apart, not seconds: over 8 to 10 Dec the five-minute cache was written again on 90 of 189 calls (a write costs 1.25
 * times the plain price, a read a twentieth). An hour's cache costs twice the plain price to write and would have been
 * written about 12 times. The rewrite after a fact check reads the same entry.
 */
const HOUR_CACHE: readonly Purpose[] = ["research", "rethink"];

/** Pure: the request for one call, the same whether it is sent now or in a half-price batch. */
export function requestFor({ model: chosen, effort, user: given, purpose = "research", images }: Parameters<CallModel>[0]) {
  const user = wellFormed(given);
  // Bulk purposes run on the cheaper model; the cost is priced on the model actually called.
  const model = modelFor(purpose, chosen);
  const { system, schema } = PROMPTS[purpose];
  return {
    model,
    max_tokens: MAX_TOKENS[purpose] ?? 16000,
    system: [{ type: "text" as const, text: system, cache_control: { type: "ephemeral" as const, ...(HOUR_CACHE.includes(purpose) ? { ttl: "1h" as const } : {}) } }],
    // Images (base64) go before the text, as the API recommends.
    // A PDF (a scanned one, with no text layer) goes as a document block.
    messages: [{ role: "user" as const, content: images?.length ? [...images.map((im) => im.mediaType === "application/pdf" ? ({ type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data: im.data } }) : ({ type: "image" as const, source: { type: "base64" as const, media_type: im.mediaType as "image/jpeg", data: im.data } })), { type: "text" as const, text: user }] : user }],
    output_config: { effort, format: { type: "json_schema" as const, schema } },
    // Adaptive thinking is these models' default; "summarized" only returns a summary of it, kept for the Research tab.
    thinking: { type: "adaptive" as const, display: "summarized" as const },
  };
}

/**
 * The reply read out of the API's message: its text, what it used and what it cost. `priceFactor` is 0.5 for a reply
 * that came back from a batch. Throws on a refused or cut-off reply, after recording what it cost.
 */
export async function readReply(resp: Anthropic.Beta.BetaMessage, model: string, purpose: Purpose, priceFactor = 1): Promise<ModelReply> {
  const usage = {
    input_tokens: resp.usage.input_tokens,
    output_tokens: resp.usage.output_tokens,
    cache_read_input_tokens: resp.usage.cache_read_input_tokens,
    cache_creation_input_tokens: resp.usage.cache_creation_input_tokens,
  };
  const full = callCost(model, usage);
  const costUsd = full === null ? null : Math.round(full * priceFactor * 1e4) / 1e4;
  const failed = resp.stop_reason === "refusal" ? "model refused the request" : resp.stop_reason === "max_tokens" ? "reply truncated (max_tokens)" : null;
  if (failed) {
    // A refused or cut-off reply is still charged. The caller only records spend for a reply it gets, so it is recorded here:
    // the daily cap and each job's own budget then count it.
    await import("./store").then(async (s) => s.logLlmCall({ etDate: (await import("../time")).toEt(new Date()).date, model, purpose, usage, costUsd, ok: false })).catch(() => undefined);
    throw new Error(failed);
  }
  const text = resp.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("");
  const thinking = resp.content.filter((b): b is Anthropic.Beta.BetaThinkingBlock => b.type === "thinking").map((b) => b.thinking).join("\n\n");
  await import("./thoughts").then(({ keepThought }) => keepThought(purpose, resp.model, thinking, text)).catch(() => undefined);
  return { text, stopReason: resp.stop_reason, modelServed: resp.model, usage, costUsd };
}

export const callResearchModel: CallModel = async (args) => {
  const base = requestFor(args), model = base.model;
  const client = new Anthropic(); // ANTHROPIC_API_KEY from the environment
  let resp: Anthropic.Beta.BetaMessage;
  try {
    resp = await client.beta.messages.create({ ...base, ...(FALLBACK_MODELS.has(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}) });
  } catch (err) {
    // If the account or platform rejects the refusal-fallback option, send the same request without it.
    const msg = err instanceof Error ? err.message : String(err);
    if (!(err instanceof Anthropic.BadRequestError) || !/fallback|beta/i.test(msg)) throw err;
    resp = await client.beta.messages.create(base);
  }
  return readReply(resp, model, args.purpose ?? "research");
};
