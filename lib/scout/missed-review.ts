/**
 * Missed-move reviews: the other half of the loss reviews. When a closed paper trade made far less than the stock went
 * on to give in the card's direction (the best point since the entry, from the never-exit study, is MISSED_TRIGGER_PTS
 * or more above what the trade closed at), the scout researches why and writes it down once: a cause from a fixed list,
 * whether the bigger move could have been seen when the card was written, a paragraph, what the card missed, and one
 * lesson. Example: card #50 (MOD) closed the day after its Investor Day at +6%; the stock was +59% two weeks later.
 *
 * Added 9 Dec 2026 (Vadim: "C and missed winner"). The lessons step (lib/scout/lessons.ts) reads these beside the loss
 * reviews, so the instructions below are part of the version spec: changing them is a rule change. A review never
 * changes a card, a track or a score. Each review is stored with the exact text the model was shown. Append-only.
 */
import { z } from "zod";
import { SECTORS, type Sector } from "@/config/scout";
import type { MarketData } from "../alpaca";
import { query as q } from "../db";
import { addDays, toEt } from "../time";
import { earningsGap, earningsPlay, reportDatesFor } from "./earnings-gap";
import type { CallModel } from "./llm";
import { pricePath, reviewBudget, reviewSpend, type PricePath } from "./loss-review";
import type { StoredCard } from "./store";

/** A closed trade is reviewed when the stock's best point since entry is this many points above what the trade made. */
export const MISSED_TRIGGER_PTS = 20;
export const MISSED_REVIEWS_PER_RUN = 6;
/** Raise when the instructions or inputs change: a card may then be reviewed again, beside its earlier review. */
export const MISSED_REVIEW_VERSION = 1;

export const MISSED_CAUSES = {
  closed_on_catalyst: "The trade closed on the catalyst day; the real move came later",
  time_limit_too_short: "The move came after the card's time limit",
  wrong_catalyst: "The card named the wrong event or date as its catalyst",
  understated: "The card was right but far too small about the size of the move",
  gave_back: "The stock got there inside the trade and gave it back before the close",
  other_reason: "The stock moved for a reason the card did not name",
  market_or_sector: "The market or the sector carried it",
  no_clear_reason: "No clear reason found",
} as const;
export type MissedCause = keyof typeof MISSED_CAUSES;

export const MISSED_REVIEW_PROMPT = `You examine a paper trade that was right but made far too little: after its entry the stock moved at least ${MISSED_TRIGGER_PTS} points further in the card's direction than the trade captured, either after the trade closed or inside the trade before the stock gave it back. Work out why the card missed the bigger move, using only what you are given: the card as it was written, the trade's entry and close, the prices of the stock, the market (SPY) and its sector fund, where the earnings report fell, and the headlines and web results around the move.

Be exact about time. Separate what could have been known on the day the card was written from what only happened afterwards: a move caused by news no one could have expected is not a mistake in the card. Do not invent facts. If the material does not explain the move, say so and choose "no_clear_reason".

Reply with:
- cause: the single main cause, one of:
  closed_on_catalyst (the trade closed the day after the card's catalyst, the rule before 22 Nov 2026, and the move came later),
  time_limit_too_short (the trade ran to its time limit and the move came after it),
  wrong_catalyst (the card named an event or date as its catalyst, but the move came from a different, later event the card could have named),
  understated (the card's thesis was right and the move came for its reasons, but the card's own target, confidence or time limit was far too small for it),
  gave_back (the stock reached the big move inside the trade, then gave it back before the trade closed),
  other_reason (the stock moved for a reason the card did not name),
  market_or_sector (the stock rose or fell with the market or its sector; the card's own story played little part),
  no_clear_reason.
- knowable_when_written: "yes" (the bigger move or its cause was visible in public information on the card's date), "partly", or "no".
- paragraph: one plain-English paragraph of 80 to 160 words on what the card missed, with the dates and numbers that show it: what the card expected, when the trade closed and at what result, what moved the stock afterwards or at its best, and how much of it was the market or sector.
- what_the_card_missed: one sentence on what the card overlooked or got wrong; "nothing: ..." when the move came from something not knowable.
- lesson: one sentence stating a general, checkable rule about how such a card should be written (its catalyst, its time limit, its confidence, what to name) that would have captured more of this move on similar trades; "none" when there is no fair lesson. The trade itself runs at a fixed size with no stop to its time limit, so do not ask for an exit, a stop or a position size.
- evidence: up to three headlines that support the account, with their date and source.
This is a record for the trader, not advice. Do not suggest a new trade.`;

