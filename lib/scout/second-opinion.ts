/**
 * The second opinion (Vadim, 7 Dec 2026, from the Berkshire letters: "hire a second adviser paid only if the deal
 * dies"). Minutes after a card is written, a different AI reads the same facts the research step was shown and the
 * card it wrote, argues the call is wrong, and gives its own odds. It never changes a card, a track or a score: the
 * verdict is stored beside the card (table second_opinions, append-only) so the Scoreboard can show whether calls it
 * called broken did worse than calls it let stand. From the second freeze of 7 Dec 2026 it is also a gate: a card it
 * calls "broken" is logged but not promoted (opinionBeforeCard, asked before the card is logged).
 *
 * The other AI is from another company when a key is set (OPENAI_API_KEY, else GEMINI_API_KEY, else XAI_API_KEY),
 * because a second Claude shares the first one's blind spots; with none set, Claude does it with this prompt.
 * SECOND_OPINION_MODEL picks the model; without it the provider's model list is read and its strongest model chosen.
 */
import { z } from "zod";
import { query as q } from "../db";
import { toEt } from "../time";
import type { CallModel } from "./llm";

/** Cards written from this ET date get a second opinion. */
export const SECOND_OPINION_SINCE = "2026-12-07";
/** The share of the day's AI cap (Settings) the second opinions may use. */
export const SECOND_OPINION_SHARE = 0.15;
export const OPINIONS_PER_RUN = 10;

export const SECOND_OPINION_PROMPT = `You are the second opinion on a stock call that another AI wrote. Your job is to find what is wrong with it, the way an adviser paid only if the deal dies would. You are given the call and every fact its writer was shown when it wrote it, nothing later.

Check, and name what fails:
- Is the evidence real and dated, or does the case rest on a rumor (unnamed sources, a social post, another bot or channel repeating it)?
- Is it already in the price: has the stock moved, is the news widely reported, does the valuation already assume the good outcome?
- How many separate things must go right for it to pay, and how likely is each? The odds multiply.
- Is any claimed edge (a moat, dominance, pricing power) backed by a number?
- Does it rest on adjusted figures, a company that keeps issuing shares, or management's own forecast?
- Is the direction right for a stock that drifts up most years? A short needs a dated reason.
- Could it be right and still lose: an earnings date, the market or the sector?
Use only what you are given and general knowledge of how companies and markets work. Do not invent facts.

Reply with:
- verdict: "holds" (no serious flaw found), "weak" (it could work but a real flaw lowers the odds), or "broken" (a flaw that should have stopped the call: wrong facts, already priced, a rumor taken as fact, the wrong stock).
- confidence: your own probability, 0 to 100, that the call's first ticker in its stated direction beats SPY from its entry to its time limit. 50 is a coin flip. Be calibrated.
- strongest_objection: the single best reason it will not work, in one or two plain sentences.
- objections: up to five other problems, one short line each (an empty list when there are none).
- missing_check: the one fact that would settle it, which the writer did not check, in one sentence.
This is a record, not advice. Do not suggest a trade.`;

export const SECOND_OPINION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "confidence", "strongest_objection", "objections", "missing_check"],
  properties: {
    verdict: { type: "string", enum: ["holds", "weak", "broken"] },
    confidence: { type: "number", description: "0-100" },
    strongest_objection: { type: "string" },
    objections: { type: "array", items: { type: "string" } },
    missing_check: { type: "string" },
  },
} as const;

const opinionSchema = z.object({
  verdict: z.enum(["holds", "weak", "broken"]),
  confidence: z.number().min(0).max(100),
  strongest_objection: z.string().min(1).max(1200),
  objections: z.array(z.string()).max(12),
  missing_check: z.string().max(800),
});
export type Opinion = z.infer<typeof opinionSchema>;

export const VERDICT_LABEL: Record<Opinion["verdict"], string> = { holds: "holds up", weak: "weak", broken: "broken" };

