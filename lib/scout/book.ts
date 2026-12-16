/**
 * The paper book: the scout's scored calls offered, in entry order, to one paper account under config/book.ts.
 * Each call either opens a position (whole shares, sized on the account's value at entry) or is logged with why it did
 * not: under the minimum price, already held the same way, a conflict with an open position the other way, or (only
 * if a cap is set) no room. A position ends when its own call exits (the time limit or an invalidation). P&L is on the
 * shares actually held, and also against SPY and against the sector fund (the market-adjusted result). Recomputed
 * from the tracks every time, so it is never out of step with them. Pure; nothing here talks to a broker.
 */
import { BOOK } from "@/config/book";
import { NOT_SHORTABLE_SINCE } from "./version";
import { companyKey } from "./tickers";

export interface BookCall {
  cardId: number;
  player: string;
  symbol: string;
  direction: "long" | "short";
  entryDate: string;
  entryPrice: number;           // as traded on the entry day (before any later split): shares are bought at this price
  splitFactor?: number;         // today's prices are the entry-day prices times this (an 8-for-1 split: 0.125)
  exitDate: string | null;      // set when closed
  closed: boolean;
  ret: number;                  // signed return to the exit, or to the latest close when open (splits do not change it)
  excessSpy?: number | null;    // signed return less SPY's over the same days
  excessSector?: number | null; // signed return less the sector fund's
  borrow?: string | null;       // a short's borrow reading at entry: easy | hard | not shortable (null: not read)
  /** The card's scores, for ranking under a daily cut. */
  scores?: Partial<Record<RankBy, number | null>>;
  /** Every name the call's source goes by (desk, origin tag, source label, inbox bot), for the source filter. */
  sources?: string[];
}

/** Card scores the book can rank by when it chooses the day's new positions. Lateness ranks the least late first; the others the highest first. */
export type RankBy = "rank" | "materiality" | "confidence" | "novelty" | "breadth" | "lateness";
export const RANK_BY: RankBy[] = ["rank", "materiality", "confidence", "novelty", "breadth", "lateness"];

export type SkipReason = "source not in the book" | "below the daily cut" | "under minimum price" | "not shortable" | "already held the same way" | "conflict: opposite an open position" | "no room under the gross cap";

export interface Position {
  cardId: number; player: string; symbol: string; direction: "long" | "short"; entryDate: string;
  entryPrice: number; entryPriceToday: number; splitFactor: number;
  accountValueAtEntry: number; targetDollars: number; shares: number; sharesToday: number; dollars: number;
  exitDate: string | null; closed: boolean; ret: number;
  pnl: number; pnlVsSpy: number | null; pnlVsSector: number | null;
  joined: number[]; conflicts: number[];
  /** Set when the position stands outside a later rule (a not-shortable short opened before NOT_SHORTABLE_SINCE). */
  note: string | null;
}

export interface Skip { cardId: number; player: string; symbol: string; direction: "long" | "short"; entryDate: string; reason: SkipReason; heldBy: number | null }

export interface Book {
  start: number; realized: number; unrealized: number; value: number;
  pnlVsSpy: number; pnlVsSector: number;                // the market-adjusted result, closed and open together
  longGross: number; shortGross: number; net: number;   // open positions at market value
  maxGrossPct: number;                                  // the highest gross exposure (at cost) reached, as a share of value
  positions: Position[]; skips: Skip[];
}