export const missedReviewSchema = z.object({
  cause: z.enum(Object.keys(MISSED_CAUSES) as [MissedCause, ...MissedCause[]]),
  knowable_when_written: z.enum(["yes", "partly", "no"]),
  paragraph: z.string().min(40).max(1600),
  what_the_card_missed: z.string().min(1).max(500),
  lesson: z.string().min(1).max(400),
  evidence: z.array(z.object({ date: z.string(), source: z.string(), headline: z.string() })),
});
export type MissedReview = z.infer<typeof missedReviewSchema>;

export const MISSED_REVIEW_SCHEMA = {
  type: "object", additionalProperties: false, required: ["cause", "knowable_when_written", "paragraph", "what_the_card_missed", "lesson", "evidence"],
  properties: {
    cause: { type: "string", enum: Object.keys(MISSED_CAUSES) },
    knowable_when_written: { type: "string", enum: ["yes", "partly", "no"] },
    paragraph: { type: "string", description: "one paragraph, 80 to 160 words, with dates and numbers" },
    what_the_card_missed: { type: "string", description: "one sentence" },
    lesson: { type: "string", description: "one sentence: a general, checkable rule about how such a card should be written; or \"none\"" },
    evidence: { type: "array", description: "up to three headlines", items: { type: "object", additionalProperties: false, required: ["date", "source", "headline"], properties: { date: { type: "string" }, source: { type: "string" }, headline: { type: "string" } } } },
  },
} as const;

export function parseMissedReview(text: string): MissedReview {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("missed-move review reply is not valid JSON"); }
  const r = missedReviewSchema.safeParse(raw);
  if (!r.success) throw new Error(`missed-move review failed validation: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return { ...r.data, evidence: r.data.evidence.slice(0, 3) };
}

export interface MissedInputs {
  card: Pick<StoredCard, "id" | "createdAt" | "direction" | "primaryTicker" | "sector" | "status" | "timeLimitDays" | "card">;
  entry: { date: string; price: number };
  exit: { date: string; price: number; reason: string | null; pct: number };
  best: { date: string; pct: number };
  deadline: string | null;
  path: PricePath; sectorEtf: string;
  earnings: { report: string | null; basis: string | null; daysFromCard: number | null; insideLimit: boolean | null; play: boolean | null };
  headlines: Array<{ ts: string; headline: string; source: string }>;
  web: Array<{ title: string; snippet: string; age: string; url: string }>;
}

/** Pure: everything the model is shown (also stored with the review). */
export function buildMissedPrompt(x: MissedInputs, today: string): string {
  const k = x.card.card, c = x.card;
  const cardDate = toEt(new Date(c.createdAt)).date;
  const d = x.path.days;
  const near = (date: string | null, r: number) => { const i = date ? d.findIndex((p) => p.date >= date) : -1; return i < 0 ? [] : Array.from({ length: 2 * r + 1 }, (_, j) => i - r + j); };
  const keep = new Set<number>(d.length <= 40 ? d.map((_, i) => i) : [0, 1, 2, 3, 4, ...near(x.exit.date, 3), ...near(x.deadline, 2), ...near(x.best.date, 3), d.length - 3, d.length - 2, d.length - 1].filter((i) => i >= 0 && i < d.length));
  const mark = (date: string) => [date === x.exit.date ? " (trade closed)" : "", date === x.deadline ? " (time limit)" : "", date === x.best.date ? " (best close)" : ""].join("");
  const L = [
    `Today: ${today}. Card #${c.id}, written ${cardDate}: ${c.direction.toUpperCase()} ${c.primaryTicker} (${c.sector.replace(/_/g, " ")}; ${c.status.replace("_", " ")}).`,
    `Title: ${k.title}`,
    k.thesis ? `Thesis: ${k.thesis}` : "",
    `What the card observed: ${k.observation}`,
    `Why the card said the market was missing it: ${k.why_not_priced}`,
    `Catalyst: ${k.catalyst.what} (date ${k.catalyst.date})`,
    `Invalidation: ${k.invalidation}`,
    `Time limit: ${c.timeLimitDays} days. Confidence ${k.confidence}/100. Scores (0-10): novelty ${k.scores.novelty}, materiality ${k.scores.materiality}, evidence ${k.scores.breadth_of_evidence}, early ${k.scores.lateness}.`,
    k.unknowns?.length ? `Unknowns the card listed: ${k.unknowns.join("; ")}` : "",
    "",
    "The trade (paper; moves signed so positive = with the card):",
    `- Entry ${x.entry.date} at ${x.entry.price}. Closed ${x.exit.date} at ${x.exit.price} (${(x.exit.reason ?? "exit").replace(/_/g, " ")}): ${x.exit.pct}%.${x.deadline ? ` The card's time limit ran to ${x.deadline}.` : ""}`,
    `- Best point since the entry: ${x.best.pct}% on ${x.best.date}, ${x.best.date > x.exit.date ? "after the trade closed" : "inside the trade"}. Left on the table: ${Math.round((x.best.pct - x.exit.pct) * 10) / 10} points.`,
    `- From the entry to the best point: SPY ${x.path.spyPct ?? "n/a"}%, the sector fund ${x.sectorEtf} ${x.path.sectorPct ?? "n/a"}% (plain moves, not signed).`,
    `- Earnings: ${x.earnings.report ? `report ${x.earnings.report} (${x.earnings.basis}), ${x.earnings.daysFromCard} days after the card was written, ${x.earnings.insideLimit ? "inside" : "after"} the time limit; ${x.earnings.play ? "the card's catalyst is the report" : "the card's catalyst is not the report"}` : "no earnings report on file after the card"}.`,
    "",
    "Daily closes (date close: trade's move since entry / that day's move for the trade):",
    ...d.flatMap((r, i) => (keep.has(i) ? [`- ${r.date} ${r.close}: ${r.tradePct}% / ${r.dayPct}%${mark(r.date)}`] : keep.has(i - 1) ? ["- ..."] : [])),
    "",
    `Headlines tagged ${c.primaryTicker} from the day before the close to just after the best point (oldest first):`,
    ...(x.headlines.length ? x.headlines.map((h) => `- ${toEt(new Date(h.ts)).date} [${h.source}] ${h.headline}`) : ["- none found"]),
    ...(x.web.length ? ["", "Web results on the move:", ...x.web.map((w) => `- ${w.title}${w.age ? ` (${w.age})` : ""}: ${w.snippet.slice(0, 300)}`)] : []),
  ];
  return L.filter((s, i, a) => s !== "" || a[i - 1] !== "").join("\n");
}

