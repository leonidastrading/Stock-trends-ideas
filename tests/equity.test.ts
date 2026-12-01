import { describe, expect, it } from "vitest";
import { choiceCounts, equityCurve, filterTrades, filtersFromQuery, filtersToQuery, isFiltered, NO_FILTERS, tradeGroups, type Marks, type TradeRow } from "../lib/scout/equity";

const row = (o: Partial<TradeRow> & Pick<TradeRow, "cardId" | "symbol" | "entryDate">): TradeRow => ({
  title: "", cardAt: `${o.entryDate}T08:00:00Z`, cardAtEt: "", desk: "Scout", source: "News", direction: "long", entryPrice: 10, entryPriceToday: 10, shares: 100, sharesToday: 100, dollars: 1000,
  exitDate: null, exitPrice: null, exitReason: null, dueDate: null, closed: false, ret: 0, pnl: 0, pnlVsSpy: null, note: null, ...o,
});
const trades = [
  row({ cardId: 1, symbol: "AAA", entryDate: "2026-11-16", exitDate: "2026-11-18", closed: true, pnl: 100, ret: 0.1, desk: "Inbox", source: "Insider buy" }),
  row({ cardId: 2, symbol: "BBB", entryDate: "2026-11-17", direction: "short", pnl: -50 }),
  row({ cardId: 3, symbol: "CCC", entryDate: "2026-11-27", pnl: 20, keys: { mat: "70", card: "late", conf: "lt50" } }),
];
const marks: Marks = { sessions: ["2026-11-16", "2026-11-17", "2026-11-18"], closes: { AAA: [10.5, 11, 11], BBB: [null, 10, 10.5] }, spy: [500, 505, 510] };

const bands = { conf: [{ key: "lt50", label: "Confidence under 50" }], cap: [], short: [], scores: [{ param: "mat", label: "materiality", bands: [{ key: "lt50", label: "under 50%" }, { key: "70", label: "70%+" }] }], kind: { consumer: "consumer" } };
const T = "2026-11-30";

describe("paper portfolio", () => {
  const groups = tradeGroups(trades, bands, T);
  const f = (sel: Record<string, string[]>, o: Partial<typeof NO_FILTERS> = {}) => filterTrades(trades, { ...NO_FILTERS, sel, ...o }, groups, T).map((t) => t.cardId);

  it("offers only the choices that occur, with hide groups for desk and channel", () => {
    expect(groups.find((g) => g.param === "status")!.options.map((o) => o.value)).toEqual(["open", "closed"]);
    // Card status and confidence come first, in the Ideas filters' order.
    expect(groups.slice(0, 3).map((g) => g.param)).toEqual(["side", "card", "conf"]);
    expect(groups.find((g) => g.param === "card")!.options).toContainEqual({ value: "late", label: "Late" });
    expect(f({ card: ["late"] })).toEqual([3]);
    expect(f({ conf: ["lt50"] })).toEqual([3]);
    expect(groups.find((g) => g.param === "hchannel")).toMatchObject({ of: "channel", exclude: true });
    expect(groups.find((g) => g.param === "mat")).toMatchObject({ scores: true, options: [{ value: "70", label: "70%+" }] });
  });
  it("sorts by entry (latest first by default), return or P&L, either way", () => {
    expect(f({})).toEqual([3, 2, 1]);
    expect(f({}, { rev: true })).toEqual([1, 2, 3]);
    expect(f({}, { sort: "pnl" })).toEqual([1, 3, 2]);
  });
  it("filters by period, the trade's own groups, the card's bands, hidden channels and symbol, with counts per choice", () => {
    expect(f({}, { days: "7" })).toEqual([3]);
    expect(f({ status: ["closed"] })).toEqual([1]);
    expect(f({ side: ["short"] })).toEqual([2]);
    expect(f({ result: ["down"] })).toEqual([2]);
    expect(f({ ret: ["up10"] })).toEqual([1]);
    expect(f({ held: ["lt7"] })).toEqual([1, 3].reverse());
    expect(f({ mat: ["70"] })).toEqual([3]);
    expect(f({ hchannel: ["Insider buy"] })).toEqual([3, 2]);
    expect(f({}, { symbol: "cc" })).toEqual([3]);
    const status = groups.find((g) => g.param === "status")!;
    expect(choiceCounts(trades, { ...NO_FILTERS, sel: { side: ["long"] } }, groups, status, T)).toEqual(new Map([["closed", 1], ["open", 1]]));
  });
  it("draws the curve for the trades kept: closed P&L from the exit, open ones marked at each close", () => {
    const c = equityCurve(trades, marks, 100_000);
    expect(c.map((p) => p.value)).toEqual([100_050, 100_100, 100_050]);
    expect(c.map((p) => p.open)).toEqual([1, 2, 1]);
    expect(c[2].spy).toBe(102_000);
    expect(equityCurve(trades.slice(1), marks, 100_000).map((p) => p.value)).toEqual([100_000, 100_000, 99_950]);
  });
  it("keeps the filters in the page address", () => {
    const want = { days: "30", sel: { side: ["short"], hchannel: ["Insider buy"] }, symbol: "nv", sort: "ret" as const, rev: true };
    const q = filtersToQuery(want, new URLSearchParams("v=frozen&pf_side=long"));
    expect(q.get("v")).toBe("frozen");
    expect(filtersFromQuery(q, groups)).toEqual(want);
    expect(isFiltered(NO_FILTERS)).toBe(false);
  });
});