/** Parse the reply (a JSON object, possibly wrapped in a code fence). */
export function parseOpinion(text: string): Opinion {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  let raw: unknown;
  try { raw = JSON.parse(t); } catch { throw new Error("second opinion reply is not valid JSON"); }
  const r = opinionSchema.safeParse(raw);
  if (!r.success) throw new Error(`second opinion failed validation: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return { ...r.data, objections: r.data.objections.slice(0, 5), confidence: Math.round(r.data.confidence) };
}

export interface Provider { id: "openai" | "gemini" | "xai" | "claude"; label: string; base?: string; keyVar?: string }

/** Which AI gives the second opinion: another company's when its key is set, else Claude. */
export function opinionProvider(env: NodeJS.ProcessEnv): Provider {
  if (env.OPENAI_API_KEY?.trim()) return { id: "openai", label: "OpenAI", base: "https://api.openai.com/v1", keyVar: "OPENAI_API_KEY" };
  if (env.GEMINI_API_KEY?.trim()) return { id: "gemini", label: "Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", keyVar: "GEMINI_API_KEY" };
  if (env.XAI_API_KEY?.trim()) return { id: "xai", label: "xAI Grok", base: "https://api.x.ai/v1", keyVar: "XAI_API_KEY" };
  return { id: "claude", label: "Claude" };
}

const version = (id: string) => Number(id.match(/(\d+(?:\.\d+)?)/)?.[1] ?? 0);

/** Pure: the strongest general model in a provider's model list (no mini, audio, image or preview models). */
export function pickModel(provider: Provider["id"], ids: string[]): string | null {
  const names = ids.map((i) => i.replace(/^models\//, ""));
  const rules: Record<string, { keep: RegExp; drop: RegExp; boost: RegExp; cut: RegExp }> = {
    openai: { keep: /^gpt-\d/, drop: /mini|nano|audio|realtime|image|tts|transcribe|search|instruct|chat|codex|oss|preview|embedding/i, boost: /pro|sol|astra/i, cut: /luna|terra/i },
    gemini: { keep: /^gemini-\d/, drop: /lite|image|tts|transcribe|speech|embedding|live|audio|exp|preview|nano|robotics|computer|native/i, boost: /pro/i, cut: /flash/i },
    xai: { keep: /^grok-\d/, drop: /image|vision|mini|imagine|code/i, boost: /heavy|reasoning/i, cut: /fast|non-reasoning/i },
  };
  const r = rules[provider];
  if (!r) return null;
  const rank = (n: string) => version(n) * 100 + (r.boost.test(n) ? 5 : 0) - (r.cut.test(n) ? 3 : 0) - (/\d{4}-?\d{2}-?\d{2}|-\d{3,4}$/.test(n) ? 1 : 0);
  const ok = names.filter((n) => r.keep.test(n) && !r.drop.test(n)).sort((a, b) => rank(b) - rank(a) || a.localeCompare(b));
  return ok[0] ?? null;
}

/**
 * A one-word question to each of the best few models, to see which the key can use (paid billing opens the pro
 * models a free key gets no quota for). Status and the first words of any error only; the key is never logged.
 */
export async function probeGemini(env: NodeJS.ProcessEnv, f: typeof fetch = fetch, tries = 4): Promise<string[]> {
  const p = opinionProvider(env);
  if (p.id !== "gemini") return [`gemini probe: no GEMINI_API_KEY set (provider ${p.id})`];
  const auth = { authorization: `Bearer ${env.GEMINI_API_KEY!.trim()}` };
  const list = await f(`${p.base}/models`, { headers: auth });
  if (!list.ok) return [`gemini probe: model list HTTP ${list.status}`];
  let ids = (((await list.json()) as { data?: Array<{ id: string }> }).data ?? []).map((d) => d.id.replace(/^models\//, ""));
  const out: string[] = [];
  for (let i = 0; i < tries; i++) {
    const m = pickModel("gemini", ids);
    if (!m) break;
    ids = ids.filter((x) => x !== m);
    const res = await f(`${p.base}/chat/completions`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ model: m, messages: [{ role: "user", content: "Reply with the one word: ok" }] }), signal: AbortSignal.timeout(60_000) });
    out.push(`gemini probe ${m}: ${res.ok ? "OK" : `HTTP ${res.status} ${(await res.text()).replace(/\s+/g, " ").slice(0, 160)}`}`);
  }
  return out;
}

/**
 * List prices for the estimate in the AI spend log, $ per million tokens. Gemini's is the price of the model the scout
 * is served (gemini-4-carbon: $4 in, $20 out since 1 Dec 2026, when its launch discount ended). At the old $2 and $12
 * the log showed $4.24 for 10 Dec against about $7 on Google's bill, so the daily cap let more through than it said.
 */
const PRICE: Record<string, { input: number; output: number }> = { openai: { input: 2.5, output: 15 }, gemini: { input: 4, output: 20 }, xai: { input: 3, output: 15 } };

let chosen: { provider: string; model: string } | null = null;
/**
 * Models the provider refused (listed, but "no longer available to new users", or no quota left on this key's plan),
 * for the rest of Google's day (quotas reset at midnight Pacific): a model out of today's free quota is asked again tomorrow.
 */
const refusedOn = new Map<string, string>();
const pacificDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
const refused = { has: (m: string) => refusedOn.get(m) === pacificDay(), add: (m: string) => void refusedOn.set(m, pacificDay()) };
/** The wait before asking again after an overloaded reply (503), times the attempt; tests set it to 0. */
export const BUSY = { waitMs: 3000 };

async function modelFor(p: Provider, env: NodeJS.ProcessEnv, f: typeof fetch, fresh = false, busy: Set<string> = new Set()): Promise<string> {
  const set = env.SECOND_OPINION_MODEL?.trim();
  if (set) return set;
  if (!fresh && chosen?.provider === p.id) return chosen.model;
  const res = await f(`${p.base}/models`, { headers: { authorization: `Bearer ${env[p.keyVar!]!.trim()}` } });
  if (!res.ok) throw new Error(`${p.label} model list: HTTP ${res.status}`);
  const body = (await res.json()) as { data?: Array<{ id: string }> };
  const ok = (body.data ?? []).map((d) => d.id).filter((id) => !refused.has(id.replace(/^models\//, "")));
  // Overloaded models are skipped for this one card only; when every model is busy, the best is asked again.
  const m = pickModel(p.id, ok.filter((id) => !busy.has(id.replace(/^models\//, "")))) ?? pickModel(p.id, ok);
  if (!m) throw new Error(`${p.label}: no suitable model in its list (set SECOND_OPINION_MODEL)`);
  chosen = { provider: p.id, model: m };
  return m;
}

/** One call to an OpenAI-style chat endpoint (OpenAI, Gemini's and xAI's compatible ones), JSON reply. */
/** What to ask the other company's AI: its instructions and the JSON shape of its reply (the second opinion by default). */
export interface Ask { system: string; schema: Record<string, unknown>; name: string; /** How hard the other AI thinks before it answers (its own default when left out). */ thinking?: "low" | "medium" | "high" }
const OPINION_ASK: Ask = { system: SECOND_OPINION_PROMPT, schema: SECOND_OPINION_SCHEMA as unknown as Record<string, unknown>, name: "second_opinion" };

export async function chatJson(p: Provider, env: NodeJS.ProcessEnv, user: string, f: typeof fetch, ask: Ask = OPINION_ASK): Promise<{ text: string; model: string; usage: { input_tokens: number; output_tokens: number }; costUsd: number | null }> {
  const post = (model: string, thinking: Ask["thinking"]) => f(`${p.base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env[p.keyVar!]!.trim()}` },
    body: JSON.stringify({ model, messages: [{ role: "system", content: ask.system }, { role: "user", content: user }], response_format: { type: "json_schema", json_schema: { name: ask.name, strict: true, schema: ask.schema } }, ...(thinking ? { reasoning_effort: thinking } : {}) }),
    signal: AbortSignal.timeout(180_000),
  });
  // A model that refuses the thinking setting itself (a 400 that names it) is asked again at its own default, so the
  // check still happens; the log line says so, because that reply costs what the default thinking costs.
  const send = async (model: string) => {
    const res = await post(model, ask.thinking);
    if (!ask.thinking || res.status !== 400 || !/reasoning|thinking/i.test(await res.clone().text().catch(() => ""))) return res;
    console.warn(`${p.label} ${model}: refused reasoning_effort "${ask.thinking}"; asked again at its default thinking`);
    return post(model, undefined);
  };
  let model = await modelFor(p, env, f);
  let res = await send(model);
  // A listed model the provider refuses (retired, closed to new users, or out of quota on this key's plan, as on 7 Dec
  // 2026 with gemini-4-argon and gemini-4-carbon) is skipped for the rest of the day. A busy one (503 overloaded, as on
  // 8 Dec, or a per-minute rate limit) is skipped for this card only, after a short wait that grows each time. Up to ten
  // tries, enough to reach the older models when the newer ones are out of today's quota.
  const busy = new Set<string>(), pinned = !!env.SECOND_OPINION_MODEL?.trim();
  for (let i = 0; i < 10 && !res.ok; i++) {
    const why = res.status === 429 || res.status === 400 ? await res.clone().text().catch(() => "") : "";
    const wait = res.status === 503 || (res.status === 429 && /PerMinute/i.test(why));
    // A 400 saying the model cannot take this request (gemini-3.5-transcribe on 9 Dec: "Developer instruction is not enabled") is gone too.
    const gone = !wait && (res.status === 404 || res.status === 403 || (res.status === 429 && /quota|plan|billing/i.test(why)) || (res.status === 400 && /not enabled|not supported|unsupported/i.test(why)));
    if ((!gone && !wait) || (gone && pinned)) break;
    if (gone) refused.add(model); else { busy.add(model); await new Promise((r) => setTimeout(r, BUSY.waitMs * (i + 1))); }
    if (!pinned) model = await modelFor(p, env, f, true, busy);
    res = await send(model);
  }
  if (!res.ok) throw new Error(`${p.label} ${model}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { model?: string; choices?: Array<{ message?: { content?: string | null; refusal?: string | null } }>; usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } };
  const msg = body.choices?.[0]?.message;
  if (!msg?.content) throw new Error(`${p.label} ${model}: empty reply${msg?.refusal ? ` (refused: ${msg.refusal.slice(0, 120)})` : ""}`);
  // Gemini leaves its thinking out of completion_tokens but bills it as output: it is the rest of total_tokens.
  const inTok = body.usage?.prompt_tokens ?? 0, outTok = body.usage?.completion_tokens ?? 0;
  const thinking = Math.max(0, (body.usage?.total_tokens ?? 0) - inTok - outTok);
  const usage = { input_tokens: inTok, output_tokens: outTok + thinking, ...(thinking ? { thinking_tokens: thinking } : {}) };
  const pr = PRICE[p.id];
  return { text: msg.content, model: body.model ?? model, usage, costUsd: pr ? Math.round(((usage.input_tokens * pr.input + usage.output_tokens * pr.output) / 1e6) * 1e4) / 1e4 : null };
}

