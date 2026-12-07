/**
 * Every idea, carded or turned away (Vadim, 7 Dec 2026: "track everything for sure"; from the Berkshire letters: the
 * costliest mistakes are the stocks not bought). Each research request with a ticker gets an entry at the open after
 * it was turned away, by the same rule as a held-back card, and its return against SPY 10, 30, 60 and 90 days on,
 * whatever the reason it got no card (a repeat, no evidence, a short under $5, no trades). A carded idea uses its
 * card's recorded entry (call_entries). Nothing here is scored or changes a card: it shows whether the turning away was
 * right. An idea whose side was not known when it was turned away is measured as a long and marked so.
 */
import { addDays, toEt } from "../time";
import type { DailyBarRow } from "./store";
import { entryBar, excessReturn, signedReturn } from "./tracking";

export const MARK_DAYS = [10, 30, 60, 90] as const;

export const KIND_LABEL = {
  card: "Got a card",
  repeat: "Turned away: a repeat of a card in the last 14 days",
  no_evidence: "Turned away: no evidence found",
  short_under_5: "Turned away: short under $5",
  no_trades: "Turned away: no real trades",
  no_price: "Turned away: no US price data",
  story_skipped: "Story desk passed on it",
  other: "Turned away: other",
} as const;
export type MarkKind = keyof typeof KIND_LABEL;

/** Pure: why an idea got no card, as a group; null for outcomes that were not a decision (queued, cut off, an error). */
export function markKind(outcome: string, reason: string | null): MarkKind | null {
  if (outcome === "card") return "card";
  if (outcome !== "rejected") return null;
  const r = (reason ?? "").trim();
  if (/^(waiting|daily LLM cap)/i.test(r)) return null;
  if (/^duplicate|already (calls|has a card)|repeat/i.test(r)) return "repeat";
  if (/^no evidence/i.test(r)) return "no_evidence";
  if (/^short under/i.test(r)) return "short_under_5";
  if (/^no real trades/i.test(r)) return "no_trades";
  if (/^no US price/i.test(r)) return "no_price";
  if (/^story desk skipped/i.test(r)) return "story_skipped";
  return "other";
}

/** Pure: the side named in a turned-away idea's reason ("already calls long NDAQ"), else null. */
export function sideOf(reason: string | null): "long" | "short" | null {
  const m = (reason ?? "").match(/\bcalls (long|short)\b|\b(long|short)s? under\b|^short under/i);
  if (!m) return null;
  return /short/i.test(m[0]) ? "short" : "long";
}

export interface Marks { through: string; ex: Record<(typeof MARK_DAYS)[number], number | null>; maxGainPct: number; maxLossPct: number }

const r2 = (x: number) => Math.round(x * 10000) / 100;

/**
 * Pure: an idea's return against SPY (excess, %) at the close 10, 30, 60 and 90 calendar days after its entry (the
 * last session on or before that day; null until it has passed), and its best and worst close since entry.
 */
export function markIdea(direction: "long" | "short", entry: { date: string; price: number }, sym: DailyBarRow[], spy: DailyBarRow[]): Marks | null {
  const bars = sym.filter((b) => b.date >= entry.date).sort((a, b) => a.date.localeCompare(b.date));
  const spyBars = spy.filter((b) => b.date >= entry.date).sort((a, b) => a.date.localeCompare(b.date));
  const spyEntry = spyBars.find((b) => b.date === entry.date)?.o;
  if (!bars.length || !(entry.price > 0) || !spyEntry) return null;
  const last = bars[bars.length - 1];
  const at = (n: number) => {
    const day = addDays(entry.date, n);
    if (day > last.date) return null;
    const b = bars.filter((x) => x.date <= day).at(-1), s = spyBars.filter((x) => x.date <= day).at(-1);
    if (!b || !s) return null;
    return r2(excessReturn(direction, signedReturn(direction, entry.price, b.c), s.c / spyEntry - 1));
  };
  let best = 0, worst = 0;
  for (const b of bars) { const r = signedReturn(direction, entry.price, b.c); best = Math.max(best, r); worst = Math.min(worst, r); }
  return { through: last.date, ex: { 10: at(10), 30: at(30), 60: at(60), 90: at(90) }, maxGainPct: r2(best), maxLossPct: r2(worst) };
}