/** Pure: the closed trade's own result, signed (positive = with the card). */
export const closedPct = (direction: "long" | "short", entry: number, exit: number) => Math.round((direction === "long" ? 1 : -1) * (exit / entry - 1) * 1000) / 10;

export interface MissedReviewDeps { data: MarketData | null; callModel: CallModel; now: Date; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; /** When given, reviews are asked for in half-price batches and written when the answers are back. */ batch?: import("./batch").BatchApi }

/** What a review needs besides the model's reply: kept with a batch request so the review can be written when the answer is back. */
interface MissedAsk { cardId: number; symbol: string; direction: string; entryDate: string; exitDate: string; exitReason: string | null; exitPct: number; bestPct: number; bestDate: string }

const DUE = `FROM call_excursions x JOIN tracks t ON t.card_id = x.card_id
  WHERE t.exit_date IS NOT NULL AND t.entry_price > 0 AND t.exit_price > 0 AND t.price_check IS NULL
    AND x.max_gain_pct - (CASE WHEN t.direction = 'long' THEN 1 ELSE -1 END) * (t.exit_price / t.entry_price - 1) * 100 >= $1
    AND NOT EXISTS (SELECT 1 FROM track_events e WHERE e.card_id = x.card_id AND e.kind = 'excluded')
    AND NOT EXISTS (SELECT 1 FROM missed_reviews r WHERE r.card_id = x.card_id AND r.prompt_version = $2)`;