export interface OpinionCard {
  id: number; createdAt: string; direction: string; primaryTicker: string; status: string; timeLimitDays: number; prompt: string | null;
  card: { title: string; thesis?: string; observation: string; why_not_priced: string; catalyst: { what: string; date: string }; invalidation: string; confidence: number; unknowns: string[]; must_go_right?: string[]; evidence: Array<{ source: string; metric: string; value: string; as_of: string }>; tickers: Array<{ symbol: string; company?: string }> };
}

/** The most of the research prompt passed on (characters); the facts come first in it, the rest is background. */
const FACTS_MAX = 60_000;

/** Pure: what the second opinion is shown: the call, then the facts its writer had. */
export function buildOpinionPrompt(c: OpinionCard): string {
  const k = c.card;
  const L = [
    `THE CALL (${c.id ? `card #${c.id}, ` : ""}written ${toEt(new Date(c.createdAt)).date} ${toEt(new Date(c.createdAt)).hhmm} ET): ${c.direction.toUpperCase()} ${c.primaryTicker}${k.tickers[0]?.company ? ` (${k.tickers[0].company})` : ""}, time limit ${c.timeLimitDays} days, the writer's confidence ${k.confidence}/100${c.status === "late" ? "; the code marked it late" : ""}.`,
    `Title: ${k.title}`,
    k.thesis ? `Thesis: ${k.thesis}` : "",
    `Observation: ${k.observation}`,
    `Why the writer says the market is missing it: ${k.why_not_priced}`,
    `Catalyst: ${k.catalyst.what} (${k.catalyst.date})`,
    `Invalidation: ${k.invalidation}`,
    k.must_go_right?.length ? `What the writer says must go right: ${k.must_go_right.join("; ")}` : "",
    k.unknowns.length ? `Unknowns the writer listed: ${k.unknowns.join("; ")}` : "",
    `Evidence the writer cited: ${k.evidence.map((e) => `[${e.source}] ${e.metric} = ${e.value} (${e.as_of})`).join("; ") || "none"}`,
    "",
    "WHAT THE WRITER WAS SHOWN (every fact available when the call was written):",
    (c.prompt ?? "(not recorded)").slice(0, FACTS_MAX),
  ];
  return L.filter((s) => s !== "").join("\n");
}

