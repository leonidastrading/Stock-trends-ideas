/**
 * Fact check before a card is logged (Vadim, 9 Dec 2026: "maybe gemini should communicate to the scout things that are
 * factually wrong ... and then have scout rethink the card"). Another company's AI (the second opinion's provider,
 * Gemini with GEMINI_API_KEY) reads the draft card and every fact its writer was shown, and lists only what is factually
 * wrong: a number or date that differs from the facts, a claim they do not support, a rumor stated as fact, a fact
 * credited to the wrong source, arithmetic done wrong. It does not judge the trade. When it lists anything, the scout
 * gets one rewrite: it fixes each point, or keeps it and says why under unknowns ("Fact check: ..."). One round only.
 * The rewritten card then goes through every gate like any other; the draft, the list and both replies are stored
 * beside the card (fact_checks, append-only). With no other company's key, nothing is checked.
 *
 * Part of the version spec: changing these instructions is a rule change.
 */
import { z } from "zod";
import { query as q } from "../db";
import { toEt } from "../time";
import type { Card } from "./card";
import type { CallModel } from "./llm";
import { chatJson, opinionProvider, SECOND_OPINION_SHARE, type Provider } from "./second-opinion";

export const FACT_CHECK_KINDS = {
  wrong_number: "A number that differs from the facts",
  wrong_date: "A date or time that differs from the facts",
  unsupported: "A claim the facts do not support",
  rumor_as_fact: "A rumor or a single unverified source stated as fact",
  wrong_source: "A fact credited to the wrong source",
  bad_arithmetic: "A sum, percentage or comparison worked out wrong",
  contradicts_facts: "A statement the facts contradict",
} as const;
export type FactKind = keyof typeof FACT_CHECK_KINDS;

/**
 * The scout rewrites its card only for a serious point: something the facts show to be wrong (a number, a date, a
 * source, arithmetic, a contradiction, a rumor stated as fact). "unsupported" (the facts say nothing about it) is
 * recorded and shown but does not cause a rewrite (Vadim, 10 Dec 2026: "only when serious").
 */
export const RETHINK_WHEN = "a point of any kind except unsupported";
export const isSerious = (kind: string): boolean => kind !== "unsupported";

export const FACT_CHECK_PROMPT = `You check a stock research card that another AI wrote, for factual errors only. You are given the card and every fact its writer was shown when it wrote it, nothing later.

List each statement in the card that is factually wrong or not supported by what the writer was shown:
- wrong_number: a price, percentage, count or amount that differs from the facts;
- wrong_date: a date or time that differs from the facts;
- unsupported: a claim of fact that nothing in the facts supports;
- rumor_as_fact: a rumor, chat talk or a single unverified source stated as established;
- wrong_source: a fact credited to the wrong source (for example to Vadim, the person running the scout, when a bot, a chat, a stream or a website gave it);
- bad_arithmetic: a sum, a percentage or a comparison worked out wrong;
- contradicts_facts: a statement the facts contradict.

Only facts. Do not judge whether the trade is good, the reasoning, the odds, the timing or the risks, and do not list checks the writer should have made. An opinion, a forecast or a judgment is not an error. Do not flag something only because you know other facts: judge against what the writer was shown. Quote the card's words exactly in "quote", say what is wrong in "problem", and give what the facts say in "facts_say". If nothing is factually wrong, return an empty list. Plain words.`;

export const FACT_CHECK_SCHEMA = {
  type: "object", additionalProperties: false, required: ["errors"],
  properties: {
    errors: {
      type: "array", items: {
        type: "object", additionalProperties: false, required: ["quote", "kind", "problem", "facts_say"],
        properties: {
          quote: { type: "string", description: "the card's words, exactly" },
          kind: { type: "string", enum: Object.keys(FACT_CHECK_KINDS) },
          problem: { type: "string", description: "one sentence: what is wrong" },
          facts_say: { type: "string", description: "what the facts the writer was shown say, or \"nothing\"" },
        },
      },
    },
  },
} as const;

