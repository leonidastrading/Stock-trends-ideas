import { describe, expect, it } from "vitest";
import { buildBook, type BookCall } from "../lib/scout/book";

const rules = { startValue: 100_000, positionPct: 0.01, grossCap: null, minPrice: 5 };
const call = (o: Partial<BookCall> & Pick<BookCall, "cardId" | "symbol" | "entryDate">): BookCall => ({ player: "Scout", direction: "long", entryPrice: 50, exitDate: null, closed: false, ret: 0, ...o });

describe("paper book", () => {
  it("buys whole shares near the target and books P&L on the shares held", () => {
    const b = buildBook([
      call({ cardId: 1, symbol: "AAA", entryDate: "2026-11-02", exitDate: "2026-11-05", closed: true, ret: 0.1 }),
      call({ cardId: 2, symbol: "COST", entryDate: "2026-11-06", entryPrice: 1104, ret: -0.0095 }),
    ], rules);
    expect(b.positions[0]).toMatchObject({ shares: 20, dollars: 1000, pnl: 100, accountValueAtEntry: 100_000 });
    // $1,000 target at $1,104: one share (not none), and the P&L is on that share.
    expect(b.positions[1]).toMatchObject({ accountValueAtEntry: 100_100, targetDollars: 1001, shares: 1, dollars: 1104, pnl: -10.49 });
    expect(b.realized).toBe(100);
  });
  it("takes every call when there is no cap, and reports gross exposure past 100%", () => {
    const calls = Array.from({ length: 150 }, (_, i) => call({ cardId: i + 1, symbol: `S${i}`, entryDate: "2026-11-02" }));
    const b = buildBook(calls, rules);
    expect(b.positions).toHaveLength(150);
    expect(b.skips).toHaveLength(0);
    expect(b.maxGrossPct).toBeCloseTo(1.5, 2);
  });
  it("still turns calls away when a cap is set", () => {
    const b = buildBook([call({ cardId: 1, symbol: "A", entryDate: "2026-11-02" }), call({ cardId: 2, symbol: "B", entryDate: "2026-11-02" }), call({ cardId: 3, symbol: "C", entryDate: "2026-11-02" })], { ...rules, grossCap: 0.02 });
    expect(b.skips.map((s) => s.reason)).toEqual(["no room under the gross cap"]);
  });
  it("holds one net position per symbol: the first call holds, a repeat joins, an opposite call is a conflict", () => {
    const b = buildBook([
      call({ cardId: 1, symbol: "MU", entryDate: "2026-11-02" }),
      call({ cardId: 2, symbol: "MU", entryDate: "2026-11-03" }),
      call({ cardId: 3, symbol: "MU", entryDate: "2026-11-04", direction: "short" }),
    ], rules);
    expect(b.positions).toHaveLength(1);
    expect(b.positions[0]).toMatchObject({ cardId: 1, joined: [2], conflicts: [3] });
  });
  it("keeps calls under the minimum price as ideas only", () => {
    expect(buildBook([call({ cardId: 1, symbol: "PENNY", entryDate: "2026-11-02", entryPrice: 3.2 })], rules).skips[0].reason).toBe("under minimum price");
  });
  it("shows the price paid and the shares held after a split (an 8-for-1 split: SNDK)", () => {
    const [p] = buildBook([call({ cardId: 89, symbol: "SNDK", entryDate: "2026-11-17", entryPrice: 826.87, splitFactor: 0.125002, ret: 0.05 })], rules).positions;
    expect(p).toMatchObject({ entryPrice: 826.87, shares: 1, dollars: 826.87, sharesToday: 8, pnl: 41.34 });
    expect(p.entryPriceToday).toBeCloseTo(103.36, 2);
  });
  it("gives the market-adjusted P&L against SPY and the sector fund", () => {
    const b = buildBook([call({ cardId: 1, symbol: "A", entryDate: "2026-11-02", ret: 0.04, excessSpy: 0.01, excessSector: -0.02 })], rules);
    expect(b.positions[0]).toMatchObject({ pnl: 40, pnlVsSpy: 10, pnlVsSector: -20 });
    expect([b.pnlVsSpy, b.pnlVsSector]).toEqual([10, -20]);
  });
  it("values a short's exposure down as the price falls", () => {
    const b = buildBook([call({ cardId: 1, symbol: "S", entryDate: "2026-11-02", direction: "short", ret: 0.2 })], rules);
    expect(b.shortGross).toBe(800);
  });
});