export interface MarkRow { kind: MarkKind; sideKnown: boolean; ex: Record<(typeof MARK_DAYS)[number], number | null> }
export interface MarkGroup { kind: MarkKind; label: string; ideas: number; measured: number; sideUnknown: number; at: Record<(typeof MARK_DAYS)[number], { n: number; avg: number | null; ahead: number | null }> }

/** Pure: each group's ideas, and at each horizon how many have a reading, the average excess and the share ahead of SPY. */
export function markGroups(rows: MarkRow[]): MarkGroup[] {
  return (Object.keys(KIND_LABEL) as MarkKind[]).map((kind) => {
    const rs = rows.filter((r) => r.kind === kind);
    const at = Object.fromEntries(MARK_DAYS.map((d) => {
      const xs = rs.map((r) => r.ex[d]).filter((x): x is number => x !== null);
      return [d, { n: xs.length, avg: xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null, ahead: xs.length ? xs.filter((x) => x > 0).length / xs.length : null }];
    })) as MarkGroup["at"];
    return { kind, label: KIND_LABEL[kind], ideas: rs.length, measured: rs.filter((r) => r.ex[10] !== null).length, sideUnknown: rs.filter((r) => !r.sideKnown).length, at };
  }).filter((g) => g.ideas > 0);
}

/**
 * Record new ideas, fetch the bars their stocks need (most are not in the daily bar job), set each one's entry once,
 * and refresh every idea's readings. Returns a line for the job log.
 */
