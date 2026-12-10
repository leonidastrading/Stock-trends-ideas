/**
 * Reports only: what the calls would have made under ideas that are not rules (a profit target, the scout's own top
 * picks, one call per stock), and the pass mark (config/pass-mark.ts). Nothing here shapes a card or changes a
 * recorded result. Every call is measured as if it never exited, on the stored daily bars.
 */
import { PASS_MARK } from "@/config/pass-mark";
import { query as q } from "../db";

export const WHAT_IF = { targetPct: 10, topOfDay: 5 } as const;

/** One tracked call as the bars show it. Returns are fractions, counted with the call's direction. */
export interface CallFact {
  cardId: number; symbol: string; direction: "long" | "short"; cardDate: string; entryDate: string;
  /** Entry to the latest close, and SPY over the same days (negative of SPY's move for a short). */
  hold: number; spy: number;
  /** What a resting order at the target would have filled at: the target, or the open of a day that opened past it. Null when the target was never reached. */
  target: number | null;
  /** The same two figures at the pass mark's day; null until the call is that old. */
  atMark: number | null; spyAtMark: number | null;
}

interface FactRow { cardId: number; symbol: string; direction: "long" | "short"; cardDate: string; entryDate: string; entry: number; spyEntry: number; lastClose: number; spyLast: number; hitOpen: number | null; markClose: number | null; spyMark: number | null }

/** Pure: one call's figures from its prices. */
export function factOf(r: FactRow, targetPct: number = WHAT_IF.targetPct): CallFact {
  const sign = r.direction === "long" ? 1 : -1;
  const ret = (px: number, from: number) => sign * (px / from - 1);
  const level = r.entry * (1 + (sign * targetPct) / 100);
  // A day that opens beyond the target fills at the open: better than the target, for a long and a short alike.
  const fill = r.hitOpen === null ? null : r.direction === "long" ? Math.max(r.hitOpen, level) : Math.min(r.hitOpen, level);
  return {
    cardId: r.cardId, symbol: r.symbol, direction: r.direction, cardDate: r.cardDate, entryDate: r.entryDate,
    hold: ret(r.lastClose, r.entry), spy: ret(r.spyLast, r.spyEntry), target: fill === null ? null : ret(fill, r.entry),
    atMark: r.markClose === null ? null : ret(r.markClose, r.entry), spyAtMark: r.spyMark === null ? null : ret(r.spyMark, r.spyEntry),
  };
}

/**
 * Every tracked call with an entry (promoted and late; excluded calls left out), from the stored daily bars. The
 * target is looked for from the session after the entry day, since the entry day's high may have come before the entry.
 */
export async function loadCallFacts(): Promise<CallFact[]> {
  const up = 1 + WHAT_IF.targetPct / 100, down = 1 - WHAT_IF.targetPct / 100;
  const rows = await q(
    `WITH last_day AS (SELECT max(date) AS d FROM daily_bars WHERE symbol = 'SPY'),
     t AS (SELECT t.card_id, t.symbol, t.direction, t.card_date, t.entry_date, t.entry_price::float8 * t.split_factor::float8 AS e, t.spy_entry::float8 AS se
           FROM tracks t WHERE t.entry_date IS NOT NULL AND t.entry_price > 0 AND t.spy_entry > 0
             AND NOT EXISTS (SELECT 1 FROM track_events x WHERE x.card_id = t.card_id AND x.kind = 'excluded'))
     SELECT t.card_id, t.symbol, t.direction, t.card_date, t.entry_date, t.e, t.se, lc.c AS last_c, ls.c AS spy_c, hit.o AS hit_o, m.c AS mark_c, sm.c AS spy_mark
     FROM t
     JOIN LATERAL (SELECT b.c FROM daily_bars b WHERE b.symbol = t.symbol AND b.date >= t.entry_date ORDER BY b.date DESC LIMIT 1) lc ON true
     JOIN LATERAL (SELECT b.c FROM daily_bars b WHERE b.symbol = 'SPY' AND b.date >= t.entry_date ORDER BY b.date DESC LIMIT 1) ls ON true
     LEFT JOIN LATERAL (SELECT b.o FROM daily_bars b WHERE b.symbol = t.symbol AND b.date > t.entry_date
        AND ((t.direction = 'long' AND b.h >= t.e * $1) OR (t.direction = 'short' AND b.l <= t.e * $2)) ORDER BY b.date LIMIT 1) hit ON true
     LEFT JOIN LATERAL (SELECT b.c FROM daily_bars b WHERE b.symbol = t.symbol AND b.date > t.entry_date AND b.date <= t.entry_date + $3::int ORDER BY b.date DESC LIMIT 1) m ON (SELECT d FROM last_day) >= t.entry_date + $3::int
     LEFT JOIN LATERAL (SELECT b.c FROM daily_bars b WHERE b.symbol = 'SPY' AND b.date > t.entry_date AND b.date <= t.entry_date + $3::int ORDER BY b.date DESC LIMIT 1) sm ON (SELECT d FROM last_day) >= t.entry_date + $3::int
     ORDER BY t.card_id`, [up, down, PASS_MARK.days]);
  const day = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return rows.map((r) => factOf({ cardId: Number(r.card_id), symbol: String(r.symbol), direction: r.direction as "long" | "short", cardDate: day(r.card_date), entryDate: day(r.entry_date), entry: Number(r.e), spyEntry: Number(r.se), lastClose: Number(r.last_c), spyLast: Number(r.spy_c), hitOpen: n(r.hit_o), markClose: n(r.mark_c), spyMark: r.mark_c === null || r.mark_c === undefined ? null : n(r.spy_mark) }));
}

