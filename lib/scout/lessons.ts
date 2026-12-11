/**
 * Lessons: the scout reads its own losers. Each loss review (lib/scout/loss-review.ts) says what went wrong on one
 * card; here the scout reads all of them together, draws the patterns that repeat in two or more losing cards, tests
 * each against its winning cards, and stores the result as a numbered lessons set. From the 3 Dec 2026 freeze the
 * research step is shown the latest set, and the loss reviews of earlier cards on the same stock, before it writes a
 * card.
 *
 * What is frozen is the method (the instructions below, the review's instructions, how the block is written): they
 * are in the version spec. The lessons themselves grow as losers are reviewed, like any other input. Every card keeps
 * the exact prompt it was written from, so the set a card saw (its number is in the block's first line) is on record.
 * Sets are append-only. From 9 Dec 2026 (revision 3) it also reads the missed-move reviews (lib/scout/missed-review.ts):
 * closed trades that made far less than the stock went on to give in the card's direction.
 */
import { z } from "zod";
import { query as q } from "../db";
import { toEt } from "../time";
import type { CallModel } from "./llm";
import { CAUSES, type Cause, LOSS_TRIGGER_PCT } from "./loss-review";
import { MISSED_CAUSES, MISSED_TRIGGER_PTS, type MissedCause } from "./missed-review";
import type { StoredCard } from "./store";

/** Raise when the instructions, the inputs or the block shown to research change (it is part of the version). */
export const LESSONS_REVISION = 3;
/** A new set is written when reviews have been added since the last one, and not more often than this. */
export const LESSONS_EVERY_HOURS = 6;
/** A winner, for the test of each lesson: best point this far up (%), and never LOSS_TRIGGER_PCT against. */
export const WINNER_GAIN_PCT = 10;
/** One case is not a pattern: a lesson needs this many losing cards. */
export const LESSON_MIN_CARDS = 2;

export const LESSONS_PROMPT = `You read the loss reviews of a paper-only research scout and draw the patterns that repeat. Each review is of one trade card whose stock went ${Math.abs(LOSS_TRIGGER_PCT)}% or more against it since its entry: the cause, whether it could have been known when the card was written, what the card missed, and one lesson. You are also given missed-move reviews: trade cards that were right but made far too little, because the stock went on to give ${MISSED_TRIGGER_PTS} points or more beyond what the closed trade captured, each with its cause, what the card missed and one lesson. And you are given the scout's winning cards (best point up ${WINNER_GAIN_PCT}% or more, never ${Math.abs(LOSS_TRIGGER_PCT)}% against), one line each.

Write the lessons the scout will read before it writes its next card.
- A lesson is one sentence: a general rule that can be checked from what the scout has when it writes a card (its measurements, the stock's move before the card, the earnings date, positioning and short interest, borrow, the number of news stories, the card's own catalyst, time limit and confidence), and that would have avoided or reduced the losses it is drawn from. No hindsight: use only reviews marked knowable "yes" or "partly". A loss caused by later news or by a market fall is not a lesson, unless the card could have planned for it.
- The scout only writes cards. A card has a direction, a catalyst with a date, a time limit, an invalidation, a confidence and its risks; the paper trade then runs to the time limit at a fixed size with no stop. So a lesson never asks for a stop, a position size or an exit: put the point as something the card can do.
- Say what to do, not only what to avoid: wait for a named event, name a nearer catalyst, treat the earnings report as the catalyst or keep the time limit short of it, lower the confidence, take the other side, name the risk, or do not make the call.
- Keep each rule under about 45 words.
- A lesson from missed moves says how the card should have been written to capture more: name the later catalyst, set the time limit past it, raise the confidence, or state the larger move it could become.
- Merge reviews that teach the same thing into one lesson. In loser_ids give the card id of every loss review the lesson is drawn from, and in missed_ids every missed-move review, only ids from the lists. A lesson needs ${LESSON_MIN_CARDS} or more cards between the two lists: one case is not a pattern, so leave single cases out.
- applies_when: a short phrase naming the cards it concerns (for example "a short on a heavily shorted stock", "a card with an earnings report inside its time limit").
- cause: the review cause the lesson mostly comes from (a loss cause or a missed-move cause).
- Then test each lesson against the winners. In winner_ids list the winning cards the same rule would also have stopped or weakened, judging from their lines. If a rule would have stopped about as many winners as losers, narrow it until it does not, or drop it.
- Order the lessons by the number of cards they are drawn from, most first. Plain words. Do not write "always" or "never" unless every case supports it.
If no pattern repeats yet, return an empty list. This is a record for the trader's research process, not advice.`;

