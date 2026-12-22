/**
 * Every call, as if it had never exited: the entry is recorded once (table call_entries, append-only), and from it the
 * best and worst the paper trade reached on any day since, through the latest close, whatever the exit rules did
 * (table call_excursions, refreshed by the hourly "excursions" job). A card with a paper track uses the track's entry;
 * a card held back by the gates has none, so it gets a shadow entry at the open after it was written, by the same rule,
 * and is marked as such (it is never scored). Daily highs and lows: the best is the best intraday price, the worst the
 * worst; on an entry day where the entry was mid-session (the live price) only that day's close counts, because the
 * day's earlier prices came before the entry.
 */
import { toEt, addDays } from "../time";
import type { DailyBarRow } from "./store";
import { entryBar, signedReturn } from "./tracking";
import { inSession } from "./drift-list";

export const STAKE = 1000;

export interface Excursion {
  throughDate: string; lastClose: number; heldPct: number;
  maxGainPct: number; maxGainDate: string; maxGainPrice: number;
  maxLossPct: number; maxLossDate: string; maxLossPrice: number;
  /** Days from entry to the best and to the worst. */
  daysToGain: number; daysToLoss: number;
  /**
   * The first date after the worst point when the position closed back at break-even or better (null: not yet, or it
   * was never underwater), and the calendar days from entry to it, or to the latest close if not recovered (0 when it
   * was never underwater).
   */
  recoveredDate?: string | null; daysUnderwater?: number;
  /** The call's signed return at the close 10, 30, 60 and 90 calendar days after entry (the last session on or before that day), %; null until that day has passed. */
  ret10?: number | null; ret30?: number | null; ret60?: number | null; ret90?: number | null;
  /**
   * The side rule (Vadim, 23 Dec 2026), kept beside the scored result for every card: a long is held with no stop,
   * target or catalyst exit (its result is the latest close); a short is covered at a 10% profit, filled at that
   * price, or at the open when the stock gaps past it (a 50% gap down is a 50% gain, not 10%), else marked at the
   * latest close. `sideDate` is the cover date (null: still open), `sideGap` whether it filled at a gap open.
   */
  sidePct?: number; sideDate?: string | null; sideFill?: number | null; sideGap?: boolean;
}

/** The side rule's short profit target, %. */
export const SIDE_SHORT_TARGET = 10;

/** Pure: a short covered at the target, or at the open when it gaps past it; null when the target was never reached. */
export function shortTarget(entry: { date: string; price: number }, bars: DailyBarRow[], midSession: boolean, targetPct = SIDE_SHORT_TARGET): { date: string; fill: number; gap: boolean } | null {
  const target = entry.price * (1 - targetPct / 100);
  for (const b of bars) {
    // On a mid-session entry day only the close came after the entry.
    if (b.date === entry.date && midSession) { if (b.c <= target) return { date: b.date, fill: b.c, gap: false }; continue; }
    if (b.date > entry.date && b.o <= target) return { date: b.date, fill: b.o, gap: true };
    if (b.l <= target) return { date: b.date, fill: target, gap: false };
  }
  return null;
}

/** Calendar days after entry at which the never-exit study reads the call's return. */
export const RETURN_DAYS = [10, 30, 60, 90] as const;

const r2 = (x: number) => Math.round(x * 10000) / 100;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400_000);

/** Pure: was the entry mid-session (a live price, not the day's open)? */
export const intradayEntry = (price: number, bar: DailyBarRow | undefined) => !!bar && Math.abs(price / bar.o - 1) > 0.0005;

/**
 * Pure: a day-to-day move no stock makes without a split or a reused ticker (the open below 55% or above 180% of the
 * previous close): the prices cannot be compared across it, so the call is not measured.
 */
export function brokenSeries(bars: DailyBarRow[]): string | null {
  for (let i = 1; i < bars.length; i++) {
    const r = bars[i].o / bars[i - 1].c;
    if (r < 0.55 || r > 1.8) return `${bars[i].date}: opened at ${Math.round(r * 100)}% of the previous close (a split or a reused ticker?)`;
  }
  return null;
}

