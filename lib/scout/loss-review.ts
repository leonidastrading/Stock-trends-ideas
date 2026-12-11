/**
 * Loss reviews. When a stock has gone against a card by 10% or more since its paper entry (the never-exit study's
 * worst point, whether or not the trade has closed), the scout researches what went wrong and writes it down once:
 * a cause from a fixed list, whether it could have been known when the card was written, a paragraph, what the card
 * missed, and one lesson. It reads the card, the price path of the stock against SPY and its sector fund, the
 * earnings report's place in the trade, and the headlines and web results from the entry to the worst day.
 *
 * Read by the scout from the 3 Dec 2026 freeze: lib/scout/lessons.ts draws the patterns that repeat across these
 * reviews into a lessons set, and the research step is shown that set, and the reviews of earlier cards on the same
 * stock, before it writes a card (Vadim, 3 Dec: "its more important for scout to read losers and improve on what went
 * wrong"). So the instructions below are part of the version spec: changing them is a rule change. A review never
 * changes a card, a track or a score. Each review is stored with the exact text the model was shown, so the pairs
 * (what was known, what went wrong) can later be used as examples or training data. Append-only.
 */
import { z } from "zod";
import { modelFor, SECTORS, type Sector } from "@/config/scout";
import type { MarketData } from "../alpaca";
import { query as q } from "../db";
import { addDays, toEt } from "../time";
import { earningsGap, earningsPlay, reportDatesFor } from "./earnings-gap";
import type { CallModel } from "./llm";
import type { DailyBarRow, StoredCard } from "./store";

/** A card is reviewed once its stock has been this far against it (worst point since entry, %). */
export const LOSS_TRIGGER_PCT = -10;
/**
 * The share of the day's AI cap (Settings) that the loss reviews and the lessons drawn from them may use together.
 * Research comes first: on 3 Dec 2026 a backlog of 125 reviews was given $8 of a $10 cap, the cap was reached at
 * 2:41 PM ET, and every desk's research queued for the rest of the day (the evening's earnings reactions among them).
 * A review costs about 4 cents, so a fifth of a $10 cap is about 50 reviews a day; a backlog takes a few days.
 */
export const LOSS_REVIEW_SHARE = 0.2;
/** Pure: today's budget for the reviews and the lessons together. */
export const reviewBudget = (dailyCapUsd: number) => Math.round(dailyCapUsd * LOSS_REVIEW_SHARE * 100) / 100;
/** What the reviews and the lessons have spent on an ET date. */
export async function reviewSpend(etDate: string): Promise<number> {
  return Number((await q(`SELECT coalesce(sum(cost_usd), 0) AS c FROM llm_calls WHERE et_date = $1 AND purpose IN ('loss_review', 'missed_review', 'lessons')`, [etDate]))[0]?.c ?? 0);
}
export const LOSS_REVIEWS_PER_RUN = 6;
/** Raise when the instructions or inputs change: a card may then be reviewed again, beside its earlier review. */
export const LOSS_REVIEW_VERSION = 2;

export const CAUSES = {
  earnings_not_planned: "An earnings report the card did not plan for",
  thesis_wrong: "The thesis was wrong (the facts it relied on did not hold)",
  thesis_broken_by_news: "New information after the card broke the thesis",
  market_or_sector: "The market or the sector moved against it",
  entered_late: "Entered late: the move had already happened",
  paid_too_much: "Priced for it already: the good news was in the price",
  bad_source: "The idea's source was wrong (a rumor, a misreading or a false report)",
  management_or_accounting: "Management or the accounting could not be trusted",
  crowded_unwind: "A crowded trade unwound",
  unrelated_shock: "A company event unrelated to the thesis",
  no_clear_reason: "No clear reason found",
} as const;
export type Cause = keyof typeof CAUSES;

