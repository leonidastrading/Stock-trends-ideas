/**
 * Real fills (live accounts only) turned into net positions: one per account and symbol, average cost, realized
 * P&L and fees, and for a fill tied to a card, how far it was from the paper entry. Pure; nothing talks to a broker.
 */
import type { Fill } from "./store";

export interface NetPosition { accountId: number; symbol: string; shares: number; avgCost: number; realized: number; fees: number; fills: number; last: number | null; unrealized: number | null }

const signed = (f: Pick<Fill, "side" | "qty">) => (f.side === "buy" || f.side === "cover" ? f.qty : -f.qty);

/** Net position per account and symbol, by average cost; `marks` gives the latest price for unrealized P&L. */
export function netPositions(fills: Fill[], marks: Map<string, number> = new Map()): NetPosition[] {
  const by = new Map<string, NetPosition>();
  for (const f of fills.slice().sort((a, b) => a.filledAt.localeCompare(b.filledAt) || a.id - b.id)) {
    const key = `${f.accountId}|${f.symbol}`;
    const p = by.get(key) ?? { accountId: f.accountId, symbol: f.symbol, shares: 0, avgCost: 0, realized: 0, fees: 0, fills: 0, last: null, unrealized: null };
    const d = signed(f);
    p.fees += f.fees;
    p.fills++;
    if (p.shares === 0 || Math.sign(p.shares) === Math.sign(d)) {
      p.avgCost = (p.avgCost * Math.abs(p.shares) + f.price * Math.abs(d)) / (Math.abs(p.shares) + Math.abs(d));
      p.shares += d;
    } else {
      const closing = Math.min(Math.abs(d), Math.abs(p.shares));
      p.realized += closing * (f.price - p.avgCost) * Math.sign(p.shares);
      const left = Math.abs(d) - closing;
      p.shares += d;
      if (Math.abs(p.shares) < 1e-9) { p.shares = 0; p.avgCost = 0; }
      else if (left > 0) p.avgCost = f.price; // went through zero: the remainder opens at this fill
    }
    by.set(key, p);
  }
  for (const p of by.values()) {
    const m = marks.get(p.symbol);
    p.last = m ?? null;
    p.unrealized = m !== undefined && p.shares !== 0 ? Math.round(p.shares * (m - p.avgCost) * 100) / 100 : p.shares === 0 ? 0 : null;
    p.realized = Math.round(p.realized * 100) / 100;
    p.avgCost = Math.round(p.avgCost * 10000) / 10000;
  }
  return [...by.values()].sort((a, b) => a.accountId - b.accountId || a.symbol.localeCompare(b.symbol));
}

/**
 * How much worse (positive) or better (negative) a fill was than the paper entry it follows, in basis points:
 * paying more to buy or cover, or getting less to sell short, is worse.
 */
export function slippageBps(side: Fill["side"], fillPrice: number, paperPrice: number): number {
  const raw = (fillPrice / paperPrice - 1) * 10000;
  return Math.round(side === "buy" || side === "cover" ? raw : -raw);
}

/** Pure: why a fill as entered cannot be recorded, or null. Mirrors the table's checks so the form says why. */
export function fillProblem(f: { side: string; qty: number; price: number; fees: number; orderAt: string; filledAt: string; borrow: string | null; symbol: string }): string | null {
  if (!["buy", "sell", "short", "cover"].includes(f.side)) return "side must be buy, sell, short or cover";
  if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(f.symbol)) return "symbol looks wrong";
  if (!(f.qty > 0)) return "quantity must be above zero";
  if (!(f.price > 0)) return "price must be above zero";
  if (!(f.fees >= 0)) return "fees cannot be negative";
  if (!Date.parse(f.orderAt) || !Date.parse(f.filledAt)) return "order and fill times are needed";
  if (Date.parse(f.filledAt) < Date.parse(f.orderAt)) return "the fill cannot come before the order";
  if (f.side === "short" && !f.borrow) return "a short needs the borrow status (easy, hard, not shortable)";
  return null;
}
