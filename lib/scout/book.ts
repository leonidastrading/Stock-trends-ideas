/**
 * The paper book: the scout's scored calls offered, in entry order, to one paper account under config/book.ts.
 * Each call either opens a position (sized on the account's value at entry) or is logged with why it did not:
 * under the minimum price, already held the same way, a conflict with an open position the other way, or no room
 * under the gross cap. A position ends when its own call exits (the time limit or an invalidation). Recomputed
 * from the tracks every time, so it is never out of step with them. Pure; nothing here talks to a broker.
 */
import { BOOK } from "@/config/book";

export interface BookCall {
  cardId: number;
  player: string;
  symbol: string;
  direction: "long" | "short";
  entryDate: string;
  entryPrice: number;           // as entered (before any later split), for the minimum-price rule and shares
  exitDate: string | null;      // set when closed
  closed: boolean;
  ret: number;                  // signed return to the exit, or to the latest close when open
}

export type SkipReason = "under minimum price" | "already held the same way" | "conflict: opposite an open position" | "no room under the gross cap";

export interface Position {
  cardId: number; player: string; symbol: string; direction: "long" | "short"; entryDate: string; entryPrice: number;
  accountValueAtEntry: number; dollars: number; shares: number; exitDate: string | null; closed: boolean; ret: number;
  pnl: number; joined: number[]; conflicts: number[];
}

export interface Skip { cardId: number; player: string; symbol: string; direction: "long" | "short"; entryDate: string; reason: SkipReason; heldBy: number | null }

export interface Book {
  start: number; realized: number; unrealized: number; value: number;
  longGross: number; shortGross: number; net: number;   // open positions at market value
  maxGrossPct: number;                                  // the highest gross exposure (at cost) reached, as a share of value
  positions: Position[]; skips: Skip[];
}

export interface BookRules { startValue: number; positionPct: number; grossCap: number; minPrice: number }
type Rules = BookRules;

const pnlOf = (dollars: number, ret: number) => dollars * ret;

export function buildBook(calls: BookCall[], rules: Rules = BOOK): Book {
  const order = calls.slice().sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.cardId - b.cardId);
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
    if (!(c.entryPrice >= rules.minPrice)) { skip("under minimum price"); continue; }
    const held = open.get(c.symbol);
    if (held) {
      if (held.direction === c.direction) { held.joined.push(c.cardId); skip("already held the same way", held.cardId); }
      else { held.conflicts.push(c.cardId); skip("conflict: opposite an open position", held.cardId); }
      continue;
    }
    const dollars = Math.round(value * rules.positionPct * 100) / 100;
    const gross = [...open.values()].reduce((s, p) => s + p.dollars, 0);
    if (gross + dollars > value * rules.grossCap + 1e-6) { skip("no room under the gross cap"); continue; }
    const p: Position = { cardId: c.cardId, player: c.player, symbol: c.symbol, direction: c.direction, entryDate: c.entryDate, entryPrice: c.entryPrice, accountValueAtEntry: Math.round(value * 100) / 100,
      dollars, shares: Math.floor(dollars / c.entryPrice), exitDate: c.exitDate, closed: c.closed, ret: c.ret, pnl: Math.round(pnlOf(dollars, c.ret) * 100) / 100, joined: [], conflicts: [] };
    positions.push(p);
    open.set(c.symbol, p);
    maxGrossPct = Math.max(maxGrossPct, (gross + dollars) / value);
  }
  settle("9999-12-31");
  const live = [...open.values()];
  const unrealized = live.reduce((s, p) => s + p.pnl, 0);
  // At market: a long is worth its cost plus its P&L; a short owes its proceeds less its P&L (ret is signed for the side).
  const longGross = live.filter((p) => p.direction === "long").reduce((s, p) => s + p.dollars + p.pnl, 0);
  const shortGross = live.filter((p) => p.direction === "short").reduce((s, p) => s + p.dollars - p.pnl, 0);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return { start: rules.startValue, realized: r2(realized), unrealized: r2(unrealized), value: r2(rules.startValue + realized + unrealized), longGross: r2(longGross), shortGross: r2(shortGross), net: r2(longGross - shortGross), maxGrossPct: Math.round(maxGrossPct * 10000) / 10000, positions, skips };
}