export interface OpinionDeps { callModel: CallModel; now: Date; env: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }

export interface OpinionResult { opinion: Opinion; provider: Provider; model: string; user: string; replyText: string; costUsd: number | null }

/** One second opinion: the call to the other AI, logged in the AI spend. Throws on a failed call or an unusable reply. */
export async function getOpinion(c: OpinionCard, deps: OpinionDeps, model: string): Promise<OpinionResult> {
  const store = await import("./store");
  const today = toEt(deps.now).date;
  const p = opinionProvider(deps.env);
  const user = buildOpinionPrompt(c);
  let reply: { text: string; model: string; usage: unknown; costUsd: number | null };
  try {
    if (p.id === "claude") {
      const x = await deps.callModel({ model, effort: "medium", user, purpose: "second_opinion" });
      reply = { text: x.text, model: x.modelServed, usage: x.usage, costUsd: x.costUsd };
    } else reply = await chatJson(p, deps.env, user, deps.fetchImpl ?? fetch);
  } catch (e) {
    await store.logLlmCall({ etDate: today, model: chosen?.model ?? p.id, purpose: "second_opinion", usage: null, costUsd: null, ok: false }).catch(() => undefined);
    throw e;
  }
  await store.logLlmCall({ etDate: today, model: reply.model, purpose: "second_opinion", usage: reply.usage, costUsd: reply.costUsd, ok: true });
  return { opinion: parseOpinion(reply.text), provider: p, model: reply.model, user, replyText: reply.text, costUsd: reply.costUsd };
}

