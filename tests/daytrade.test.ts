import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DailyBar, MarketData } from "@/lib/alpaca";
import { setQuerierForTests } from "@/lib/db";
import { SCHEMA_SQL } from "@/lib/schema";
import { daytradeBoard, fadePicks, fadeReturn, fadeRows, fadeStats, rankMove, runFade, type DtItem, type DtSnap } from "@/lib/scout/daytrade";

const item = (rank: number, symbol: string, price: number | null = 10): DtItem => ({ rank, symbol, name: symbol, exchange: "NASDAQ", watchers: 1000, score: 1, summary: null, price, prevClose: 9 });
const snap = (id: number, takenAt: string, items: DtItem[]): DtSnap => ({ id, takenAt, items });

describe("daytrade board", () => {
  it("is empty without readings", () => {
    expect(daytradeBoard([])).toEqual({ latest: null, readsToday: 0, rows: [], gone: [] });
  });

  it("tracks each name's history on the latest reading's New York day", () => {
    const b = daytradeBoard([
      // The evening before (New York): not part of today.
      snap(1, "2026-11-26T23:00:00Z", [item(1, "OLD"), item(2, "TSLA", 380)]),
      snap(2, "2026-11-27T14:30:00Z", [item(1, "TSLA", 390), item(2, "MO", 76), item(3, "COST", null)]),
      snap(3, "2026-11-27T14:35:00Z", [item(1, "TSLA", 392), item(2, "COST", 1090), item(3, "VRTX", 530)]),
      snap(4, "2026-11-27T14:40:00Z", [item(1, "COST", 1094), item(2, "TSLA", 399), item(3, "PATH", 12.7)]),
    ]);
    expect(b.readsToday).toBe(3);
    expect(b.rows.map((r) => r.symbol)).toEqual(["COST", "TSLA", "PATH"]);
    const [cost, tsla, path] = b.rows;
    // No price at the first reading: the first reading with one stands in.
    expect(cost).toMatchObject({ rankBefore: 2, firstSeen: "2026-11-27T14:30:00Z", firstPrice: 1090, bestRank: 1, reads: 3 });
    expect(tsla).toMatchObject({ rankBefore: 1, firstPrice: 390, bestRank: 1, reads: 3 });
    expect(path).toMatchObject({ rankBefore: null, firstSeen: "2026-11-27T14:40:00Z", reads: 1 });
    // Dropped off today, latest first; yesterday's names are not listed.
    expect(b.gone.map((g) => g.symbol)).toEqual(["VRTX", "MO"]);
    expect(b.gone[1]).toMatchObject({ firstPrice: 76, bestRank: 2, reads: 1, lastSeen: "2026-11-27T14:30:00Z" });
  });

  it("takes readings in any order", () => {
    const b = daytradeBoard([snap(2, "2026-11-27T14:35:00Z", [item(1, "B")]), snap(1, "2026-11-27T14:30:00Z", [item(1, "A")])]);
    expect(b.latest?.id).toBe(2);
    expect(b.gone.map((g) => g.symbol)).toEqual(["A"]);
  });
});

describe("rank move", () => {
  it("says new, up, down or nothing", () => {
    expect(rankMove(1, null, true)).toEqual({ text: "new", dir: "new" });
    expect(rankMove(1, 3, true)).toEqual({ text: "▲2", dir: "up" });
    expect(rankMove(4, 3, true)).toEqual({ text: "▼1", dir: "down" });
    expect(rankMove(2, 2, true)).toEqual({ text: "", dir: "same" });
    // The very first reading has nothing to compare with.
    expect(rankMove(1, null, false)).toEqual({ text: "", dir: "same" });
  });
});

