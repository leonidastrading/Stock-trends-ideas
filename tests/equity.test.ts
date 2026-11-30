import { describe, expect, it } from "vitest";
import { choiceCounts, equityCurve, filterTrades, filtersFromQuery, filtersToQuery, NO_FILTERS, type Marks, type TradeRow } from "../lib/scout/equity";

const row = (o: Partial<TradeRow> & Pick<TradeRow, "cardId" | "symbol" | "entryDate">): TradeRow => ({
  title: "", cardAt: `${o.entryDate}T08:00:00Z`, cardAtEt: "", desk: "Scout", source: "News", direction: "long", entryPrice: 10, entryPriceToday: 10, shares: 100, sharesToday: 100, dollars: 1000,
  exitDate: null, exitPrice: null, exitReason: null, dueDate: null, closed: false, ret: 0, pnl: 0, pnlVsSpy: null, note: null, ...o,
});
const trades = [
  row({ cardId: 1, symbol: "AAA", entryDate: "2026-11-16", exitDate: "2026-11-18", closed: true, pnl: 100, ret: 0.1, desk: "Inbox", source: "Insider buy" }),
  row({ cardId: 2, symbol: "BBB", entryDate: "2026-11-17", direction: "short", pnl: -50 }),
  row({ cardId: 3, symbol: "CCC", entryDate: "2026-11-27", pnl: 20 }),
];
const marks: Marks = { sessions: ["2026-11-16", "2026-11-17", "2026-11-18"], closes: { AAA: [10.5, 11, 11], BBB: [null, 10, 10.5] }, spy: [500, 505, 510] };

describe("paper portfolio", () => {
  it("lists the latest entry first, or the oldest when asked", () => {
    expect(filterTrades(trades, NO_FILTERS, "2026-11-30").map((t) => t.cardId)).toEqual([3, 2, 1]);
    expect(filterTrades(trades, { ...NO_FILTERS, order: "oldest" }, "2026-11-30").map((t) => t.cardId)).toEqual([1, 2, 3]);
  });
  it("filters by period, status, side, desk, channel, result and symbol, with counts per choice", () => {
    const f = (o: Partial<typeof NO_FILTERS>) => filterTrades(trades, { ...NO_FILTERS, ...o }, "2026-11-30").map((t) => t.cardId);
    expect(f({ days: "7" })).toEqual([3]);
    expect(f({ status: ["closed"] })).toEqual([1]);
    expect(f({ side: ["short"] })).toEqual([2]);
    expect(f({ source: ["Insider buy"] })).toEqual([1]);
    expect(f({ result: ["down"] })).toEqual([2]);
    expect(f({ symbol: "cc" })).toEqual([3]);
    expect(choiceCounts(trades, { ...NO_FILTERS, side: ["long"] }, "2026-11-30", "status")).toEqual([{ value: "closed", count: 1 }, { value: "open", count: 1 }]);
  });
  it("draws the curve for the trades kept: closed P&L from the exit, open ones marked at each close", () => {
    const c = equityCurve(trades, marks, 100_000);
    expect(c.map((p) => p.value)).toEqual([100_050, 100_100, 100_050]);
    expect(c.map((p) => p.open)).toEqual([1, 2, 1]);
    expect(c[2].spy).toBe(102_000);
    expect(equityCurve(trades.slice(1), marks, 100_000).map((p) => p.value)).toEqual([100_000, 100_000, 99_950]);
  });
  it("keeps the filters in the page address", () => {
    const f = { ...NO_FILTERS, days: "30", side: ["short"], desk: ["Scout · news"], symbol: "nv", order: "oldest" as const };
    const q = filtersToQuery(f, new URLSearchParams("v=frozen&pf_side=long"));
    expect(q.get("v")).toBe("frozen");
    expect(filtersFromQuery(q)).toEqual(f);
  });
});