const replySchema = z.object({ errors: z.array(z.object({ quote: z.string().min(1), kind: z.enum(Object.keys(FACT_CHECK_KINDS) as [FactKind, ...FactKind[]]), problem: z.string().min(1), facts_say: z.string() })) });
export type FactError = z.infer<typeof replySchema>["errors"][number];

export function parseFactCheck(text: string): FactError[] {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("fact check reply is not valid JSON"); }
  const r = replySchema.safeParse(raw);
  if (!r.success) throw new Error(`fact check failed validation: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return r.data.errors.slice(0, 12);
}

const FACTS_MAX = 60_000;

/** Pure: what the checker is shown: the draft card in full, then the facts its writer had. */
export function buildFactCheckPrompt(card: Card, prompt: string, now: Date): string {
  const et = toEt(now);
  return [`THE CARD (draft, written ${et.date} ${et.hhmm} ET), as JSON:`, JSON.stringify(card, null, 1), "", "WHAT THE WRITER WAS SHOWN (every fact available when the card was written):", prompt.slice(0, FACTS_MAX)].join("\n");
}

/** How the scout is told to answer the list (part of the version). */
export const RETHINK_TEXT = `Before your card is logged, another company's AI checked it for factual errors against the facts above. It found the points below. For each one, check it against the facts yourself. Where it is right, fix the card: correct the number, date or source, or drop the claim; if that takes away the case, lower the confidence, change the catalyst or the time limit, or take the other side. Where it is wrong, keep your words and add one line to unknowns that starts "Fact check:" and says in a few words why the point does not hold. Do not add new claims that are not in the facts. Reply with the whole corrected card as JSON, in the same format.`;

/** Pure: the scout's rewrite request: its own prompt, its draft, and the list. */
export function buildRethinkPrompt(prompt: string, draftReply: string, errors: FactError[]): string {
  return [prompt, "", "YOUR DRAFT CARD:", draftReply, "", RETHINK_TEXT, "", "THE POINTS:", ...errors.map((e, i) => `${i + 1}. [${e.kind}] "${e.quote}": ${e.problem} The facts say: ${e.facts_say}`)].join("\n");
}

/** Pure: the gate note for a checked card. */
export function factCheckNote(provider: string, model: string, errors: FactError[], rewritten: boolean | null): string {
  if (!errors.length) return `fact check (${provider} ${model}): no factual errors found`;
  return `fact check (${provider} ${model}): ${errors.length} ${errors.length === 1 ? "point" : "points"} (${[...new Set(errors.map((e) => e.kind.replace(/_/g, " ")))].join(", ")}); ${rewritten ? "the scout checked each one and rewrote the card" : errors.some((e) => isSerious(e.kind)) ? "the rewrite failed, so the draft card stands" : "none serious (the facts say nothing on them), so the card was not rewritten"}`.slice(0, 500);
}

/**
 * How hard the other AI thinks on a fact check: low, from 11 Dec 2026 (Vadim, to cut the AI bill). At its default,
 * Gemini spent about 13,000 thinking tokens on each check for a reply of about 300: four fifths of the check's cost.
 */
export const FACT_CHECK_THINKING = "low" as const;

export interface FactCheckResult { provider: Provider; model: string; errors: FactError[]; input: string; reply: string; costUsd: number | null }

/** Ask the other company's AI to check the draft. Null when there is no other company's key, no time or no budget. */
/**
 * From 13 Dec 2026, at Vadim's instruction ("make the gate block a card whenever the checker errors"): a fact check
 * that was asked for and failed (an error such as Gemini's HTTP 402 when its prepaid credits ran out, or no answer in
 * time) holds the card back; it no longer counts as a pass (RYTM #1067 was promoted unchecked). A check skipped
 * because none is set up, today's budget for it is used or the run has no time left is not a failure.
 */
export const FACT_CHECK_REQUIRED = { since: "2026-12-13", rule: "a fact check that errors or does not answer in time holds the card back (not promoted)" } as const;
/** Switched off from 14 Dec 2026 (Vadim: "turn off gemini for now"; Gemini's prepaid credits ran out on 13 Dec, HTTP 402): no card is checked or held back for it. */
export const FACT_CHECK_ON: boolean = false;
export const FACT_CHECK_OFF = { since: "2026-12-14", rule: "the fact check is switched off: cards are not checked, and none is held back for it" } as const;
export const FACT_CHECK_FAILED_NOTE = "not promoted: the fact check did not run (the checker failed), so the card was not checked";

export async function checkFacts(card: Card, prompt: string, deps: { now: Date; env: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }, dailyCapUsd: number, timeoutMs: number): Promise<{ result: FactCheckResult } | { skipped: string; failed?: boolean }> {
  const p = opinionProvider(deps.env);
  if (p.id === "claude") return { skipped: "" };
  if (timeoutMs < 15_000) return { skipped: "fact check skipped: no time left in this run" };
  const store = await import("./store");
  const today = toEt(deps.now).date;
  if ((await store.spendOnPurpose(today, "fact_check")) >= Math.round(dailyCapUsd * SECOND_OPINION_SHARE * 100) / 100) return { skipped: "fact check skipped: today's budget for it is used" };
  const input = buildFactCheckPrompt(card, prompt, deps.now);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), timeoutMs); });
  try {
    const work = chatJson(p, deps.env, input, deps.fetchImpl ?? fetch, { system: FACT_CHECK_PROMPT, schema: FACT_CHECK_SCHEMA as unknown as Record<string, unknown>, name: "fact_check", thinking: FACT_CHECK_THINKING });
    work.catch(() => undefined);
    const r = await Promise.race([work, late]);
    if (r === "late") { await store.logLlmCall({ etDate: today, model: p.id, purpose: "fact_check", usage: null, costUsd: null, ok: false }); return { skipped: `fact check failed: no answer within ${Math.round(timeoutMs / 1000)} seconds`, failed: true }; }
    await store.logLlmCall({ etDate: today, model: r.model, purpose: "fact_check", usage: r.usage, costUsd: r.costUsd, ok: true });
    return { result: { provider: p, model: r.model, errors: parseFactCheck(r.text), input, reply: r.text, costUsd: r.costUsd } };
  } catch (e) {
    await store.logLlmCall({ etDate: today, model: p.id, purpose: "fact_check", usage: null, costUsd: null, ok: false }).catch(() => undefined);
    return { skipped: `fact check failed: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`, failed: true };
  } finally {
    clearTimeout(timer);
  }
}