describe("the 9:29 fade", () => {
  const item = (rank: number, symbol: string, exchange = "NASDAQ") => ({ rank, symbol, name: null, exchange, watchers: 10, score: null, summary: null, price: null, prevClose: null });
  it("fades the first five stocks against their pre-market move; no trade without one", () => {
    const items = [item(1, "AAA"), item(2, "FOO.X", "OTC"), item(3, "BBB"), item(4, "CCC"), item(5, "DDD"), item(6, "EEE"), item(7, "FFF")];
    const picks = fadePicks(items, { AAA: 11, BBB: 9, CCC: null, DDD: 20, EEE: 5, FFF: 7 }, { AAA: 10, BBB: 10, CCC: 4, DDD: 20, EEE: 4, FFF: 6 }, (i) => i.exchange !== "OTC");
    expect(picks.map((p) => [p.symbol, p.side])).toEqual([["AAA", "short"], ["BBB", "long"], ["EEE", "short"]]);
    expect(picks[0].gapPct).toBeCloseTo(10);
  });
  it("scores a short as gaining when the stock falls, and totals the settled rows", () => {
    expect(fadeReturn("short", 10, 9)).toBeCloseTo(10);
    expect(fadeReturn("long", 10, 9)).toBeCloseTo(-10);
    const row = (retPct: number | null) => ({ tradeDate: "2026-12-15", symbol: "A", rank: 1, side: "short" as const, premarket: 1, prevClose: 1, gapPct: 1, watchers: null, summary: null, pickedAt: "", entry: 1, exit: 1, retPct, note: null, last: null, lastAt: null, best: null, worst: null });
    expect(fadeStats([row(2), row(-1), row(null)])).toEqual({ n: 2, mean: 0.5, right: 0.5, sum: 1 });
  });
  it("measures the best and worst a fade has been from minute highs and lows", async () => {
    const { fadeRange } = await import("@/lib/scout/daytrade");
    expect(fadeRange("short", 100, [{ h: 105, l: 98 }, { h: 101, l: 90 }])).toEqual({ best: 10, worst: -5 });
    expect(fadeRange("long", 100, [{ h: 105, l: 98 }])).toEqual({ best: 5, worst: -2 });
    expect(fadeRange("long", 100, [])).toBeNull();
  });
});

describe("the 9:29 fade, picked and settled", () => {
  let pg: PGlite;
  beforeAll(async () => {
    pg = new PGlite();
    setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
    await pg.exec(SCHEMA_SQL.match(/CREATE TABLE IF NOT EXISTS daytrade_fades \([\s\S]*?\n\);/)![0]);
    for (const alter of SCHEMA_SQL.match(/ALTER TABLE daytrade_fades [^;]*;/g) ?? []) await pg.exec(alter);
  });
  afterAll(() => setQuerierForTests(null));
  const dbar = (symbol: string, date: string, o: number, c: number): DailyBar => ({ symbol, date, o, h: o, l: c, c, v: 1 });
  const data = {
    getSnapshots: async () => ({ UP: { price: 12, at: "2026-12-15T14:20:00Z" }, DOWN: { price: 8, at: "2026-12-15T14:10:00Z" }, OLD: { price: 5, at: "2026-12-14T20:59:00Z" } }),
    // OLD has no IEX trade today and no pre-market minute bar either; SIP has one for THIN.
    // UP trades from 9:30 (12.5 high, 11 low): its entry is stored at 9:30 and tracked through the day.
    getMinuteBars: async (symbol: string) => (symbol === "THIN" ? [{ t: "2026-12-15T13:05:00Z", o: 3, h: 3, l: 3, c: 3.3, v: 100 }] : symbol === "UP" ? [{ t: "2026-12-15T14:30:00Z", o: 12, h: 12.5, l: 11, c: 11.5, v: 100 }] : []),
    // Today's bars only from the whole market (SIP), whose open is the official 9:30 print.
    getDailyBars: async (symbols: readonly string[], start: string, _end: string, opts?: { feed?: string }) => [
      dbar("UP", "2026-12-14", 10, 10), dbar("DOWN", "2026-12-14", 10, 10), dbar("OLD", "2026-12-14", 5, 5), dbar("THIN", "2026-12-14", 3, 3),
      ...(opts?.feed === "sip" ? [dbar("THIN", "2026-12-15", 3.3, 3), dbar("UP", "2026-12-15", 12, 11), dbar("DOWN", "2026-12-15", 8, 8.8)] : []),
    ].filter((b) => symbols.includes(b.symbol) && b.date >= start),
  } as unknown as MarketData;
  const it3 = (rank: number, symbol: string) => ({ rank, symbol, name: null, exchange: "NASDAQ", watchers: 5, score: null, summary: null, price: null, prevClose: null });

  it("picks at 9:29, skips a stock with no trade today, and settles at the open and close after 4:20 PM", async () => {
    expect(await runFade(data, [it3(1, "UP"), it3(2, "DOWN"), it3(3, "OLD"), it3(4, "THIN")], new Date("2026-12-15T14:29:00Z"))).toMatch(/short UP \(\+20\.0% pre-market\), long DOWN \(-20\.0% pre-market\), short THIN \(\+10\.0% pre-market\); no pre-market trade: OLD/);
    expect(await runFade(data, [], new Date("2026-12-15T18:00:00Z"))).toBe("");
    const up = (await fadeRows(3650)).find((r) => r.symbol === "UP")!;
    expect([up.entry, up.last, up.best, up.worst, up.exit]).toEqual([12, 11.5, 8.33, -4.17, null]);
    expect(await runFade(data, [], new Date("2026-12-15T21:25:00Z"))).toBe(" · fade: 3 settled");
    const rows = await fadeRows(3650);
    expect(rows.map((r) => [r.symbol, r.side, r.entry, r.exit, r.retPct])).toEqual([["UP", "short", 12, 11, 8.33], ["DOWN", "long", 8, 8.8, 10], ["THIN", "short", 3.3, 3, 9.09]]);
  });
});