/** Pure: the best and worst since entry, through the last bar, for a long or a short. */
export function excursion(direction: "long" | "short", entry: { date: string; price: number }, symBars: DailyBarRow[]): Excursion | null {
  const bars = symBars.filter((b) => b.date >= entry.date).sort((a, b) => a.date.localeCompare(b.date));
  if (!bars.length || !(entry.price > 0)) return null;
  const midSession = bars[0].date === entry.date && intradayEntry(entry.price, bars[0]);
  let gain = { pct: -Infinity, date: entry.date, price: entry.price }, loss = { pct: Infinity, date: entry.date, price: entry.price };
  for (const b of bars) {
    const sameDay = b.date === entry.date && midSession;
    const hi = sameDay ? b.c : b.h, lo = sameDay ? b.c : b.l;
    const best = direction === "long" ? hi : lo, worst = direction === "long" ? lo : hi;
    const g = signedReturn(direction, entry.price, best), l = signedReturn(direction, entry.price, worst);
    if (g > gain.pct) gain = { pct: g, date: b.date, price: best };
    if (l < loss.pct) loss = { pct: l, date: b.date, price: worst };
  }
  const last = bars[bars.length - 1];
  // Never better than flat nor worse than flat would hide that the trade started at the entry price.
  if (gain.pct < 0) gain = { pct: 0, date: entry.date, price: entry.price };
  if (loss.pct > 0) loss = { pct: 0, date: entry.date, price: entry.price };
  // Back to break-even: the first close after the worst point at or beyond the entry, on the call's side.
  const underwater = loss.pct < 0;
  const recovered = underwater ? bars.find((b) => b.date > loss.date && signedReturn(direction, entry.price, b.c) >= 0) ?? null : null;
  const daysUnderwater = !underwater ? 0 : days(entry.date, recovered ? recovered.date : last.date);
  const at = (n: number) => {
    const day = addDays(entry.date, n);
    if (day > last.date) return null;
    const b = bars.filter((x) => x.date <= day).at(-1);
    return b ? r2(signedReturn(direction, entry.price, b.c)) : null;
  };
  const hit = direction === "short" ? shortTarget(entry, bars, midSession) : null;
  const side = hit ? { sidePct: r2(signedReturn("short", entry.price, hit.fill)), sideDate: hit.date, sideFill: hit.fill, sideGap: hit.gap } : { sidePct: r2(signedReturn(direction, entry.price, last.c)), sideDate: null, sideFill: null, sideGap: false };
  return {
    ...side,
    recoveredDate: recovered?.date ?? null, daysUnderwater, ret10: at(10), ret30: at(30), ret60: at(60), ret90: at(90),
    throughDate: last.date, lastClose: last.c, heldPct: r2(signedReturn(direction, entry.price, last.c)),
    maxGainPct: r2(gain.pct), maxGainDate: gain.date, maxGainPrice: gain.price, maxLossPct: r2(loss.pct), maxLossDate: loss.date, maxLossPrice: loss.price,
    daysToGain: days(entry.date, gain.date), daysToLoss: days(entry.date, loss.date),
  };
}

/** Dollars on the Scoreboard's paper stake. */
export const dollars = (pct: number) => Math.round((pct / 100) * STAKE);

export interface CallCard { id: number; createdAt: string; status: string; primaryTicker: string | null; direction: "long" | "short" }

/** Pure: the shadow entry of a card with no paper track: the open of the session after it was written (same rule as a track). */
export function shadowEntry(c: CallCard, bars: DailyBarRow[] | undefined): { date: string; price: number } | null {
  const b = entryBar(bars, toEt(new Date(c.createdAt)).date, c.createdAt);
  return b && b.o > 0 ? { date: b.date, price: b.o } : null;
}

/**
 * Record entries for calls that have none, fetch the bars a held-back card's symbol needs (those symbols are not in the
 * daily bar job), and refresh every call's best and worst. Returns a line for the job log.
 */