export const LOSS_REVIEW_PROMPT = `You examine a paper trade that went badly: the stock moved at least 10% against the trade card since its entry. Work out what went wrong, using only what you are given: the card as it was written, the prices of the stock, the market (SPY) and its sector fund, where the earnings report fell, and the headlines and web results from the entry to the worst day.

Be exact about time. Separate what could have been known on the day the card was written from what only happened afterwards: a loss caused by later news is not a mistake in the card. Do not invent facts, and do not blame the card for something no one could have known. If the material does not explain the fall, say so and choose "no_clear_reason".

Reply with:
- cause: the single main cause, one of:
  earnings_not_planned (an earnings report fell inside the trade and the card did not treat it as the catalyst or a risk),
  thesis_wrong (the facts or reasoning the card relied on were wrong or did not hold, and this was visible in what the card had),
  thesis_broken_by_news (new information after the card broke the thesis),
  market_or_sector (the stock fell or rose with the market or its sector; the card's own story played little part),
  entered_late (the move the card expected had already happened before the entry),
  paid_too_much (the story may have been right, but the price already assumed it: a rich valuation or an expected result, so good news did not lift it),
  bad_source (the claim the card rested on came from its source and was a rumor, a misreading or false),
  management_or_accounting (management could not be trusted: promotion, share issuance, adjusted numbers, guidance walked back, an accounting problem),
  crowded_unwind (a crowded position or squeeze unwound),
  unrelated_shock (a company event that has nothing to do with the thesis: an offering, a lawsuit, an executive leaving),
  no_clear_reason.
- knowable_when_written: "yes" (the cause was visible in public information on the card's date), "partly", or "no".
- paragraph: one plain-English paragraph of 80 to 160 words on what went wrong, with the dates and numbers that show it: what the card expected, what happened instead, when the damage was done, and how much of it was the market or sector.
- what_the_card_missed: one sentence on what the card overlooked or got wrong; "nothing: ..." when the loss came from something not knowable.
- lesson: one sentence stating a general, checkable rule that would have avoided or reduced this loss on similar trades; "none" when there is no fair lesson.
- evidence: up to three headlines that support the account, with their date and source.
This is a record for the trader, not advice. Do not suggest a new trade.`;

export const lossReviewSchema = z.object({
  cause: z.enum(Object.keys(CAUSES) as [Cause, ...Cause[]]),
  knowable_when_written: z.enum(["yes", "partly", "no"]),
  paragraph: z.string().min(40).max(1600),
  what_the_card_missed: z.string().min(1).max(500),
  lesson: z.string().min(1).max(400),
  evidence: z.array(z.object({ date: z.string(), source: z.string(), headline: z.string() })),
});
export type LossReview = z.infer<typeof lossReviewSchema>;

export const LOSS_REVIEW_SCHEMA = {
  type: "object", additionalProperties: false, required: ["cause", "knowable_when_written", "paragraph", "what_the_card_missed", "lesson", "evidence"],
  properties: {
    cause: { type: "string", enum: Object.keys(CAUSES) },
    knowable_when_written: { type: "string", enum: ["yes", "partly", "no"] },
    paragraph: { type: "string", description: "one paragraph, 80 to 160 words, with dates and numbers" },
    what_the_card_missed: { type: "string", description: "one sentence" },
    lesson: { type: "string", description: "one sentence: a general, checkable rule; or \"none\"" },
    evidence: { type: "array", description: "up to three headlines", items: { type: "object", additionalProperties: false, required: ["date", "source", "headline"], properties: { date: { type: "string" }, source: { type: "string" }, headline: { type: "string" } } } },
  },
} as const;