export const LESSONS_SCHEMA = {
  type: "object", additionalProperties: false, required: ["lessons"],
  properties: {
    lessons: {
      type: "array", items: {
        type: "object", additionalProperties: false, required: ["rule", "applies_when", "cause", "loser_ids", "missed_ids", "winner_ids"],
        properties: {
          rule: { type: "string", description: "one sentence: a general, checkable rule that says what to do" },
          applies_when: { type: "string", description: "a short phrase: which cards it concerns" },
          cause: { type: "string", enum: [...Object.keys(CAUSES), ...Object.keys(MISSED_CAUSES)] },
          loser_ids: { type: "array", items: { type: "integer" }, description: "card ids of the loss reviews it is drawn from" },
          missed_ids: { type: "array", items: { type: "integer" }, description: "card ids of the missed-move reviews it is drawn from" },
          winner_ids: { type: "array", items: { type: "integer" }, description: "winning cards the rule would also have stopped" },
        },
      },
    },
  },
} as const;

const replySchema = z.object({
  lessons: z.array(z.object({
    rule: z.string().min(10).max(600), applies_when: z.string().min(1).max(300), cause: z.string(),
    loser_ids: z.array(z.number()), missed_ids: z.array(z.number()).default([]), winner_ids: z.array(z.number()),
  })),
});

export interface Lesson { rule: string; appliesWhen: string; cause: string; loserIds: number[]; missedIds?: number[]; winnerIds: number[] }
export interface LessonSet { id: number; at: string; revision: number; reviewsN: number; knowableN: number; winnersN: number; missedN: number; causes: Array<{ cause: string; n: number }>; lessons: Lesson[] }

/** One reviewed loser as the lessons step reads it. */
export interface LoserRow { cardId: number; worstPct: number; cause: string; knowable: string; missed: string; lesson: string; card: CardLine | null }
/** One reviewed missed move as the lessons step reads it. */
export interface MissedRow { cardId: number; exitPct: number; bestPct: number; cause: string; knowable: string; missed: string; lesson: string; card: CardLine | null }
export interface WinnerRow { cardId: number; bestPct: number; card: CardLine }
/** What a card looked like when written, in one line's worth of facts. */
export interface CardLine { direction: "long" | "short"; symbol: string; kind: string; sector: string; status: string; date: string; limitDays: number; confidence: number | null; move30dPct: number | null; stories30d: number | null; title: string }

export function cardLine(c: Pick<StoredCard, "direction" | "primaryTicker" | "kind" | "sector" | "status" | "createdAt" | "timeLimitDays" | "card">): CardLine {
  const l = c.card.lateness;
  return {
    direction: c.direction, symbol: c.primaryTicker, kind: String(c.kind), sector: c.sector, status: c.status, date: toEt(new Date(c.createdAt)).date, limitDays: c.timeLimitDays,
    confidence: c.card.confidence ?? null, move30dPct: l?.stock_move_30d_pct ?? null, stories30d: l?.news_stories_30d ?? null, title: c.card.title,
  };
}

const facts = (c: CardLine) => `${c.direction.toUpperCase()} ${c.symbol} | ${c.kind.replace(/_/g, " ")}, ${c.sector.replace(/_/g, " ")}, ${c.status.replace(/_/g, " ")} | written ${c.date}, limit ${c.limitDays} days${c.confidence === null ? "" : `, confidence ${c.confidence}`}`
  + `${c.move30dPct === null ? "" : ` | stock ${c.move30dPct >= 0 ? "+" : ""}${Math.round(c.move30dPct)}% in the 30 days before`}${c.stories30d === null ? "" : `, ${c.stories30d} news stories`}`;