export async function runExcursions(now = new Date(), deadline = Infinity): Promise<string> {
  const store = await import("./store");
  const { marketDataFromEnv } = await import("../alpaca");
  const data = marketDataFromEnv();
  const today = toEt(now).date;
  // A late-open window's live entries are cleared first, so the open (not the live price) is what gets recorded here.
  await import("./tracking").then(({ fixLateOpenEntries }) => fixLateOpenEntries());
  const [cards, tracks, entries] = await Promise.all([store.callCards(), store.allTracks(), store.callEntries()]);
  const trackOf = new Map(tracks.map((t) => [t.cardId, t]));
  const entryOf = new Map(entries.map((e) => [e.cardId, e]));
  const calls = cards.filter((c) => c.primaryTicker);
  // Bars for symbols of held-back cards: the daily job only keeps bars for tracked symbols.
  let fetched = 0;
  if (data) {
    const tracked = new Set(tracks.map((t) => t.symbol));
    const need = new Map<string, string>();
    for (const c of calls) if (!trackOf.has(c.id) && !tracked.has(c.primaryTicker!)) { const d = addDays(toEt(new Date(c.createdAt)).date, -3); if (!need.has(c.primaryTicker!) || d < need.get(c.primaryTicker!)!) need.set(c.primaryTicker!, d); }
    const lastOf = await store.lastBarDates([...need.keys()]);
    const groups = new Map<string, string[]>();
    for (const [sym, from] of need) {
      const last = lastOf.get(sym);
      const start = last && last >= from ? addDays(last, -4) : from;
      if (start > today) continue;
      groups.set(start, [...(groups.get(start) ?? []), sym]);
    }
    for (const [start, syms] of [...groups.entries()].sort()) {
      if (Date.now() > deadline - 30_000) break;
      fetched += await import("./tracking").then(({ ingestBars }) => ingestBars(data, syms, start, now)).then((r) => r.written, () => 0);
    }
  }
  const earliest = calls.map((c) => toEt(new Date(c.createdAt)).date).sort()[0];
  if (!earliest) return "excursions: no calls yet";
  const syms = [...new Set(calls.map((c) => c.primaryTicker!))];
  const all = await store.loadBars(syms, addDays(earliest, -3), today);
  const bySym = new Map<string, DailyBarRow[]>();
  for (const b of all) bySym.set(b.symbol, [...(bySym.get(b.symbol) ?? []), b]);
  let recorded = 0, measured = 0, skipped = 0;
  const rows: Array<Parameters<typeof store.upsertExcursion>[0]> = [];
  for (const c of calls) {
    if (Date.now() > deadline) break;
    const t = trackOf.get(c.id);
    const sym = t?.symbol ?? c.primaryTicker!;
    let e = entryOf.get(c.id);
    if (!e) {
      const fromTrack = t?.entryDate && t.entryPrice ? { date: t.entryDate, price: t.entryPriceRaw ?? t.entryPrice } : null;
      // A held-back card written during the session enters at the price when it was written (the whole market's minute
      // bar, free once 15 minutes old), like a live paper entry; outside the session, at the next open (Vadim, 14 Dec 2026).
      const at = new Date(c.createdAt);
      let live: { date: string; price: number } | null = null;
      if (!fromTrack && inSession(at) && data?.getMinuteBars) {
        const p = (await data.getMinuteBars(sym, new Date(at.getTime() - 20 * 60000), new Date(at.getTime() + 60000), "sip").catch(() => [])).filter((b) => b.t <= c.createdAt && b.c > 0).at(-1)?.c ?? null;
        if (p) live = { date: toEt(at).date, price: p };
        else if (now.getTime() - at.getTime() < 86400_000) continue; // the minute bars are not out yet: try again next hour
      }
      const shadow = fromTrack || live ? null : shadowEntry(c, bySym.get(sym));
      const got = fromTrack ?? live ?? shadow;
      if (!got) continue;
      e = { cardId: c.id, symbol: sym, direction: t?.direction ?? c.direction, entryDate: got.date, entryPrice: got.price, basis: fromTrack ? "paper track" : live ? "shadow: price when written (card held back, not scored)" : "shadow: next open (card held back, not scored)", recordedAt: now.toISOString() };
      await store.addCallEntry(e);
      recorded++;
    }
    // A track's entry on today's split-adjusted prices (as the Scoreboard uses it); a shadow entry as recorded.
    const price = t?.entryDate && t.entryPrice && e.basis === "paper track" ? t.entryPrice : e.entryPrice;
    const series = (bySym.get(sym) ?? []).filter((b) => b.date >= e!.entryDate);
    const broken = t?.priceCheck ?? t?.excluded ?? brokenSeries(series);
    const x = broken ? null : excursion(e.direction, { date: e.entryDate, price }, series);
    if (!x) { skipped++; rows.push({ cardId: c.id, x: null, note: broken ? `not measured: ${broken}` : "no prices since entry yet" }); continue; }
    rows.push({ cardId: c.id, x, note: null });
    measured++;
  }
  for (const r of rows) await store.upsertExcursion(r);
  return `excursions: ${recorded} entr${recorded === 1 ? "y" : "ies"} recorded, ${measured} calls measured, ${skipped} not measured; ${fetched} bars fetched for held-back cards`;
}

export type FirstTouch = { hit: "gain" | "loss" | "both" | null; date: string | null };

/**
 * Pure: whether the trade was up `pct`% before it was down `pct`% (Vadim, 15 Dec 2026), from the entry through the
 * latest close, ignoring every exit (like the best run-up and worst drawdown beside it). Daily highs and lows: a long
 * gains at the high and loses at the low, a short the other way; on a mid-session entry day only the close counts.
 * "both" is a day that reached both, which daily bars cannot order; null is neither yet.
 */
export function firstTouch(direction: "long" | "short", entry: { date: string; price: number }, symBars: DailyBarRow[], pct = 10): FirstTouch {
  const bars = symBars.filter((b) => b.date >= entry.date).sort((a, b) => a.date.localeCompare(b.date));
  if (!bars.length || !(entry.price > 0)) return { hit: null, date: null };
  const midSession = bars[0].date === entry.date && intradayEntry(entry.price, bars[0]);
  for (const b of bars) {
    const sameDay = b.date === entry.date && midSession;
    const hi = sameDay ? b.c : b.h, lo = sameDay ? b.c : b.l;
    const best = signedReturn(direction, entry.price, direction === "long" ? hi : lo) * 100;
    const worst = signedReturn(direction, entry.price, direction === "long" ? lo : hi) * 100;
    const up = best >= pct, down = worst <= -pct;
    if (up || down) return { hit: up && down ? "both" : up ? "gain" : "loss", date: b.date };
  }
  return { hit: null, date: null };
}