describe("crypto on the trending list", () => {
  it("is left off the board without breaking it", async () => {
    const { daytradeBoard } = await import("@/lib/scout/daytrade");
    const it = (rank: number, symbol: string, exchange: string, name = symbol) => ({ rank, symbol, name, exchange, watchers: 1, score: null, summary: null, price: 1, prevClose: 1 });
    const b = daytradeBoard([{ id: 1, takenAt: "2026-12-15T15:00:00Z", items: [it(1, "AAPL", "NASDAQ"), it(2, "ZBCN.X", "CRYPTO", "Zebec Network"), it(3, "NVDA.X", "CRYPTO", "NVIDIA Tokenized Stock (Robinhood)")] }]);
    expect(b.rows.map((r) => r.symbol)).toEqual(["AAPL", "NVDA.X"]);
  });
});

describe("the join study: held to the close, and whether the move carried on", () => {
  let pg: PGlite;
  beforeAll(async () => {
    pg = new PGlite();
    setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
    for (const name of ["daytrade_snaps", "daytrade_joins"]) await pg.exec(SCHEMA_SQL.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\([\\s\\S]*?\\n\\);`))![0]);
  });
  afterAll(() => setQuerierForTests(null));

  it("signs the result by the move at join, and totals it", async () => {
    const { withMove, joinStats } = await import("@/lib/scout/daytrade");
    expect([withMove({ moveAtJoin: 5, retClose: 2 }), withMove({ moveAtJoin: -5, retClose: 2 }), withMove({ moveAtJoin: 0, retClose: 2 })]).toEqual([2, -2, null]);
    const r = (moveAtJoin: number, retClose: number | null) => ({ moveAtJoin, retClose }) as never;
    expect(joinStats([r(5, 2), r(-4, 3), r(3, null)])).toEqual({ n: 2, meanLong: 2.5, meanWith: -0.5, carried: 0.5 });
  });

  it("settles each stock that joined, from the whole market's minute at the reading to the close", async () => {
    const { settleJoins, joinRows } = await import("@/lib/scout/daytrade");
    const read = (at: string, items: DtItem[]) => pg.query(`INSERT INTO daytrade_snaps (taken_at, items) VALUES ($1, $2)`, [at, JSON.stringify(items)]);
    await read("2026-12-18T14:00:00Z", [item(1, "UP")]); // 9:00 AM ET, pre-market
    await read("2026-12-18T16:00:00Z", [item(1, "UP"), item(2, "DN")]); // 11:00 AM ET
    await read("2026-12-18T22:00:00Z", [item(1, "LATE")]); // 5:00 PM ET, after the close
    const day = (symbol: string, date: string, c: number): DailyBar => ({ symbol, date, o: c, h: c, l: c, c, v: 1 });
    const data = {
      getDailyBars: async () => [day("UP", "2026-12-17", 10), day("UP", "2026-12-18", 12.1), day("DN", "2026-12-17", 20), day("DN", "2026-12-18", 19), day("LATE", "2026-12-17", 5), day("LATE", "2026-12-18", 5)],
      getMinuteBars: async (symbol: string) => symbol === "UP" ? [{ t: "2026-12-18T13:58:00Z", o: 11, h: 11, l: 11, c: 11, v: 1 }, { t: "2026-12-18T15:00:00Z", o: 12, h: 12, l: 12, c: 12, v: 1 }]
        : [{ t: "2026-12-18T15:58:00Z", o: 18, h: 18, l: 18, c: 18, v: 1 }],
    } as unknown as MarketData;
    expect(await settleJoins(data, new Date("2026-12-18T20:00:00Z"))).toBe(""); // 3 PM ET: not yet
    expect(await settleJoins(data, new Date("2026-12-18T21:25:00Z"))).toBe(" · joins: 3 settled");
    const rows = new Map((await joinRows(3650)).map((r) => [r.symbol, r]));
    expect([rows.get("UP")!.joinPrice, rows.get("UP")!.moveAtJoin, rows.get("UP")!.retClose, rows.get("UP")!.readings]).toEqual([11, 10, 10, 2]);
    expect([rows.get("DN")!.joinPrice, rows.get("DN")!.moveAtJoin, rows.get("DN")!.retClose]).toEqual([18, -10, 5.56]);
    expect([rows.get("LATE")!.retClose, rows.get("LATE")!.note]).toEqual([null, "joined after the close: no hold that day"]);
    expect(await settleJoins(data, new Date("2026-12-18T21:30:00Z"))).toBe("");
  });
});