const one = (s: string) => s.replace(/\s+/g, " ").trim();

/** Pure: how many reviews name each cause, most common first. */
export function causeTally(rows: Array<{ cause: string }>): Array<{ cause: string; n: number }> {
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.cause, (by.get(r.cause) ?? 0) + 1);
  return [...by.entries()].map(([cause, n]) => ({ cause, n })).sort((a, b) => b.n - a.n || a.cause.localeCompare(b.cause));
}

/** A review the lessons may be drawn from: its cause could have been seen when the card was written. */
export const isKnowable = (r: { knowable: string }) => r.knowable === "yes" || r.knowable === "partly";

/** Pure: everything the lessons step is shown (stored with the set). */
export function buildLessonsInput(losers: LoserRow[], winners: WinnerRow[], today: string, missed: MissedRow[] = []): string {
  const known = losers.filter(isKnowable), knownMissed = missed.filter(isKnowable);
  const L = [
    `Today: ${today}. ${losers.length} loss reviews; ${known.length} with a cause that could have been seen when the card was written (listed below); ${winners.length} winning cards.`,
    `Causes over all ${losers.length} reviews: ${causeTally(losers).map((c) => `${CAUSES[c.cause as Cause] ?? c.cause} ${c.n}`).join("; ") || "none"}.`,
    "",
    "Loss reviews (knowable yes or partly), worst first:",
    ...known.slice().sort((a, b) => a.worstPct - b.worstPct || a.cardId - b.cardId).map((r) => `#${r.cardId} ${r.card ? facts(r.card) : ""} | worst ${r.worstPct.toFixed(1)}% | cause ${r.cause}, knowable ${r.knowable} | missed: ${one(r.missed)} | lesson: ${one(r.lesson)}`),
    ...(missed.length ? [
      "",
      `Missed-move reviews (knowable yes or partly; ${knownMissed.length} of ${missed.length}), most left on the table first:`,
      ...knownMissed.slice().sort((a, b) => (b.bestPct - b.exitPct) - (a.bestPct - a.exitPct) || a.cardId - b.cardId).map((r) => `#${r.cardId} ${r.card ? facts(r.card) : ""} | closed ${r.exitPct.toFixed(1)}%, best +${r.bestPct.toFixed(1)}% | cause ${r.cause}, knowable ${r.knowable} | missed: ${one(r.missed)} | lesson: ${one(r.lesson)}`),
    ] : []),
    "",
    "Winning cards, best first:",
    ...(winners.length ? winners.slice().sort((a, b) => b.bestPct - a.bestPct || a.cardId - b.cardId).map((w) => `#${w.cardId} ${facts(w.card)} | best +${w.bestPct.toFixed(1)}%: ${one(w.card.title)}`) : ["- none yet"]),
  ];
  return L.join("\n");
}

/**
 * Pure: the model's reply checked by code. Card ids it names are kept only when they are in the lists it was shown, a
 * lesson with fewer than LESSON_MIN_CARDS losing cards is dropped, and the rest are ordered by losing cards.
 */