import { optimize } from "../lib/scout/equity";
describe("filter optimizer", () => {
  const T2 = "2026-11-30";
  const mk = (i: number, desk: string, ret: number) => ({ cardId: i, title: "", cardAt: `2026-11-${String(10 + (i % 15)).padStart(2, "0")}T08:00:00Z`, cardAtEt: "", desk, source: "News", symbol: `S${i}`, direction: "long" as const,
    entryDate: `2026-11-${String(10 + (i % 15)).padStart(2, "0")}`, entryPrice: 10, entryPriceToday: 10, shares: 100, sharesToday: 100, dollars: 1000, exitDate: null, exitPrice: null, exitReason: null, dueDate: null, closed: false, ret, pnl: ret * 1000, pnlVsSpy: null, note: null });
  const rows = [...Array.from({ length: 30 }, (_, i) => mk(i, "Good desk", 0.03)), ...Array.from({ length: 30 }, (_, i) => mk(100 + i, "Bad desk", -0.02)), ...Array.from({ length: 5 }, (_, i) => mk(200 + i, "Tiny desk", 0.5))];
  const groups = tradeGroups(rows, { conf: [], cap: [], short: [], scores: [], kind: {} }, T2);

  it("finds the setting with the highest average return, above the trade floor", () => {
    const { base, found } = optimize(rows, groups, T2, 100_000, { objective: "avg", minTrades: 20, maxFilters: 1 });
    expect(base.trades).toBe(65);
    // The tiny desk alone does best but keeps only 5 trades, under the floor; hiding the bad desk keeps 35.
    expect(found[0]).toMatchObject({ label: "Hide desk: Bad desk", trades: 35, sel: { hdesk: ["Bad desk"] } });
    expect(found.some((f) => f.label === "Desk: Tiny desk")).toBe(false);
    expect(found.some((f) => f.label === "Desk: Good desk")).toBe(true);
    expect(found.every((f) => f.trades >= 20)).toBe(true);
    // Never the trade's own outcome (hindsight).
    expect(found.some((f) => /Result|Return|Days held|Exit|Trade:/.test(f.label))).toBe(false);
    // More filters can only match or beat one, still above the floor.
    const two = optimize(rows, groups, T2, 100_000, { objective: "avg", minTrades: 20, maxFilters: 2 }).found[0];
    expect(two.avgRet).toBeGreaterThanOrEqual(found[0].avgRet);
    expect(two.trades).toBeGreaterThanOrEqual(20);
  });
  it("ranks by account return when asked, and lets a hide count as a filter", () => {
    const { found } = optimize(rows, groups, T2, 100_000, { objective: "account", minTrades: 20, maxFilters: 1 });
    expect(found[0].label).toBe("Hide desk: Bad desk");
    expect(found[0].accountRet).toBeCloseTo((30 * 30 + 5 * 500) / 100_000, 6);
  });
});

describe("optimizer depth", () => {
  const T3 = "2026-11-30";
  const r = (i: number, ret: number, keys: Record<string, string>) => ({ cardId: i, title: "", cardAt: "2026-11-20T13:00:00Z", cardAtEt: "", desk: "D", source: "S", symbol: `S${i}`, direction: "long" as const,
    entryDate: `2026-11-${String(10 + (i % 15)).padStart(2, "0")}`, entryPrice: 10, entryPriceToday: 10, shares: 1, sharesToday: 1, dollars: 10, exitDate: null, exitPrice: null, exitReason: null, dueDate: null, closed: false, ret, pnl: ret * 10, pnlVsSpy: null, note: null, keys });
  // Only trades matching four card traits at once win.
  const rows = Array.from({ length: 160 }, (_, i) => { const k = { pub: i % 2 ? "pre" : "after", limit: i % 4 < 2 ? "lt15" : "61", cat: i % 8 < 4 ? "none" : "7", card: i % 16 < 8 ? "promoted" : "late" };
    return r(i, k.pub === "pre" && k.limit === "lt15" && k.cat === "none" && k.card === "promoted" ? 0.05 : -0.01, k); });
  const groups = tradeGroups(rows, { conf: [], cap: [], short: [], scores: [], kind: {} }, T3);
  it("offers the publish-time groups and goes past three filters when asked (0 = no limit)", () => {
    expect(groups.map((g) => g.param)).toEqual(expect.arrayContaining(["pub", "limit", "cat", "card"]));
    const three = optimize(rows, groups, T3, 100_000, { objective: "avg", minTrades: 5, maxFilters: 3 }).found[0];
    const any = optimize(rows, groups, T3, 100_000, { objective: "avg", minTrades: 5, maxFilters: 0 }).found[0];
    expect(three.avgRet).toBeLessThan(0.05);
    expect(any.avgRet).toBeCloseTo(0.05, 6);
    expect(Object.keys(any.sel).length).toBeGreaterThanOrEqual(4);
  });
});