/** Review the closed trades that left a big move on the table and have no review yet, a few a run. */
export async function runMissedReviews(deps: MissedReviewDeps, deadline = Date.now() + 200_000): Promise<string> {
  if (!deps.data) return "missed-move reviews: waiting for market data (Alpaca keys)";
  const store = await import("./store");
  const settings = await store.loadSettings();
  if (!settings.enabled) return "missed-move reviews: the scout is switched off";
  const today = toEt(deps.now).date;
  const due = await q(`SELECT x.card_id, x.max_gain_pct, x.max_gain_date::text AS best_date ${DUE} ORDER BY x.max_gain_date DESC NULLS LAST, x.card_id DESC LIMIT $3`, [MISSED_TRIGGER_PTS, MISSED_REVIEW_VERSION, MISSED_REVIEWS_PER_RUN * 3]);
  const waiting = due.length ? Number((await q(`SELECT count(*)::int AS n ${DUE}`, [MISSED_TRIGGER_PTS, MISSED_REVIEW_VERSION]))[0]?.n ?? 0) : 0;
  const budget = reviewBudget(settings.dailyCapUsd);
  let written = 0, failed = 0, lastError = "", cost = 0, asked = 0;
  // An item that failed several times in a row rests a day instead of being sent again on every run.
  const { resting, noteFailure } = await import("./retry-guard");

  const write = async (a: MissedAsk, prompt: string, reply: { text: string; modelServed?: string; costUsd: number | null }) => {
    const v = parseMissedReview(reply.text);
    await q(`INSERT INTO missed_reviews (card_id, prompt_version, symbol, direction, entry_date, exit_date, exit_reason, exit_pct, best_pct, best_date, cause, knowable, paragraph, missed, lesson, evidence, input_text, model, cost_usd)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) ON CONFLICT (card_id, prompt_version) DO NOTHING`,
    [a.cardId, MISSED_REVIEW_VERSION, a.symbol, a.direction, a.entryDate, a.exitDate, a.exitReason, a.exitPct, a.bestPct, a.bestDate, v.cause, v.knowable_when_written, v.paragraph, v.what_the_card_missed, v.lesson, JSON.stringify(v.evidence), prompt, reply.modelServed || settings.model, reply.costUsd]);
    written++; cost += reply.costUsd ?? 0;
  };

  // Batch answers that are back are written first; a card whose request is still out is not asked about again.
  const batch = deps.batch ? await import("./batch") : null;
  let out = new Set<string>();
  if (batch && deps.batch) {
    const got = await batch.begin<MissedAsk>("missed_review", deps.batch, today);
    out = got.out;
    for (const f of got.failed) { failed++; lastError = f.error.slice(0, 160); await noteFailure("missed_review", f.key, f.error); }
    for (const r of got.ready) {
      try { await write(r.payload, r.userText, r.reply); await batch.done(r.id); }
      catch (e) { failed++; lastError = e instanceof Error ? e.message.slice(0, 160) : String(e); await batch.done(r.id, lastError); await noteFailure("missed_review", r.key, lastError); }
    }
  }
  const pending = async () => (batch ? batch.pendingCost(["loss_review", "missed_review", "lessons"]) : 0);
  const sent = async () => (batch && deps.batch ? batch.sendHeld("missed_review", deps.batch) : 0);
  const tail = () => `${asked ? `, ${asked} asked for at half price (the answers come back within the hour, usually)` : ""}${out.size ? `, ${out.size} asked for earlier and still out` : ""}`;
  if (!due.length) { await sent(); return written || out.size ? `missed-move reviews: ${written} written${tail()}` : "missed-move reviews: none waiting"; }
  const rest = await resting("missed_review");
  for (const r of due) {
    if (rest.has(String(r.card_id)) || out.has(String(r.card_id))) continue;
    if ((!batch && written >= MISSED_REVIEWS_PER_RUN) || Date.now() > deadline) break;
    if ((await reviewSpend(today)) + (await pending()) >= budget) { await sent(); return `missed-move reviews: ${written} written${tail()}; today's budget for the reviews ($${budget.toFixed(2)}) is used, ${Math.max(0, waiting - written - asked - out.size)} wait`; }
    if ((await store.spendOn(today)).cost >= settings.dailyCapUsd) { await sent(); return `missed-move reviews: ${written} written${tail()}; the scout's daily AI cap is reached, ${Math.max(0, waiting - written - asked - out.size)} wait`; }
    try {
      const [c, t] = await Promise.all([store.getCard(Number(r.card_id)), store.getTrack(Number(r.card_id))]);
      if (!c || !t?.entryDate || !t.entryPrice || !t.exitDate || !t.exitPrice) continue;
      const bestDate = String(r.best_date ?? today).slice(0, 10);
      const through = [addDays(bestDate, 5), today].sort()[0];
      const sectorEtf = SECTORS[c.sector as Sector] ?? t.sectorEtf ?? "SPY";
      const bars = await store.loadBars([t.symbol, "SPY", sectorEtf], addDays(t.entryDate, -6), through);
      const of = (s: string) => bars.filter((b) => b.symbol === s);
      const path = pricePath(t.direction, { date: t.entryDate, price: t.entryPrice }, of(t.symbol), of("SPY"), of(sectorEtf), bestDate);
      const full = pricePath(t.direction, { date: t.entryDate, price: t.entryPrice }, of(t.symbol), of("SPY"), of(sectorEtf), through);
      const cardDate = toEt(new Date(c.createdAt)).date;
      const g = earningsGap((await reportDatesFor([t.symbol])).get(t.symbol) ?? [], cardDate, t.deadlineDate);
      const news = await deps.data.getNews([t.symbol], new Date(`${addDays([t.exitDate, bestDate].sort()[0], -1)}T00:00:00Z`), new Date(Math.min(deps.now.getTime(), Date.parse(`${addDays(bestDate, 2)}T23:59:59Z`))), 80).catch(() => []);
      const company = c.card.tickers.find((x) => x.symbol === c.primaryTicker)?.company ?? c.primaryTicker;
      const { hasWebSearch, webSearch } = await import("../sources/websearch");
      const env = deps.env ?? process.env;
      const month = new Date(`${bestDate}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
      const web = hasWebSearch(env) ? await webSearch(`${company} ${t.symbol} stock ${t.direction === "long" ? "jumps" : "falls"} ${month}`, env, deps.fetchImpl, 5).catch(() => []) : [];
      const exitPct = closedPct(t.direction, t.entryPrice, t.exitPrice);
      const inputs: MissedInputs = {
        card: c, entry: { date: t.entryDate, price: t.entryPrice }, exit: { date: t.exitDate, price: t.exitPrice, reason: t.exitReason, pct: exitPct },
        best: { date: bestDate, pct: Math.round(Number(r.max_gain_pct) * 10) / 10 }, deadline: t.deadlineDate ?? null,
        path: { ...full, spyPct: path.spyPct, sectorPct: path.sectorPct }, sectorEtf,
        earnings: { report: g.report, basis: g.basis, daysFromCard: g.days, insideLimit: g.beforeLimit, play: earningsPlay(c.card.catalyst, g.report) },
        headlines: news.slice().sort((a, b) => a.ts.localeCompare(b.ts)).slice(-40).map((n) => ({ ts: n.ts, headline: n.headline, source: n.source })),
        web: web.map((w) => ({ title: w.title, snippet: w.snippet, age: w.age, url: w.url })),
      };
      const prompt = buildMissedPrompt(inputs, today);
      const ask: MissedAsk = { cardId: c.id, symbol: t.symbol, direction: t.direction, entryDate: t.entryDate, exitDate: t.exitDate, exitReason: t.exitReason ?? null, exitPct, bestPct: inputs.best.pct, bestDate };
      if (batch) { await batch.hold("missed_review", String(c.id), { model: settings.model, effort: "medium", user: prompt }, ask); asked++; continue; }
      const reply = await deps.callModel({ model: settings.model, effort: "medium", user: prompt, purpose: "missed_review" });
      await store.logLlmCall({ etDate: today, model: settings.model, purpose: "missed_review", usage: reply.usage, costUsd: reply.costUsd, ok: true });
      await write(ask, prompt, reply);
    } catch (e) {
      failed++; lastError = e instanceof Error ? e.message.slice(0, 160) : String(e);
      await noteFailure("missed_review", String(r.card_id), e instanceof Error ? e.message : String(e));
    }
  }
  // What was put aside in this run goes out as one batch; a send that fails leaves the requests for the next run.
  await sent().catch((e) => { failed++; lastError = `batch not sent: ${e instanceof Error ? e.message.slice(0, 140) : String(e)}`; });
  return `missed-move reviews: ${written} written${written ? ` ($${cost.toFixed(2)})` : ""}${tail()}, ${Math.max(0, waiting - written - asked - out.size)} waiting${failed ? `, ${failed} failed (${lastError})` : ""}`;
}