export function checkLessons(text: string, loserIds: Iterable<number>, winnerIds: Iterable<number>, missedIds: Iterable<number> = []): Lesson[] {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("lessons reply is not valid JSON"); }
  const r = replySchema.safeParse(raw);
  if (!r.success) throw new Error(`lessons reply failed validation: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const losers = new Set(loserIds), winners = new Set(winnerIds), misses = new Set(missedIds);
  const uniq = (xs: number[], ok: Set<number>) => [...new Set(xs.filter((x) => ok.has(x)))].sort((a, b) => a - b);
  return r.data.lessons
    .map((l) => ({ rule: one(l.rule), appliesWhen: one(l.applies_when), cause: l.cause, loserIds: uniq(l.loser_ids, losers), missedIds: uniq(l.missed_ids, misses), winnerIds: uniq(l.winner_ids, winners) }))
    .filter((l) => l.loserIds.length + l.missedIds.length >= LESSON_MIN_CARDS)
    .sort((a, b) => b.loserIds.length + b.missedIds.length - a.loserIds.length - a.missedIds.length || a.winnerIds.length - b.winnerIds.length);
}

/** How the research step is told to use the block (part of the version). */
export const LESSONS_USE = "Check the card you are writing against these. Where one applies, deal with it in the card: change the direction, the catalyst, the time limit or the confidence, or say under the risks why this case is different. They are patterns from past losses, not bans: do not turn an idea down only because a lesson resembles it, and give less weight to a lesson that would also have stopped winners.";

export interface OwnReview { cardId: number; direction: string; entryDate: string | null; worstPct: number; worstDate: string | null; cause: string; paragraph: string; lesson: string }
export interface OwnMissed { cardId: number; direction: string; entryDate: string | null; exitPct: number; bestPct: number; bestDate: string | null; cause: string; paragraph: string; lesson: string }

/** Pure: the block the research step reads. Empty when there is neither a lesson nor an earlier reviewed card on the stock. */
export function lessonsText(set: LessonSet | null, symbol: string | null, own: OwnReview[], ownMissed: OwnMissed[] = []): string {
  const L: string[] = [];
  if (set && set.lessons.length) {
    L.push(`Lessons from this scout's own losing cards (lessons set #${set.id}, ${toEt(new Date(set.at)).date}): drawn from ${set.reviewsN} reviews of cards whose stock went ${Math.abs(LOSS_TRIGGER_PCT)}% or more against them, ${set.knowableN} of them with a cause that could have been seen when the card was written${set.missedN ? `, and ${set.missedN} reviews of trades that made far less than the stock went on to give (${MISSED_TRIGGER_PTS} points or more)` : ""}; tested against ${set.winnersN} winning cards.`);
    if (set.causes.length) L.push(`What hurt most often: ${set.causes.slice(0, 5).map((c) => `${(CAUSES[c.cause as Cause] ?? c.cause).toLowerCase()} (${c.n})`).join("; ")}.`);
    L.push("Each pattern below was seen in two or more reviewed cards; in brackets, the losing cards and the missed moves it is drawn from, and the winning cards the same rule would also have stopped (the scout's own estimate):");
    set.lessons.forEach((l, i) => L.push(`${i + 1}. ${l.rule} Applies to: ${l.appliesWhen}. (${l.loserIds.length} losing cards; ${l.missedIds?.length ? `${l.missedIds.length} missed moves; ` : ""}${l.winnerIds.length} winning)`));
    L.push(LESSONS_USE);
  }
  if (symbol && own.length) {
    if (L.length) L.push("");
    L.push(`${symbol}: what went wrong on the scout's earlier ${own.length === 1 ? "card" : "cards"} on this stock (its own loss ${own.length === 1 ? "review" : "reviews"}; weigh ${own.length === 1 ? "it" : "them"} before making a similar call):`);
    for (const r of own) L.push(`- Card #${r.cardId} (${r.direction}${r.entryDate ? `, entered ${r.entryDate}` : ""}; ${r.worstPct.toFixed(1)}% at its worst${r.worstDate ? ` on ${r.worstDate}` : ""}): ${CAUSES[r.cause as Cause] ?? r.cause}. ${one(r.paragraph)}${r.lesson && r.lesson.toLowerCase() !== "none" ? ` Lesson: ${one(r.lesson)}` : ""}`);
  }
  if (symbol && ownMissed.length) {
    if (L.length) L.push("");
    L.push(`${symbol}: what the scout's earlier ${ownMissed.length === 1 ? "card" : "cards"} on this stock left on the table (its own missed-move ${ownMissed.length === 1 ? "review" : "reviews"}):`);
    for (const r of ownMissed) L.push(`- Card #${r.cardId} (${r.direction}${r.entryDate ? `, entered ${r.entryDate}` : ""}; closed ${r.exitPct.toFixed(1)}%, best +${r.bestPct.toFixed(1)}%${r.bestDate ? ` on ${r.bestDate}` : ""}): ${MISSED_CAUSES[r.cause as MissedCause] ?? r.cause}. ${one(r.paragraph)}${r.lesson && r.lesson.toLowerCase() !== "none" ? ` Lesson: ${one(r.lesson)}` : ""}`);
  }
  return L.join("\n");
}