export function parseLossReview(text: string): LossReview {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("loss review reply is not valid JSON"); }
  const r = lossReviewSchema.safeParse(raw);
  if (!r.success) throw new Error(`loss review failed validation: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return { ...r.data, evidence: r.data.evidence.slice(0, 3) };
}

const signed = (direction: "long" | "short", from: number, to: number) => Math.round((direction === "long" ? 1 : -1) * (to / from - 1) * 1000) / 10;
const plain = (from: number | undefined, to: number | undefined) => (from && to ? Math.round((to / from - 1) * 1000) / 10 : null);

export interface PricePath {
  /** Daily closes from the entry, each with the trade's signed move since entry (positive = winning). */
  days: Array<{ date: string; close: number; tradePct: number; dayPct: number | null }>;
  /** The single day that hurt the trade most (signed, so negative), and the market and sector that day. */
  worstDay: { date: string; tradeDayPct: number; spyDayPct: number | null; sectorDayPct: number | null } | null;
  /** Entry to the worst point: the market and the sector fund over the same days (plain %). */
  spyPct: number | null; sectorPct: number | null;
}

/** Pure: the trade's path from its entry through `to`, with the market and sector beside it. */
export function pricePath(direction: "long" | "short", entry: { date: string; price: number }, sym: DailyBarRow[], spy: DailyBarRow[], sector: DailyBarRow[], to: string): PricePath {
  const bars = sym.filter((b) => b.date >= entry.date && b.date <= to).sort((a, b) => a.date.localeCompare(b.date));
  const on = (xs: DailyBarRow[], d: string) => xs.filter((b) => b.date <= d).sort((a, b) => a.date.localeCompare(b.date)).at(-1)?.c;
  const before = (xs: DailyBarRow[], d: string) => xs.filter((b) => b.date < d).sort((a, b) => a.date.localeCompare(b.date)).at(-1)?.c;
  const days = bars.map((b, i) => {
    const prev = i === 0 ? entry.price : bars[i - 1].c;
    return { date: b.date, close: b.c, tradePct: signed(direction, entry.price, b.c), dayPct: signed(direction, prev, b.c) };
  });
  const worst = days.reduce<(typeof days)[number] | null>((m, d) => (d.dayPct !== null && (!m || d.dayPct < m.dayPct!) ? d : m), null);
  const last = bars.at(-1)?.date ?? to;
  return {
    days,
    worstDay: worst && worst.dayPct! < 0 ? { date: worst.date, tradeDayPct: worst.dayPct!, spyDayPct: plain(before(spy, worst.date), on(spy, worst.date)), sectorDayPct: plain(before(sector, worst.date), on(sector, worst.date)) } : null,
    spyPct: plain(on(spy, entry.date), on(spy, last)), sectorPct: plain(on(sector, entry.date), on(sector, last)),
  };
}

export interface LossInputs {
  card: Pick<StoredCard, "id" | "createdAt" | "direction" | "primaryTicker" | "sector" | "status" | "timeLimitDays" | "card">;
  entry: { date: string; price: number }; worstPct: number; worstDate: string; heldPct: number | null; throughDate: string;
  exit: { date: string; reason: string | null } | null;
  path: PricePath; sectorEtf: string;
  earnings: { report: string | null; basis: string | null; daysFromCard: number | null; insideLimit: boolean | null; play: boolean | null };
  headlines: Array<{ ts: string; headline: string; source: string }>;
  web: Array<{ title: string; snippet: string; age: string; url: string }>;
}

/** Pure: everything the model is shown (also stored with the review, as the input of the training pair). */
export function buildLossPrompt(x: LossInputs, today: string): string {
  const k = x.card.card, c = x.card;
  const cardDate = toEt(new Date(c.createdAt)).date;
  // The whole path when short, else the first days, the days around the worst day and the last days.
  const d = x.path.days;
  const wi = x.path.worstDay ? d.findIndex((r) => r.date === x.path.worstDay!.date) : -1;
  const keep = new Set<number>(d.length <= 30 ? d.map((_, i) => i) : [...Array(8).keys(), ...[-3, -2, -1, 0, 1, 2, 3].map((o) => wi + o), ...[...Array(8).keys()].map((i) => d.length - 1 - i)].filter((i) => i >= 0 && i < d.length));
  const L = [
    `Today: ${today}. Card #${c.id}, written ${cardDate}: ${c.direction.toUpperCase()} ${c.primaryTicker} (${c.sector.replace(/_/g, " ")}; ${c.status.replace("_", " ")}).`,
    `Title: ${k.title}`,
    k.thesis ? `Thesis: ${k.thesis}` : "",
    `What the card observed: ${k.observation}`,
    `Why the card said the market was missing it: ${k.why_not_priced}`,
    `Catalyst: ${k.catalyst.what} (date ${k.catalyst.date})`,
    `Invalidation: ${k.invalidation}`,
    `Time limit: ${c.timeLimitDays} days. Confidence ${k.confidence}/100. Scores (0-10): novelty ${k.scores.novelty}, materiality ${k.scores.materiality}, evidence ${k.scores.breadth_of_evidence}, early ${k.scores.lateness}.`,
    `What the card measured about lateness when written: stock ${k.lateness.stock_move_30d_pct}% over 30 days, ${k.lateness.stock_move_90d_pct}% over 90 days, ${k.lateness.news_stories_30d} mainstream stories in 30 days.`,
    k.unknowns?.length ? `Unknowns the card listed: ${k.unknowns.join("; ")}` : "",
    "",
    "The trade (paper; moves signed so negative = against the card):",
    `- Entry ${x.entry.date} at ${x.entry.price}. Worst point: ${x.worstPct}% on ${x.worstDate}. Through ${x.throughDate}: ${x.heldPct ?? "n/a"}%.${x.exit ? ` The paper trade closed ${x.exit.date} (${(x.exit.reason ?? "exit").replace(/_/g, " ")}).` : " The paper trade is still open."}`,
    `- Over the same days: SPY ${x.path.spyPct ?? "n/a"}%, the sector fund ${x.sectorEtf} ${x.path.sectorPct ?? "n/a"}% (plain moves, not signed).`,
    x.path.worstDay ? `- The worst single day for the trade: ${x.path.worstDay.date}, ${x.path.worstDay.tradeDayPct}% (SPY ${x.path.worstDay.spyDayPct ?? "n/a"}%, ${x.sectorEtf} ${x.path.worstDay.sectorDayPct ?? "n/a"}% that day).` : "",
    `- Earnings: ${x.earnings.report ? `report ${x.earnings.report} (${x.earnings.basis}), ${x.earnings.daysFromCard} days after the card was written, ${x.earnings.insideLimit ? "inside" : "after"} the time limit; ${x.earnings.play ? "the card's catalyst is the report" : "the card's catalyst is not the report"}` : "no earnings report on file after the card"}.`,
    "",
    "Daily closes (date close: trade's move since entry / that day's move for the trade):",
    ...d.flatMap((r, i) => (keep.has(i) ? [`- ${r.date} ${r.close}: ${r.tradePct}% / ${r.dayPct}%`] : keep.has(i - 1) ? ["- ..."] : [])),
    "",
    `Headlines tagged ${c.primaryTicker} from the day before the entry to the worst day (oldest first):`,
    ...(x.headlines.length ? x.headlines.map((h) => `- ${toEt(new Date(h.ts)).date} [${h.source}] ${h.headline}`) : ["- none found"]),
    ...(x.web.length ? ["", "Web results on the fall:", ...x.web.map((w) => `- ${w.title}${w.age ? ` (${w.age})` : ""}: ${w.snippet.slice(0, 300)}`)] : []),
  ];
  return L.filter((s, i, a) => s !== "" || a[i - 1] !== "").join("\n");
}