/** Store an opinion beside its card (once). */
export async function saveOpinion(cardId: number, cardConfidence: number, r: OpinionResult): Promise<void> {
  const o = r.opinion;
  await q(`INSERT INTO second_opinions (card_id, provider, model, verdict, confidence, card_confidence, strongest_objection, objections, missing_check, input_text, reply_text, cost_usd)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (card_id) DO NOTHING`,
  [cardId, r.provider.id, r.model, o.verdict, o.confidence, cardConfidence, o.strongest_objection, JSON.stringify(o.objections), o.missing_check, r.user, r.replyText, r.costUsd]);
}

/**
 * Pure: the note on a card the second opinion called broken (it is posted, not promoted). "fully": it passed every
 * other check, so the other AI is the whole reason; "partly": other checks held it back too.
 */
export const brokenNote = (r: Pick<OpinionResult, "provider" | "model" | "opinion">, alsoHeldBack: boolean) =>
  (alsoHeldBack
    ? `not promoted, partly because of ${r.provider.label}: it called the card broken (${r.model}), and other checks held it back too (see the other notes): ${r.opinion.strongest_objection}`
    : `not promoted, fully because of ${r.provider.label}: it called the card broken (${r.model}); it passed every other check: ${r.opinion.strongest_objection}`).slice(0, 700);

/**
 * Whether a "broken" second opinion holds a card back. Off from 9 Dec 2026 (Vadim: "it feels like if it were up gemini
 * every card would be rejected and we would have no trades"): in its first two days Gemini called 89 cards broken and
 * 51 weak, none sound, and the cards it vetoed did no worse. The opinion is still written for every card, as a record
 * (the background job), so the veto can be judged and switched back on if its broken calls turn out to do worse.
 */
export const SECOND_OPINION_VETO = false;

/**
 * The second opinion as a gate (Vadim, 7 Dec 2026: "can make a card still just dont promote it if gemini rejects it"):
 * asked before a card that would be tracked is logged; "broken" means the card is logged but not promoted. Only another
 * company's AI is a gate: with no OpenAI, Gemini or xAI key, Claude's opinion is a record only. When it
 * cannot be had in time, or today's budget for it is used, the card goes ahead as gated and says so; the background
 * job then gives it its opinion as a record only.
 */