const toSet = (r: Record<string, unknown>): LessonSet => ({
  id: Number(r.id), at: r.at instanceof Date ? r.at.toISOString() : String(r.at), revision: Number(r.revision), reviewsN: Number(r.reviews_n), knowableN: Number(r.knowable_n), winnersN: Number(r.winners_n), missedN: Number(r.missed_n ?? 0),
  causes: (r.causes as LessonSet["causes"]) ?? [], lessons: (r.lessons as Lesson[]) ?? [],
});

/** The latest lessons set, or null before the first. */
export async function latestLessons(): Promise<LessonSet | null> {
  const r = await q(`SELECT id, at, revision, reviews_n, knowable_n, winners_n, missed_n, causes, lessons FROM scout_lessons ORDER BY id DESC LIMIT 1`);
  return r[0] ? toSet(r[0]) : null;
}

/** The block for one research call: the latest set, and the loss reviews of earlier cards on the same stock. */
export async function lessonsBlock(symbol: string | null | undefined): Promise<string> {
  const sym = symbol?.toUpperCase() ?? null;
  const [set, own, ownMissed] = await Promise.all([
    latestLessons(),
    sym ? q(`SELECT DISTINCT ON (card_id) card_id, direction, entry_date::text AS entry_date, worst_pct, worst_date::text AS worst_date, cause, paragraph, lesson FROM loss_reviews WHERE symbol = $1 ORDER BY card_id DESC, prompt_version DESC LIMIT 3`, [sym]) : Promise.resolve([]),
    sym ? q(`SELECT DISTINCT ON (card_id) card_id, direction, entry_date::text AS entry_date, exit_pct, best_pct, best_date::text AS best_date, cause, paragraph, lesson FROM missed_reviews WHERE symbol = $1 ORDER BY card_id DESC, prompt_version DESC LIMIT 3`, [sym]).catch(() => []) : Promise.resolve([]),
  ]);
  return lessonsText(set, sym, own.map((r) => ({ cardId: Number(r.card_id), direction: String(r.direction), entryDate: r.entry_date ? String(r.entry_date).slice(0, 10) : null, worstPct: Number(r.worst_pct), worstDate: r.worst_date ? String(r.worst_date).slice(0, 10) : null, cause: String(r.cause), paragraph: String(r.paragraph), lesson: String(r.lesson ?? "") })),
    ownMissed.map((r) => ({ cardId: Number(r.card_id), direction: String(r.direction), entryDate: r.entry_date ? String(r.entry_date).slice(0, 10) : null, exitPct: Number(r.exit_pct), bestPct: Number(r.best_pct), bestDate: r.best_date ? String(r.best_date).slice(0, 10) : null, cause: String(r.cause), paragraph: String(r.paragraph), lesson: String(r.lesson ?? "") })));
}

export interface LessonsDeps { callModel: CallModel; now: Date; /** When given, the set is asked for in a half-price batch and written when the answer is back. */ batch?: import("./batch").BatchApi }

/** What a set needs besides the model's reply: kept with a batch request so the set can be written when the answer is back. */
interface SetAsk { reviewsN: number; knowableN: number; winnersN: number; missedN: number; causes: unknown; knownIds: number[]; winnerIds: number[]; knownMissedIds: number[] }