export async function runIdeaMarks(now = new Date(), deadline = Date.now() + 240_000): Promise<string> {
  const { query: q } = await import("../db");
  const store = await import("./store");
  const today = toEt(now).date;
  // 1. New ideas: every research request with a ticker whose outcome was a decision.
  const fresh = await q(`SELECT c.id, c.created_at, c.outcome, c.reason, c.card_id, upper(c.tickers_hint[1]) AS sym FROM candidates c
    WHERE c.outcome IN ('card', 'rejected') AND NOT EXISTS (SELECT 1 FROM idea_marks m WHERE m.candidate_id = c.id) ORDER BY c.id LIMIT 3000`);
  const entries = new Map((await store.callEntries()).map((e) => [e.cardId, e]));
  const ins: unknown[][] = [];
  for (const r of fresh) {
    const kind = markKind(r.outcome, r.reason);
    const cardEntry = r.card_id ? entries.get(Number(r.card_id)) : undefined;
    const sym = (cardEntry?.symbol ?? r.sym ?? "").trim();
    if (!kind || !sym || !/^[A-Z][A-Z0-9.\-]{0,9}$/.test(sym)) { ins.push([r.id, null, r.created_at, null, null, false, "none", null, null, "not tracked: no ticker, or not a decision"]); continue; }
    if (kind === "card" && !cardEntry) continue; // the card's own entry is recorded first (the excursions job)
    const side = cardEntry?.direction ?? sideOf(r.reason);
    ins.push([r.id, r.card_id ?? null, r.created_at, sym, side ?? "long", !!side, kind, cardEntry?.entryDate ?? null, cardEntry?.entryPrice ?? null, null]);
  }
  const col = (i: number) => ins.map((x) => x[i]);
  if (ins.length) await q(`INSERT INTO idea_marks (candidate_id, card_id, created_at, symbol, direction, side_known, kind, entry_date, entry_price, note)
    SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::timestamptz[], $4::text[], $5::text[], $6::boolean[], $7::text[], $8::date[], $9::float8[], $10::text[]) ON CONFLICT DO NOTHING`,
  [col(0), col(1), col(2), col(3), col(4), col(5), col(6), col(7), col(8), col(9)]);
  const added = ins.filter((x) => x[6] !== "none").length;
  // 2. Bars for the stocks of turned-away ideas (from three days before the first such idea), and SPY.
  const rows = await q(`SELECT candidate_id, created_at, symbol, direction, kind, entry_date::text AS entry_date, entry_price FROM idea_marks WHERE kind <> 'none' AND (note IS NULL OR note NOT LIKE 'no prices%')`);
  const { marketDataFromEnv } = await import("../alpaca");
  const data = marketDataFromEnv();
  let fetched = 0;
  if (data) {
    const need = new Map<string, string>();
    for (const r of rows) { const d = addDays(toEt(new Date(r.created_at)).date, -3); if (!need.has(r.symbol) || d < need.get(r.symbol)!) need.set(r.symbol, d); }
    need.set("SPY", [...need.values()].sort()[0] ?? today);
    const lastOf = await store.lastBarDates([...need.keys()]);
    const groups = new Map<string, string[]>();
    for (const [sym, from] of need) {
      const last = lastOf.get(sym);
      if (last && last >= addDays(today, -1)) continue;
      const start = last && last >= from ? addDays(last, -4) : from;
      if (start > today) continue;
      groups.set(start, [...(groups.get(start) ?? []), sym]);
    }
    for (const [start, syms] of [...groups.entries()].sort()) {
      for (let i = 0; i < syms.length; i += 50) {
        if (Date.now() > deadline - 60_000) break;
        const bars = await data.getDailyBars(syms.slice(i, i + 50), start, today).catch(() => []);
        fetched += await store.upsertBars(bars.filter((b) => b.date < today || toEt(now).minutes >= 16 * 60 + 15));
      }
    }
  }
  // 3. Entries (once) and readings.
  const first = rows.map((r) => toEt(new Date(r.created_at)).date).sort()[0];
  if (!first) return `idea marks: ${added} new ideas, none to measure yet`;
  const syms = [...new Set(rows.map((r) => r.symbol as string)), "SPY"];
  const all = await store.loadBars(syms, addDays(first, -3), today);
  const bySym = new Map<string, DailyBarRow[]>();
  for (const b of all) bySym.set(b.symbol, [...(bySym.get(b.symbol) ?? []), b]);
  const spy = bySym.get("SPY") ?? [];
  let entered = 0, unpriced = 0;
  const upd: Array<[number, string, number | null, number | null, number | null, number | null, number, number, string | null, number | null]> = [];
  for (const r of rows) {
    if (Date.now() > deadline) break;
    let entry = r.entry_date && r.entry_price ? { date: String(r.entry_date).slice(0, 10), price: Number(r.entry_price) } : null;
    const sym = bySym.get(r.symbol) ?? [];
    let isNew = false;
    if (!entry) {
      const day = toEt(new Date(r.created_at)).date;
      const b = entryBar(sym, day, new Date(r.created_at).toISOString());
      if (!b || !(b.o > 0)) {
        // Five days with no bar after it was turned away: a foreign or dead symbol; not fetched again.
        if (day < addDays(today, -5)) { await q(`UPDATE idea_marks SET note = 'no prices: no US daily bars after the idea', updated_at = now() WHERE candidate_id = $1`, [r.candidate_id]); unpriced++; }
        continue;
      }
      entry = { date: b.date, price: b.o };
      isNew = true;
      entered++;
    }
    const m = markIdea(r.direction, entry, sym, spy);
    if (!m && !isNew) continue;
    upd.push([Number(r.candidate_id), m?.through ?? entry.date, m?.ex[10] ?? null, m?.ex[30] ?? null, m?.ex[60] ?? null, m?.ex[90] ?? null, m?.maxGainPct ?? 0, m?.maxLossPct ?? 0, isNew ? entry.date : null, isNew ? entry.price : null]);
  }
  // One statement per 500 ideas; an entry is set only where none is recorded yet.
  for (let i = 0; i < upd.length; i += 500) {
    const b = upd.slice(i, i + 500), c = (k: number) => b.map((x) => x[k]);
    await q(`UPDATE idea_marks m SET through_date = u.through, ex10 = u.e10, ex30 = u.e30, ex60 = u.e60, ex90 = u.e90, max_gain_pct = u.g, max_loss_pct = u.l,
        entry_date = coalesce(m.entry_date, u.ed), entry_price = coalesce(m.entry_price, u.ep), updated_at = now()
      FROM unnest($1::bigint[], $2::date[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[], $8::float8[], $9::date[], $10::float8[]) AS u(id, through, e10, e30, e60, e90, g, l, ed, ep)
      WHERE m.candidate_id = u.id`, [c(0), c(1), c(2), c(3), c(4), c(5), c(6), c(7), c(8), c(9)]);
  }
  const measured = upd.filter((x) => x[2] !== null).length;
  return `idea marks: ${added} new ideas, ${entered} entries set, ${measured} measured, ${unpriced} without US prices; ${fetched} bars fetched`;
}