export interface LossReviewDeps { data: MarketData | null; callModel: CallModel; now: Date; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; /** When given, reviews are asked for in half-price batches and written when the answers are back. */ batch?: import("./batch").BatchApi }

/** What a review needs besides the model's reply: kept with a batch request so the review can be written when the answer is back. */
interface LossAsk { cardId: number; symbol: string; direction: string; entryDate: string; worstPct: number; worstDate: string; heldPct: number | null }

/** Review the cards whose stock has been 10% or more against them and that have no review yet, a few a run. */
export async function runLossReviews(deps: LossReviewDeps, deadline = Date.now() + 200_000): Promise<string> {
  if (!deps.data) return "loss reviews: waiting for market data (Alpaca keys)";
  const store = await import("./store");
  const settings = await store.loadSettings();
  if (!settings.enabled) return "loss reviews: the scout is switched off";
  const today = toEt(deps.now).date;
  const due = await q(`SELECT x.card_id, x.max_loss_pct, x.max_loss_date::text AS worst_date, x.held_pct, x.through_date::text AS through_date
    FROM call_excursions x JOIN tracks t ON t.card_id = x.card_id
    WHERE x.max_loss_pct <= $1 AND t.entry_date IS NOT NULL AND t.price_check IS NULL
      AND NOT EXISTS (SELECT 1 FROM track_events e WHERE e.card_id = x.card_id AND e.kind = 'excluded')
      AND NOT EXISTS (SELECT 1 FROM loss_reviews r WHERE r.card_id = x.card_id)
    ORDER BY x.max_loss_date DESC NULLS LAST, x.card_id DESC LIMIT $2`, [LOSS_TRIGGER_PCT, LOSS_REVIEWS_PER_RUN * 3]);
  const waiting = Number((await q(`SELECT count(*)::int AS n FROM call_excursions x JOIN tracks t ON t.card_id = x.card_id WHERE x.max_loss_pct <= $1 AND t.entry_date IS NOT NULL AND t.price_check IS NULL
    AND NOT EXISTS (SELECT 1 FROM loss_reviews r WHERE r.card_id = x.card_id)`, [LOSS_TRIGGER_PCT]))[0]?.n ?? 0);
  const budget = reviewBudget(settings.dailyCapUsd);
  let written = 0, failed = 0, lastError = "", cost = 0, asked = 0;
  // An item that failed several times in a row rests a day instead of being sent again on every run.
  const { resting, noteFailure } = await import("./retry-guard");
  const env = deps.env ?? process.env;

  /** Write the review from the model's reply; a fresh fall (the worst day in the last three days) is pushed, the backlog is not. */
  const write = async (a: LossAsk, prompt: string, reply: { text: string; modelServed?: string; costUsd: number | null }) => {
    const v = parseLossReview(reply.text);
    await q(`INSERT INTO loss_reviews (card_id, prompt_version, symbol, direction, entry_date, worst_pct, worst_date, held_pct, cause, knowable, paragraph, missed, lesson, evidence, input_text, model, cost_usd)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (card_id, prompt_version) DO NOTHING`,
    [a.cardId, LOSS_REVIEW_VERSION, a.symbol, a.direction, a.entryDate, a.worstPct, a.worstDate, a.heldPct, v.cause, v.knowable_when_written, v.paragraph, v.what_the_card_missed, v.lesson, JSON.stringify(v.evidence), prompt, reply.modelServed || modelFor("loss_review", settings.model), reply.costUsd]);
    written++; cost += reply.costUsd ?? 0;
    if (a.worstDate >= addDays(today, -3)) {
      const { pushConfigured, sendPush } = await import("../notify");
      if (pushConfigured(env)) await sendPush({ category: "lossreview", title: `What went wrong: ${a.symbol} ${a.worstPct}% against card #${a.cardId}`, message: `${CAUSES[v.cause]}. ${v.paragraph}`.slice(0, 900), tags: ["mag"], priority: 3, ...(env.DASHBOARD_URL ? { click: `${env.DASHBOARD_URL.replace(/\/$/, "")}/cards/${a.cardId}` } : {}) }, env).catch(() => undefined);
    }
  };

  // Batch answers that are back are written first; a card whose request is still out is not asked about again.
  const batch = deps.batch ? await import("./batch") : null;
  let out = new Set<string>();
  if (batch && deps.batch) {
    const got = await batch.begin<LossAsk>("loss_review", deps.batch, today);
    out = got.out;
    for (const f of got.failed) { failed++; lastError = f.error.slice(0, 160); await noteFailure("loss_review", f.key, f.error); }
    for (const r of got.ready) {
      try { await write(r.payload, r.userText, r.reply); await batch.done(r.id); }
      catch (e) { failed++; lastError = e instanceof Error ? e.message.slice(0, 160) : String(e); await batch.done(r.id, lastError); await noteFailure("loss_review", r.key, lastError); }
    }
  }
  const pending = async () => (batch ? batch.pendingCost(["loss_review", "missed_review", "lessons"]) : 0);
  const sent = async () => (batch && deps.batch ? batch.sendHeld("loss_review", deps.batch) : 0);
  const tail = () => `${asked ? `, ${asked} asked for at half price (the answers come back within the hour, usually)` : ""}${out.size ? `, ${out.size} asked for earlier and still out` : ""}`;
  if (!due.length) { await sent(); return written || out.size ? `loss reviews: ${written} written${written ? ` ($${cost.toFixed(2)})` : ""}${tail()}` : "loss reviews: none waiting"; }
  const rest = await resting("loss_review");
  for (const r of due) {
    if (rest.has(String(r.card_id)) || out.has(String(r.card_id))) continue;
    if ((!batch && written >= LOSS_REVIEWS_PER_RUN) || Date.now() > deadline) break;
    if ((await reviewSpend(today)) + (await pending()) >= budget) { await sent(); return `loss reviews: ${written} written${written ? ` ($${cost.toFixed(2)})` : ""}${tail()}; today's budget for them ($${budget.toFixed(2)}, a fifth of the day's AI cap) is used, ${Math.max(0, waiting - written - asked - out.size)} wait`; }
    if ((await store.spendOn(today)).cost >= settings.dailyCapUsd) { await sent(); return `loss reviews: ${written} written${tail()}; the scout's daily AI cap is reached, ${Math.max(0, waiting - written - asked - out.size)} wait`; }
    try {
      const [c, t] = await Promise.all([store.getCard(Number(r.card_id)), store.getTrack(Number(r.card_id))]);
      if (!c || !t?.entryDate || !t.entryPrice) continue;
      const worstDate = String(r.worst_date ?? today).slice(0, 10), through = String(r.through_date ?? today).slice(0, 10);
      const sectorEtf = SECTORS[c.sector as Sector] ?? t.sectorEtf ?? "SPY";
      const bars = await store.loadBars([t.symbol, "SPY", sectorEtf], addDays(t.entryDate, -6), through);
      const of = (s: string) => bars.filter((b) => b.symbol === s);
      const path = pricePath(t.direction, { date: t.entryDate, price: t.entryPrice }, of(t.symbol), of("SPY"), of(sectorEtf), through);
      const cardDate = toEt(new Date(c.createdAt)).date;
      const g = earningsGap((await reportDatesFor([t.symbol])).get(t.symbol) ?? [], cardDate, t.deadlineDate);
      const news = await deps.data.getNews([t.symbol], new Date(`${addDays(t.entryDate, -1)}T00:00:00Z`), new Date(Math.min(deps.now.getTime(), Date.parse(`${addDays(worstDate, 2)}T23:59:59Z`))), 80).catch(() => []);
      const company = c.card.tickers.find((x) => x.symbol === c.primaryTicker)?.company ?? c.primaryTicker;
      const { hasWebSearch, webSearch } = await import("../sources/websearch");
      const month = new Date(`${(path.worstDay?.date ?? worstDate)}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
      const web = hasWebSearch(env) ? await webSearch(`${company} ${t.symbol} stock ${t.direction === "long" ? "falls" : "jumps"} ${month}`, env, deps.fetchImpl, 5).catch(() => []) : [];
      const inputs: LossInputs = {
        card: c, entry: { date: t.entryDate, price: t.entryPrice }, worstPct: Math.round(Number(r.max_loss_pct) * 10) / 10, worstDate, heldPct: r.held_pct === null ? null : Math.round(Number(r.held_pct) * 10) / 10, throughDate: through,
        exit: t.exitDate ? { date: t.exitDate, reason: t.exitReason } : null, path, sectorEtf,
        earnings: { report: g.report, basis: g.basis, daysFromCard: g.days, insideLimit: g.beforeLimit, play: earningsPlay(c.card.catalyst, g.report) },
        headlines: news.slice().sort((a, b) => a.ts.localeCompare(b.ts)).slice(-40).map((n) => ({ ts: n.ts, headline: n.headline, source: n.source })),
        web: web.map((w) => ({ title: w.title, snippet: w.snippet, age: w.age, url: w.url })),
      };
      const prompt = buildLossPrompt(inputs, today);
      const ask: LossAsk = { cardId: c.id, symbol: t.symbol, direction: t.direction, entryDate: t.entryDate, worstPct: inputs.worstPct, worstDate, heldPct: inputs.heldPct };
      // The model is the cheaper review model (config/scout.ts REVIEW_MODEL), whichever way the request goes.
      if (batch) { await batch.hold("loss_review", String(c.id), { model: settings.model, effort: "medium", user: prompt }, ask); asked++; continue; }
      const reply = await deps.callModel({ model: settings.model, effort: "medium", user: prompt, purpose: "loss_review" });
      await store.logLlmCall({ etDate: today, model: settings.model, purpose: "loss_review", usage: reply.usage, costUsd: reply.costUsd, ok: true });
      await write(ask, prompt, reply);
    } catch (e) {
      failed++; lastError = e instanceof Error ? e.message.slice(0, 160) : String(e);
      await noteFailure("loss_review", String(r.card_id), e instanceof Error ? e.message : String(e));
    }
  }
  // What was put aside in this run goes out as one batch; a send that fails leaves the requests for the next run.
  await sent().catch((e) => { failed++; lastError = `batch not sent: ${e instanceof Error ? e.message.slice(0, 140) : String(e)}`; });
  return `loss reviews: ${written} written${written ? ` ($${cost.toFixed(2)})` : ""}${tail()}, ${Math.max(0, waiting - written - asked - out.size)} waiting${failed ? `, ${failed} failed (${lastError})` : ""}`;
}

/** Pure: how many reviews name each cause, most common first, with how many were knowable when the card was written. */
export function causeCounts(rows: Array<{ cause: string; knowable: string }>): Array<{ cause: string; label: string; n: number; knowable: number; partly: number }> {
  const by = new Map<string, { n: number; knowable: number; partly: number }>();
  for (const r of rows) { const x = by.get(r.cause) ?? { n: 0, knowable: 0, partly: 0 }; x.n++; if (r.knowable === "yes") x.knowable++; if (r.knowable === "partly") x.partly++; by.set(r.cause, x); }
  return [...by.entries()].map(([cause, x]) => ({ cause, label: CAUSES[cause as Cause] ?? cause, ...x })).sort((a, b) => b.n - a.n || a.cause.localeCompare(b.cause));
}