/** Write a new lessons set when reviews have been added since the last one (at most one every LESSONS_EVERY_HOURS). */
export async function runLessons(deps: LessonsDeps): Promise<string> {
  const store = await import("./store");
  const settings = await store.loadSettings();
  if (!settings.enabled) return "lessons: the scout is switched off";
  const today = toEt(deps.now).date;
  const reviews = await q(`SELECT DISTINCT ON (card_id) card_id, worst_pct, cause, knowable, missed, lesson FROM loss_reviews ORDER BY card_id, prompt_version DESC`);
  if (!reviews.length) return "lessons: no loss reviews yet";
  const missedRows = await q(`SELECT DISTINCT ON (card_id) card_id, exit_pct, best_pct, cause, knowable, missed, lesson FROM missed_reviews ORDER BY card_id, prompt_version DESC`).catch(() => []);
  const last = await latestLessons();
  const save = async (a: SetAsk, input: string, lessons: Lesson[], replyText: string, model: string, cost: number | null) => {
    const row = await q(`INSERT INTO scout_lessons (revision, reviews_n, knowable_n, winners_n, missed_n, causes, lessons, input_text, reply_text, model, cost_usd) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [LESSONS_REVISION, a.reviewsN, a.knowableN, a.winnersN, a.missedN, JSON.stringify(a.causes), JSON.stringify(lessons), input, replyText, model, cost]);
    // Each lesson on its own log line, so a set can be read back from the deployment's log.
    lessons.forEach((l, i) => console.log(`lessons set #${row[0]?.id} lesson ${i + 1} [${l.cause}; ${l.loserIds.length} losing, ${l.missedIds?.length ?? 0} missed, ${l.winnerIds.length} winning] ${l.rule} APPLIES TO: ${l.appliesWhen}`.slice(0, 1800)));
    return `lessons: set #${row[0]?.id} written, ${lessons.length} lessons from ${a.knowableN} knowable of ${a.reviewsN} loss reviews and ${a.knownMissedIds.length} of ${a.missedN} missed-move reviews, tested against ${a.winnersN} winners${cost === null ? "" : ` ($${cost.toFixed(2)})`}`;
  };
  // A set asked for in a batch: written when its answer is back; while it is out, no second one is asked for.
  const batch = deps.batch ? await import("./batch") : null;
  if (batch && deps.batch) {
    const { noteFailure, noteSuccess } = await import("./retry-guard");
    const got = await batch.begin<SetAsk>("lessons", deps.batch, today);
    for (const f of got.failed) await noteFailure("lessons", "set", f.error);
    for (const r of got.ready) {
      try {
        const lessons = checkLessons(r.reply.text, r.payload.knownIds, r.payload.winnerIds, r.payload.knownMissedIds);
        const said = await save(r.payload, r.userText, lessons, r.reply.text, r.reply.modelServed || settings.model, r.reply.costUsd);
        await batch.done(r.id); await noteSuccess("lessons", "set");
        return said;
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        await batch.done(r.id, why); await noteFailure("lessons", "set", why);
        throw e;
      }
    }
    if (got.out.size) { await batch.sendHeld("lessons", deps.batch); return "lessons: the next set has been asked for at half price; it is written when the answer is back (within the hour, usually)"; }
  }
  // A set written under earlier instructions is replaced at once; otherwise a new one waits for new reviews.
  const current = !!last && last.revision === LESSONS_REVISION;
  if (last && current && last.reviewsN === reviews.length && last.missedN === missedRows.length) return `lessons: nothing new (set #${last.id} covers all ${reviews.length} reviews)`;
  if (last && current && deps.now.getTime() - Date.parse(last.at) < LESSONS_EVERY_HOURS * 3_600_000) return `lessons: ${reviews.length - last.reviewsN} new reviews wait for the next set (set #${last.id} is under ${LESSONS_EVERY_HOURS} hours old)`;
  if ((await store.spendOn(today)).cost >= settings.dailyCapUsd) return "lessons: the scout's daily AI cap is reached; the next set waits";
  // The lessons share the reviews' slice of the day's AI cap, so research always keeps the rest.
  const { reviewBudget, reviewSpend } = await import("./loss-review");
  if ((await reviewSpend(today)) + (batch ? await batch.pendingCost(["loss_review", "missed_review", "lessons"]) : 0) >= reviewBudget(settings.dailyCapUsd)) return "lessons: today's budget for the reviews and lessons is used; the next set waits";

  const cards = new Map((await store.allCards()).map((c) => [c.id, c]));
  const losers: LoserRow[] = reviews.map((r) => {
    const c = cards.get(Number(r.card_id));
    return { cardId: Number(r.card_id), worstPct: Number(r.worst_pct), cause: String(r.cause), knowable: String(r.knowable), missed: String(r.missed ?? ""), lesson: String(r.lesson ?? ""), card: c ? cardLine(c) : null };
  });
  const missed: MissedRow[] = missedRows.map((r) => {
    const c = cards.get(Number(r.card_id));
    return { cardId: Number(r.card_id), exitPct: Number(r.exit_pct), bestPct: Number(r.best_pct), cause: String(r.cause), knowable: String(r.knowable), missed: String(r.missed ?? ""), lesson: String(r.lesson ?? ""), card: c ? cardLine(c) : null };
  });
  const reviewed = new Set([...losers, ...missed].map((l) => l.cardId));
  const wins = await q(`SELECT x.card_id, x.max_gain_pct FROM call_excursions x JOIN tracks t ON t.card_id = x.card_id
    WHERE x.max_gain_pct >= $1 AND (x.max_loss_pct IS NULL OR x.max_loss_pct > $2) AND t.entry_date IS NOT NULL AND t.price_check IS NULL
      AND NOT EXISTS (SELECT 1 FROM track_events e WHERE e.card_id = x.card_id AND e.kind = 'excluded')`, [WINNER_GAIN_PCT, LOSS_TRIGGER_PCT]);
  const winners: WinnerRow[] = wins.flatMap((w) => { const c = cards.get(Number(w.card_id)); return c && !reviewed.has(c.id) ? [{ cardId: c.id, bestPct: Number(w.max_gain_pct), card: cardLine(c) }] : []; });
  const known = losers.filter(isKnowable), knownMissed = missed.filter(isKnowable);

  const input = buildLessonsInput(losers, winners, today, missed);
  const ask: SetAsk = { reviewsN: losers.length, knowableN: known.length, winnersN: winners.length, missedN: missed.length, causes: causeTally(losers), knownIds: known.map((l) => l.cardId), winnerIds: winners.map((w) => w.cardId), knownMissedIds: knownMissed.map((m) => m.cardId) };
  let lessons: Lesson[] = [], replyText = "", model = settings.model, cost: number | null = null;
  if (known.length + knownMissed.length >= LESSON_MIN_CARDS) {
    // A set that failed several times in a row rests a day instead of being asked for again on every run.
    const { resting, noteFailure, noteSuccess } = await import("./retry-guard");
    if ((await resting("lessons")).has("set")) return "lessons: the last tries failed; the next one is a day after the last";
    if (batch && deps.batch) {
      await batch.hold("lessons", "set", { model: settings.model, effort: "high", user: input }, ask);
      await batch.sendHeld("lessons", deps.batch);
      return `lessons: a new set has been asked for at half price, from ${known.length} knowable of ${losers.length} loss reviews; it is written when the answer is back (within the hour, usually)`;
    }
    try {
      const reply = await deps.callModel({ model: settings.model, effort: "high", user: input, purpose: "lessons" });
      await store.logLlmCall({ etDate: today, model: settings.model, purpose: "lessons", usage: reply.usage, costUsd: reply.costUsd, ok: true });
      lessons = checkLessons(reply.text, ask.knownIds, ask.winnerIds, ask.knownMissedIds);
      replyText = reply.text; model = reply.modelServed ?? settings.model; cost = reply.costUsd;
      await noteSuccess("lessons", "set");
    } catch (e) {
      await noteFailure("lessons", "set", e instanceof Error ? e.message : String(e));
      throw e;
    }
  }
  return save(ask, input, lessons, replyText, model, cost);
}