export interface BookRules {
  startValue: number; positionPct: number; grossCap: number | null; minPrice: number; notShortableSince?: string | null;
  /** Book filters (settings, all off by default): the most new positions opened per entry day, the score that ranks them, and the sources taken. */
  maxNewPerDay?: number | null; rankBy?: RankBy | null; include?: string[] | null; exclude?: string[] | null;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

export function buildBook(calls: BookCall[], rules: BookRules = BOOK): Book {
  // Within a day, the ranking score first when one is set (so a daily cut keeps the best), else the card order.
  const rankOf = (c: BookCall) => { const v = rules.rankBy ? c.scores?.[rules.rankBy] : null; return v === null || v === undefined ? -Infinity : rules.rankBy === "lateness" ? -v : v; };
  const order = calls.slice().sort((a, b) => a.entryDate.localeCompare(b.entryDate) || (rules.rankBy ? rankOf(b) - rankOf(a) : 0) || a.cardId - b.cardId);
  const has = (c: BookCall, list: string[]) => (c.sources ?? []).some((s) => list.some((x) => x.trim() && s.toLowerCase().includes(x.trim().toLowerCase())));
  const openedOn = new Map<string, number>();
  const positions: Position[] = [];
  const skips: Skip[] = [];
  const open = new Map<string, Position>();
  let realized = 0, maxGrossPct = 0;
  const settle = (upTo: string) => {
    for (const [sym, p] of open) if (p.closed && p.exitDate !== null && p.exitDate <= upTo) { realized += p.pnl; open.delete(sym); }
  };
  for (const c of order) {
    settle(c.entryDate);
    const value = rules.startValue + realized;
    const skip = (reason: SkipReason, heldBy: number | null = null) => skips.push({ cardId: c.cardId, player: c.player, symbol: c.symbol, direction: c.direction, entryDate: c.entryDate, reason, heldBy });
    if ((rules.include?.length && !has(c, rules.include)) || (rules.exclude?.length && has(c, rules.exclude))) { skip("source not in the book"); continue; }
    if (!(c.entryPrice >= rules.minPrice)) { skip("under minimum price"); continue; }
    // A short the broker would not lend: not opened from the rule's date (still scored on the Scoreboard as an idea).
    const since = rules.notShortableSince === undefined ? NOT_SHORTABLE_SINCE : rules.notShortableSince;
    const unborrowable = c.direction === "short" && c.borrow === "not shortable";
    if (unborrowable && since && c.entryDate >= since) { skip("not shortable"); continue; }
    const held = open.get(companyKey(c.symbol)); // one company whatever the share class
    if (held) {
      if (held.direction === c.direction) { held.joined.push(c.cardId); skip("already held the same way", held.cardId); }
      else { held.conflicts.push(c.cardId); skip("conflict: opposite an open position", held.cardId); }
      continue;
    }
    if (rules.maxNewPerDay !== null && rules.maxNewPerDay !== undefined && (openedOn.get(c.entryDate) ?? 0) >= rules.maxNewPerDay) { skip("below the daily cut"); continue; }
    const target = r2(value * rules.positionPct);
    // Whole shares, the nearest to the target, at least one (a $1,104 stock is one share, not none).
    const shares = Math.max(1, Math.round(target / c.entryPrice));
    const dollars = r2(shares * c.entryPrice);
    const gross = [...open.values()].reduce((s, p) => s + p.dollars, 0);
    if (rules.grossCap !== null && gross + dollars > value * rules.grossCap + 1e-6) { skip("no room under the gross cap"); continue; }
    const f = c.splitFactor && c.splitFactor > 0 ? c.splitFactor : 1;
    const p: Position = {
      cardId: c.cardId, player: c.player, symbol: c.symbol, direction: c.direction, entryDate: c.entryDate,
      entryPrice: c.entryPrice, entryPriceToday: Math.round(c.entryPrice * f * 10000) / 10000, splitFactor: f,
      accountValueAtEntry: r2(value), targetDollars: target, shares, sharesToday: Math.round((shares / f) * 1000) / 1000, dollars,
      exitDate: c.exitDate, closed: c.closed, ret: c.ret,
      pnl: r2(dollars * c.ret), pnlVsSpy: c.excessSpy === null || c.excessSpy === undefined ? null : r2(dollars * c.excessSpy), pnlVsSector: c.excessSector === null || c.excessSector === undefined ? null : r2(dollars * c.excessSector),
      joined: [], conflicts: [], note: unborrowable ? "opened before the not-shortable rule" : null,
    };
    positions.push(p);
    open.set(companyKey(c.symbol), p);
    openedOn.set(c.entryDate, (openedOn.get(c.entryDate) ?? 0) + 1);
    maxGrossPct = Math.max(maxGrossPct, (gross + dollars) / value);
  }
  settle("9999-12-31");
  const live = [...open.values()];
  const unrealized = live.reduce((s, p) => s + p.pnl, 0);
  // At market: a long is worth its cost plus its P&L; a short owes its proceeds less its P&L (ret is signed for the side).
  const longGross = live.filter((p) => p.direction === "long").reduce((s, p) => s + p.dollars + p.pnl, 0);
  const shortGross = live.filter((p) => p.direction === "short").reduce((s, p) => s + p.dollars - p.pnl, 0);
  const sum = (k: "pnlVsSpy" | "pnlVsSector") => r2(positions.reduce((s, p) => s + (p[k] ?? 0), 0));
  return {
    start: rules.startValue, realized: r2(realized), unrealized: r2(unrealized), value: r2(rules.startValue + realized + unrealized),
    pnlVsSpy: sum("pnlVsSpy"), pnlVsSector: sum("pnlVsSector"),
    longGross: r2(longGross), shortGross: r2(shortGross), net: r2(longGross - shortGross), maxGrossPct: Math.round(maxGrossPct * 10000) / 10000, positions, skips,
  };
}

export interface BookDay {
  date: string; open: number; opened: number; closed: number;
  long: number; short: number; value: number; grossMultiple: number; netMultiple: number;
}

/**
 * Pure: the book day by day, at each trading day's close: positions open, positions opened and closed that day,
 * long and short dollars at market, the account's value (start plus closed P&L plus open P&L at that close), and
 * gross and net exposure as multiples of it. `closes` holds split-adjusted closes (symbol -> date -> close); a day a
 * stock did not trade carries its last close. A position is open from its entry day through the day before its exit
 * (it is sold at that open).
 */
export function bookDays(book: Pick<Book, "start" | "positions">, days: string[], closes: Map<string, Map<string, number>>): BookDay[] {
  const out: BookDay[] = [];
  const last = new Map<string, number>();
  for (const d of days) {
    for (const p of book.positions) { const c = closes.get(p.symbol)?.get(d); if (c !== undefined) last.set(p.symbol, c); }
    let long = 0, short = 0, unrealized = 0, open = 0, realized = 0;
    for (const p of book.positions) {
      if (p.closed && p.exitDate !== null && p.exitDate <= d) { realized += p.pnl; continue; }
      if (p.entryDate > d) continue;
      open++;
      const px = last.get(p.symbol) ?? p.entryPriceToday;
      const mv = p.sharesToday * px;
      if (p.direction === "long") { long += mv; unrealized += p.sharesToday * (px - p.entryPriceToday); }
      else { short += mv; unrealized += p.sharesToday * (p.entryPriceToday - px); }
    }
    const value = book.start + realized + unrealized;
    out.push({
      date: d, open, opened: book.positions.filter((p) => p.entryDate === d).length, closed: book.positions.filter((p) => p.closed && p.exitDate === d).length,
      long: r2(long), short: r2(short), value: r2(value), grossMultiple: Math.round(((long + short) / value) * 1000) / 1000, netMultiple: Math.round(((long - short) / value) * 1000) / 1000,
    });
  }
  return out;
}

export interface CallMeasures { calls: number; closed: number; right: number; shareRight: number | null; avgGain: number | null; avgVsSpy: number | null; avgVsSector: number | null }

/** Pure: the per-call measures, which lead the results (the account's return depends on size and leverage; these do not). */
export function callMeasures(calls: Array<Pick<BookCall, "ret" | "closed" | "excessSpy" | "excessSector">>): CallMeasures {
  const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10000) / 10000 : null);
  const right = calls.filter((c) => c.ret > 0).length;
  return {
    calls: calls.length, closed: calls.filter((c) => c.closed).length, right, shareRight: calls.length ? Math.round((right / calls.length) * 1000) / 1000 : null,
    avgGain: avg(calls.map((c) => c.ret)), avgVsSpy: avg(calls.flatMap((c) => (c.excessSpy === null || c.excessSpy === undefined ? [] : [c.excessSpy]))), avgVsSector: avg(calls.flatMap((c) => (c.excessSector === null || c.excessSector === undefined ? [] : [c.excessSector]))),
  };
}
