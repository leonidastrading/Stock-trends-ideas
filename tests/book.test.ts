import { describe, expect, it } from "vitest";
import { buildBook, type BookCall } from "../lib/scout/book";

const rules = { startValue: 100_000, positionPct: 0.01, grossCap: 1.0, minPrice: 5 };
const call = (o: Partial<BookCall> & Pick<BookCall, "cardId" | "symbol" | "entryDate">): BookCall => ({ player: "Scout", direction: "long", entryPrice: 50, exitDate: null, closed: false, ret: 0, ...o });

describe("paper book", () => {
  it("sizes each position on the account's value at entry, after closed P&L", () => {
    const b = buildBook([
      call({ cardId: 1, symbol: "AAA", entryDate: "2026-11-02", exitDate: "2026-11-05", closed: true, ret: 0.1 }),
      call({ cardId: 2, symbol: "BBB", entryDate: "2026-11-06", ret: -0.05 }),
    ], rules);
    expect(b.positions[0]).toMatchObject({ dollars: 1000, shares: 20, pnl: 100, accountValueAtEntry: 100_000 });
    expect(b.positions[1]).toMatchObject({ accountValueAtEntry: 100_100, dollars: 1001, pnl: -50.05 });
    expect(b.realized).toBe(100);
    expect(b.unrealized).toBe(-50.05);
    expect(b.value).toBeCloseTo(100_049.95, 2);
  });
  it("holds one net position per symbol: the first call holds, a repeat joins, an opposite call is a conflict", () => {
    const b = buildBook([
      call({ cardId: 1, symbol: "MU", entryDate: "2026-11-02" }),
      call({ cardId: 2, symbol: "MU", entryDate: "2026-11-03" }),
      call({ cardId: 3, symbol: "MU", entryDate: "2026-11-04", direction: "short" }),
    ], rules);
    expect(b.positions).toHaveLength(1);
    expect(b.positions[0]).toMatchObject({ cardId: 1, joined: [2], conflicts: [3] });
    expect(b.skips.map((s) => [s.cardId, s.reason, s.heldBy])).toEqual([[2, "already held the same way", 1], [3, "conflict: opposite an open position", 1]]);
  });
  it("opens again once the first position has closed", () => {
    const b = buildBook([
      call({ cardId: 1, symbol: "MU", entryDate: "2026-11-02", exitDate: "2026-11-04", closed: true }),
      call({ cardId: 2, symbol: "MU", entryDate: "2026-11-04", direction: "short" }),
    ], rules);
    expect(b.positions.map((p) => p.cardId)).toEqual([1, 2]);
  });
  it("keeps calls under the minimum price as ideas only, and stops at the gross cap", () => {
    const b = buildBook([
      call({ cardId: 1, symbol: "PENNY", entryDate: "2026-11-02", entryPrice: 3.2 }),
      call({ cardId: 2, symbol: "A", entryDate: "2026-11-02" }),
      call({ cardId: 3, symbol: "B", entryDate: "2026-11-02" }),
      call({ cardId: 4, symbol: "C", entryDate: "2026-11-02" }),
    ], { ...rules, grossCap: 0.02 });
    expect(b.skips.map((s) => s.reason)).toEqual(["under minimum price", "no room under the gross cap"]);
    expect(b.positions.map((p) => p.symbol)).toEqual(["A", "B"]);
    expect(b.maxGrossPct).toBeCloseTo(0.02, 4);
  });
  it("values a short's exposure down as the price falls", () => {
    const b = buildBook([call({ cardId: 1, symbol: "S", entryDate: "2026-11-02", direction: "short", ret: 0.2 })], rules);
    expect(b.shortGross).toBe(800);
    expect(b.net).toBe(-800);
  });
});