/** The scout's one rewrite. Returns the reply text, or null when the call fails. */
export async function rethink(callModel: CallModel, model: string, effort: Parameters<CallModel>[0]["effort"], prompt: string, draftReply: string, errors: FactError[], etDate: string): Promise<{ input: string; text: string; costUsd: number | null } | null> {
  const store = await import("./store");
  const input = buildRethinkPrompt(prompt, draftReply, errors);
  try {
    const r = await callModel({ model, effort, user: input, purpose: "rethink" });
    await store.logLlmCall({ etDate, model, purpose: "rethink", usage: r.usage, costUsd: r.costUsd, ok: true });
    return { input, text: r.text, costUsd: r.costUsd };
  } catch {
    await store.logLlmCall({ etDate, model, purpose: "rethink", usage: null, costUsd: null, ok: false }).catch(() => undefined);
    return null;
  }
}

export interface StoredFactCheck { result: FactCheckResult; draft: Card; rewritten: boolean; rethinkInput: string | null; rethinkReply: string | null; rethinkCost: number | null }

export async function saveFactCheck(cardId: number, x: StoredFactCheck): Promise<void> {
  await q(`INSERT INTO fact_checks (card_id, provider, model, errors, draft, rewritten, check_input, check_reply, check_cost, rethink_input, rethink_reply, rethink_cost)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (card_id) DO NOTHING`,
  [cardId, x.result.provider.id, x.result.model, JSON.stringify(x.result.errors), JSON.stringify(x.draft), x.rewritten, x.result.input, x.result.reply, x.result.costUsd, x.rethinkInput, x.rethinkReply, x.rethinkCost]);
}