export interface WhatIfRow { key: string; calls: number; hold: number | null; overSpy: number | null; winPct: number | null; withTarget: number | null; hits: number; gapped: number; gapFill: number | null }

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Pure: one line of the what-if table. */
export function whatIfRow(key: string, facts: CallFact[]): WhatIfRow {
  const hits = facts.filter((f) => f.target !== null);
  const gapped = hits.filter((f) => f.target! > WHAT_IF.targetPct / 100 + 0.0005);
  return {
    key, calls: facts.length, hold: mean(facts.map((f) => f.hold)), overSpy: mean(facts.map((f) => f.hold - f.spy)),
    winPct: facts.length ? (100 * facts.filter((f) => f.hold > 0).length) / facts.length : null,
    withTarget: mean(facts.map((f) => f.target ?? f.hold)), hits: hits.length, gapped: gapped.length, gapFill: mean(gapped.map((f) => f.target!)),
  };
}

/** Pure: the first call on each stock and side (by entry day, then card number): one stock counts once. */
export function oncePerStock(facts: CallFact[]): CallFact[] {
  const first = new Map<string, CallFact>();
  for (const f of facts.slice().sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.cardId - b.cardId)) if (!first.has(`${f.symbol}|${f.direction}`)) first.set(`${f.symbol}|${f.direction}`, f);
  return [...first.values()];
}

export type DayRank = "top" | "upper" | "lower";

/**
 * Pure: where each call stood among the calls of its day by the scout's own rank score. "top" is the day's five
 * highest; the rest are split into the upper and lower half of the day. A day needs more than five ranked calls.
 */
export function dayRanks(facts: CallFact[], rankOf: (cardId: number) => number | null): Map<number, DayRank> {
  const byDay = new Map<string, Array<{ id: number; rank: number }>>();
  for (const f of facts) { const r = rankOf(f.cardId); if (r !== null) byDay.set(f.cardDate, [...(byDay.get(f.cardDate) ?? []), { id: f.cardId, rank: r }]); }
  const out = new Map<number, DayRank>();
  for (const day of byDay.values()) {
    if (day.length <= WHAT_IF.topOfDay) continue;
    day.sort((a, b) => b.rank - a.rank || a.id - b.id).forEach((c, i) => out.set(c.id, i < WHAT_IF.topOfDay ? "top" : i < day.length / 2 ? "upper" : "lower"));
  }
  return out;
}

export interface MarkRow { group: string; judged: number; waiting: number; winPct: number | null; overSpyPct: number | null; verdict: "pass" | "fail" | "waiting" }

/** Pure: the pass mark for one group of calls made under the freeze. */
export function markRow(group: string, facts: CallFact[]): MarkRow {
  const judged = facts.filter((f) => f.atMark !== null);
  const winPct = judged.length ? (100 * judged.filter((f) => f.atMark! > 0).length) / judged.length : null;
  const over = mean(judged.map((f) => f.atMark! - (f.spyAtMark ?? 0)));
  const overSpyPct = over === null ? null : over * 100;
  const verdict = judged.length < PASS_MARK.minCards ? "waiting" : (winPct ?? 0) >= PASS_MARK.winPct || (overSpyPct ?? -Infinity) >= PASS_MARK.overSpyPct ? "pass" : "fail";
  return { group, judged: judged.length, waiting: facts.length - judged.length, winPct, overSpyPct, verdict };
}

/** Pure: the pass mark's six groups, in the order they were named. */
export function markRows(facts: CallFact[], statusOf: (cardId: number) => string | null, ranks: Map<number, DayRank>): MarkRow[] {
  const pick: Record<(typeof PASS_MARK.groups)[number], (f: CallFact) => boolean> = {
    "All calls": () => true, Longs: (f) => f.direction === "long", Shorts: (f) => f.direction === "short",
    Promoted: (f) => statusOf(f.cardId) === "promoted", Late: (f) => statusOf(f.cardId) === "late", "Top 5 of the day": (f) => ranks.get(f.cardId) === "top",
  };
  return PASS_MARK.groups.map((g) => markRow(g, facts.filter(pick[g])));
}