export async function opinionBeforeCard(c: OpinionCard, deps: OpinionDeps, model: string, dailyCapUsd: number, timeoutMs: number): Promise<{ result: OpinionResult } | { skipped: string }> {
  // The gate is another company's AI ("if gemini rejects it"): with no key set, Claude's opinion comes later, as a record only.
  if (opinionProvider(deps.env).id === "claude") return { skipped: "" };
  if (timeoutMs < 15_000) return { skipped: "second opinion skipped: no time left in this run" };
  const store = await import("./store");
  const today = toEt(deps.now).date;
  if ((await store.spendOnPurpose(today, "second_opinion")) >= Math.round(dailyCapUsd * SECOND_OPINION_SHARE * 100) / 100) return { skipped: "second opinion skipped: today's budget for it is used" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), timeoutMs); });
  try {
    const work = getOpinion(c, deps, model);
    work.catch(() => undefined);
    const r = await Promise.race([work, late]);
    return r === "late" ? { skipped: `second opinion skipped: no answer within ${Math.round(timeoutMs / 1000)} seconds` } : { result: r };
  } catch (e) {
    return { skipped: `second opinion failed: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The second opinion is switched off from 11 Dec 2026 (Vadim, to cut the AI bill: about $2.60 a day at Gemini's price).
 * It had been a record only since 9 Dec, so no card changes; the opinions already written stay. Set to true to resume.
 */
export const SECOND_OPINION_ON: boolean = false;

/** Give the cards written since SECOND_OPINION_SINCE that have none their second opinion, newest first. */
export async function runSecondOpinions(deps: OpinionDeps, deadline = Date.now() + 240_000, on = SECOND_OPINION_ON): Promise<string> {
  if (!on) return "second opinions: switched off on 11 Dec 2026 (they were a record only; the ones already written stay)";
  const store = await import("./store");
  const settings = await store.loadSettings();
  if (!settings.enabled) return "second opinions: the scout is switched off";
  const today = toEt(deps.now).date;
  const p = opinionProvider(deps.env);
  const due = await q(`SELECT c.id, c.created_at, c.direction, c.primary_ticker, c.status, c.time_limit_days, c.prompt, c.card FROM cards c
    WHERE c.created_at >= ($1::date + time '05:00') AND NOT EXISTS (SELECT 1 FROM second_opinions s WHERE s.card_id = c.id)
    ORDER BY c.id DESC LIMIT $2`, [SECOND_OPINION_SINCE, OPINIONS_PER_RUN * 2]);
  if (!due.length) return `second opinions (${p.label}): none waiting`;
  const budget = Math.round(settings.dailyCapUsd * SECOND_OPINION_SHARE * 100) / 100;
  let written = 0, failed = 0, cost = 0, lastError = "";
  for (const r of due) {
    if (written >= OPINIONS_PER_RUN || Date.now() > deadline) break;
    if ((await store.spendOnPurpose(today, "second_opinion")) >= budget) return `second opinions (${p.label}): ${written} written; today's budget for them ($${budget.toFixed(2)}) is used, the rest wait`;
    if ((await store.spendOn(today)).cost >= settings.dailyCapUsd) return `second opinions (${p.label}): ${written} written; the daily AI cap is reached, the rest wait`;
    const c: OpinionCard = { id: Number(r.id), createdAt: new Date(r.created_at).toISOString(), direction: r.direction, primaryTicker: r.primary_ticker, status: r.status, timeLimitDays: Number(r.time_limit_days), prompt: r.prompt, card: r.card };
    try {
      const got = await getOpinion(c, deps, settings.model);
      await saveOpinion(c.id, c.card.confidence, got);
      written++; cost += got.costUsd ?? 0;
    } catch (e) {
      failed++; lastError = e instanceof Error ? e.message.slice(0, 200) : String(e);
    }
  }
  return `second opinions (${p.label}${chosen ? ` ${chosen.model}` : ""}): ${written} written${written ? ` (about $${cost.toFixed(2)})` : ""}${failed ? `, ${failed} failed (${lastError})` : ""}`;
}
