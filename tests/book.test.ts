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

import { bookDays, callMeasures } from "../lib/scout/book";
import { bookSettings, settingsQuery } from "../lib/scout/book-settings";

describe("shorts that cannot be borrowed", () => {
  it("are not opened from 1 Dec 2026; one opened before stays open, marked", () => {
    const b = buildBook([
      call({ cardId: 486, symbol: "EWQ", entryDate: "2026-11-24", direction: "short", borrow: "not shortable" }),
      call({ cardId: 600, symbol: "XYZ", entryDate: "2026-12-01", direction: "short", borrow: "not shortable" }),
      call({ cardId: 601, symbol: "ABC", entryDate: "2026-12-01", direction: "short", borrow: "hard" }),
    ], { ...rules, notShortableSince: "2026-12-01" });
    expect(b.positions.map((p) => [p.cardId, p.note])).toEqual([[486, "opened before the not-shortable rule"], [601, null]]);
    expect(b.skips).toEqual([expect.objectContaining({ cardId: 600, reason: "not shortable" })]);
  });
});

describe("the book day by day", () => {
  it("counts positions, marks them at each close and gives gross and net as multiples of the account", () => {
    const b = buildBook([
      call({ cardId: 1, symbol: "L", entryDate: "2026-11-02", entryPrice: 100, exitDate: "2026-11-04", closed: true, ret: 0.1 }),
      call({ cardId: 2, symbol: "S", entryDate: "2026-11-03", entryPrice: 50, direction: "short", ret: 0 }),
    ], { ...rules, startValue: 1000, positionPct: 1 });
    const closes = new Map([["L", new Map([["2026-11-02", 105], ["2026-11-03", 108]])], ["S", new Map([["2026-11-03", 45], ["2026-11-04", 40]])]]);
    const days = bookDays(b, ["2026-11-02", "2026-11-03", "2026-11-04"], closes);
    expect(days[0]).toMatchObject({ open: 1, opened: 1, long: 1050, short: 0, value: 1050, grossMultiple: 1, netMultiple: 1 });
    // Day 2: long 10 x 108, short 21 x 45 (opened at 50 on an account of 1,000 + 0 closed P&L).
    expect(days[1]).toMatchObject({ open: 2, opened: 1, long: 1080 });
    expect(days[2]).toMatchObject({ open: 1, closed: 1, long: 0 });
    expect(days[2].value).toBeCloseTo(1000 + 100 + b.positions[1].sharesToday * 10, 2);
  });
});

describe("per-call measures and book settings", () => {
  it("averages gain, share right and the market-adjusted gains", () => {
    expect(callMeasures([{ ret: 0.1, closed: true, excessSpy: 0.05, excessSector: 0.02 }, { ret: -0.04, closed: false, excessSpy: -0.01, excessSector: null }]))
      .toEqual({ calls: 2, closed: 1, right: 1, shareRight: 0.5, avgGain: 0.03, avgVsSpy: 0.02, avgVsSector: 0.02 });
  });
  it("reads re-sizing settings from an address and ignores nonsense", () => {
    const m = new Map([["pct", "0.02"], ["cap", "none"], ["start", "5"]]);
    expect(bookSettings((k) => m.get(k))).toEqual({ positionPct: 0.02, grossCap: null });
    expect(settingsQuery({ positionPct: 0.02, grossCap: 1.5 })).toBe("pct=0.02&cap=1.5");
  });
});
