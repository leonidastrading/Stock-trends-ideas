import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setQuerierForTests } from "@/lib/db";
import type { DailyBar, MarketData } from "@/lib/alpaca";
import { isFund } from "@/lib/scout/funds";
import type { DtSnap } from "@/lib/scout/daytrade";
import { GAP_FADE, GAP_FADE_RULES, gapCandidates, gapDays, gapResults, gapRows, groupStats, isCommonListing, placeGroups, premarketOf, readingFor, runGapFade, spreadPct, universeFrom, type GapRow } from "@/lib/scout/gap-fade";
import * as store from "@/lib/scout/store";
import { addDays, etToIso } from "@/lib/time";

const D = "2026-12-30";
const at = (hhmm: string, date = D) => new Date(etToIso(date, hhmm));

describe("gap fade rules", () => {
  it("are frozen as version 1 (a change is a new log)", () => {
    expect(GAP_FADE.version).toBe(1);
    expect(GAP_FADE_RULES.length).toBe(9);
    expect([GAP_FADE.minGapPct, GAP_FADE.minPrice, GAP_FADE.maxPrice, GAP_FADE.minAdvUsd, GAP_FADE.advSessions, GAP_FADE.listFreshMin, GAP_FADE.judgeAt]).toEqual([5, 5, 15, 5_000_000, 20, 10, 50]);
  });
  it("keep common stocks and ADRs, not funds, warrants, units, rights, preferreds or notes", () => {
    expect(isCommonListing("Acme Inc. Common Stock", "NASDAQ", "ACME", isFund)).toBe(true);
    expect(isCommonListing("Alibaba Group Holding Limited American Depositary Shares", "NYSE", "BABA", isFund)).toBe(true);
    expect(isCommonListing("SPDR S&P 500 ETF Trust", "ARCA", "SPY", isFund)).toBe(false);
    expect(isCommonListing("Acme Acquisition Corp. Warrants", "NASDAQ", "ACMEW", isFund)).toBe(false);
    expect(isCommonListing("Acme Acquisition Corp. Units, each consisting of one share", "NASDAQ", "ACMEU", isFund)).toBe(false);
    expect(isCommonListing("Acme Corp 6.5% Series A Preferred", "NYSE", "ACME.PRA", isFund)).toBe(false);
    expect(isCommonListing("Acme Inc", "OTC", "ACMEF", isFund)).toBe(false);
  });
  it("need 20 sessions for the dollar volume, and take the 9:29 fade's pre-market price", () => {
    const bars = Array.from({ length: 21 }, (_, i) => ({ symbol: "A", date: addDays("2026-11-01", i), c: 10, v: 600_000 }));
    expect(universeFrom(bars, D).get("A")).toEqual({ lastClose: 10, closeDate: "2026-11-21", adv20: 6_000_000 });
    expect(universeFrom(bars.slice(0, 19), D).has("A")).toBe(false);
    expect(premarketOf({ p: 11, t: at("09:20").toISOString() }, [{ t: at("09:10").toISOString(), c: 12 }], D)).toMatchObject({ price: 11, source: "IEX trade" });
    expect(premarketOf({ p: 11, t: at("15:00", "2026-12-29").toISOString() }, [{ t: at("09:10").toISOString(), c: 12 }], D)).toMatchObject({ price: 12, source: "SIP minute bar" });
    expect(premarketOf(undefined, [], D)).toBeNull();
  });
  it("pass a 5% gap priced $5 to under $15, and fix the groups from the last reading", () => {
    const u = ["A", "B", "C", "E", "F"].map((s) => ({ symbol: s, name: s, exchange: "NYSE", lastClose: 10, closeDate: "2026-12-29", adv20: 6e6 }));
    const pre = new Map([["A", 11], ["B", 9.5], ["C", 10.4], ["E", 16], ["F", 4.9]].map(([s, p]) => [s as string, { price: p as number, source: "IEX trade" as const, at: "" }]));
    const c = gapCandidates(u, pre);
    expect(c.map((x) => [x.symbol, x.direction])).toEqual([["A", "short"], ["B", "long"]]);
    const reading: DtSnap = { id: 2, takenAt: at("09:25").toISOString(), items: [{ rank: 7, symbol: "A" } as DtSnap["items"][number]] };
    const early: DtSnap = { id: 1, takenAt: at("08:00").toISOString(), items: [{ rank: 2, symbol: "B" } as DtSnap["items"][number]] };
    const g = placeGroups(c, reading, [early]);
    expect(g.map((x) => [x.symbol, x.group, x.rank, x.topFive, x.earlierOnList])).toEqual([["A", "on", 7, false, null], ["B", "off", null, null, true]]);
    expect(readingFor([early, reading], at("09:29"))?.id).toBe(2);
    expect(readingFor([early], at("09:29"))).toBeNull();
    expect(spreadPct(9.9, 10.1)).toBeCloseTo(2, 6);
    expect(spreadPct(null, 10)).toBeNull();
  });
  it("count results per group: median, without the best three, by day, after costs", () => {
    const row = (d: string, ret: number, spread: number | null, dir: "short" | "long" = "short", news = false) => ({ tradeDate: d, retPct: ret, spreadPct: spread, direction: dir, news, group: "on", rulesVersion: 1 }) as unknown as GapRow;
    const s = groupStats([row("d1", 10, 1), row("d1", 2, null), row("d1", 0, 0.5), row("d2", -4, 1, "long", true), row("d2", 8, 2)]);
    expect([s.trades, s.days, s.median, s.right]).toEqual([5, 2, 2, 0.6]);
    expect(s.mean).toBeCloseTo(3.2, 6);
    expect(s.meanWithoutBest3).toBeCloseTo(-2, 6);
    expect(s.meanByDay).toBeCloseTo((4 + 2) / 2, 6);
    expect([s.afterCostsN, s.noSpread]).toEqual([4, 1]);
    expect(s.afterCosts).toBeCloseTo((9 - 0.5 - 5 + 6) / 4, 6);
    expect([s.longs.n, s.news.n, s.noNews.n]).toEqual([1, 1, 4]);
    expect(gapResults([row("d1", 1, 1)], [{ tradeDate: "d1", status: "ok", rulesVersion: 1 } as never]).early).toBe(true);
    expect(gapResults([row("d1", 1, 1)], [{ tradeDate: "d1", status: "no reading", rulesVersion: 1 } as never]).on.trades).toBe(0);
  });
});

describe("gap fade, a whole day", () => {
  let pg: PGlite;
  beforeAll(() => {
    pg = new PGlite();
    setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
  });
  afterAll(() => setQuerierForTests(null));

  const sessions = Array.from({ length: 30 }, (_, i) => addDays("2026-11-20", i)).filter((d) => d < D);
  const hist = (s: string, c: number, v: number): DailyBar[] => sessions.map((date) => ({ symbol: s, date, o: c, h: c, l: c, c, v }));
  const data: MarketData = {
    getCalendar: async (s) => [{ date: s, open: "09:30", close: "16:00" }],
    listAssets: async () => [
      { symbol: "AAA", name: "Aaa Inc. Common Stock", exchange: "NASDAQ" }, { symbol: "BBB", name: "Bbb Corp", exchange: "NYSE" },
      { symbol: "CCC", name: "Ccc Sector ETF", exchange: "ARCA" }, { symbol: "EEE", name: "Thin Co", exchange: "NYSE" }, { symbol: "GGG", name: "Small Gap Inc", exchange: "NYSE" },
    ],
    getDailyBars: async (syms, start, end) => start === end
      ? [{ symbol: "AAA", date: D, o: 11.2, h: 11.5, l: 9.8, c: 10, v: 1 }, { symbol: "BBB", date: D, o: 8.4, h: 9, l: 8, c: 8.82, v: 1 }].filter((b) => syms.includes(b.symbol))
      : [...hist("AAA", 10, 1e6), ...hist("BBB", 10, 1e6), ...hist("CCC", 10, 1e6), ...hist("EEE", 10, 1e5), ...hist("GGG", 10, 1e6)],
    getLatestTrades: async () => ({ AAA: { p: 11, t: at("09:20").toISOString() }, GGG: { p: 10.2, t: at("09:21").toISOString() }, BBB: { p: 9.9, t: at("15:59", "2026-12-29").toISOString() } }),
    getMinuteBarsMany: async (syms, start) => {
      const pre = start.getTime() < at("09:30").getTime();
      const out: Record<string, Array<{ t: string; o: number; h: number; l: number; c: number; v: number; vw?: number }>> = {};
      if (syms.includes("BBB")) out.BBB = pre ? [{ t: at("09:10").toISOString(), o: 8.5, h: 8.5, l: 8.5, c: 8.5, v: 1000, vw: 8.5 }] : [{ t: at("09:30").toISOString(), o: 8.4, h: 9.24, l: 8, c: 8.9, v: 1 }];
      if (syms.includes("AAA")) out.AAA = pre ? [{ t: at("09:00").toISOString(), o: 11, h: 11, l: 11, c: 11, v: 2000 }] : [{ t: at("09:30").toISOString(), o: 11.2, h: 11.76, l: 9.52, c: 10, v: 1 }];
      return out;
    },
    getQuoteOn: async (s, _at, feed) => (s === "AAA" && feed === "sip" ? { bid: 11.1, ask: 11.3, t: at("09:30").toISOString() } : s === "BBB" && feed === "iex" ? { bid: 8.3, ask: 8.5, t: at("09:29").toISOString() } : null),
    getNews: async () => [{ id: 1, ts: at("07:00").toISOString(), headline: "Aaa wins a contract", summary: "", symbols: ["AAA"], source: "x", url: "https://example.com/a" }],
  };
  const snaps: DtSnap[] = [
    { id: 1, takenAt: at("08:00").toISOString(), items: [{ rank: 4, symbol: "BBB" } as DtSnap["items"][number]] },
    { id: 2, takenAt: at("09:25").toISOString(), items: [{ rank: 3, symbol: "AAA" } as DtSnap["items"][number], { rank: 6, symbol: "ZZZ" } as DtSnap["items"][number]] },
  ];
  const run = (hhmm: string) => runGapFade({ data, now: at(hhmm), clock: () => at(hhmm).getTime() + 1000, snaps: async () => snaps, sleep: async () => undefined, isFund, borrow: async (s) => new Map(s.map((x) => [x, { reading: "easy", detail: "Alpaca: shortable=true" }])) });

  it("builds the candidates, scans at 9:29, fills quotes and settles", async () => {
    await store.cacheGet("x");
    expect(await run("08:00")).toContain("candidates: 3");
    expect(await run("09:29")).toContain("on the list 1 (AAA), not on the list 1");
    await run("09:50");
    expect(await run("16:30")).toContain("2 settled");
    const rows = await gapRows();
    const a = rows.find((r) => r.symbol === "AAA")!, b = rows.find((r) => r.symbol === "BBB")!;
    expect([a.group, a.rank, a.topFive, a.direction, a.gapPct, a.premarketSource]).toEqual(["on", 3, true, "short", 10, "IEX trade"]);
    expect([b.group, b.earlierOnList, b.direction, b.gapPct, b.premarketSource]).toEqual(["off", true, "long", -15, "SIP minute bar"]);
    expect([a.open, a.close, a.retPct, a.best, a.worst]).toEqual([11.2, 10, 10.71, 15, -5]);
    expect([b.open, b.close, b.retPct, b.best, b.worst]).toEqual([8.4, 8.82, 5, 10, -4.76]);
    expect([a.quoteSource, a.spreadPct, b.quoteSource, a.premarketDollarVol, b.premarketDollarVol]).toEqual(["SIP", 1.786, "IEX only", 22000, 8500]);
    expect([a.news, a.newsHeadline, b.news]).toEqual([true, "Aaa wins a contract", false]);
    expect([a.borrowFee, a.borrowShares, a.borrowFlag, b.borrowFee]).toEqual(["not available", "not available", "easy (Alpaca: shortable=true)", null]);
    const [d] = await gapDays();
    expect([d.status, d.onList, d.offList, d.universe]).toEqual(["ok", 1, 1, 3]);
    expect(gapResults(rows, [d]).on.trades).toBe(1);
  });

  it("logs a day with no fresh reading as \"no reading\", with no trades", async () => {
    const day2 = "2026-12-31";
    const r = (hhmm: string) => runGapFade({ data, now: at(hhmm, day2), clock: () => at(hhmm, day2).getTime() + 1000, snaps: async () => snaps, sleep: async () => undefined, isFund, borrow: async () => new Map() });
    await r("08:00");
    expect(await r("09:29")).toContain("no reading");
    const d = (await gapDays()).find((x) => x.tradeDate === day2)!;
    expect(d.status).toBe("no reading");
    expect((await gapRows()).filter((x) => x.tradeDate === day2)).toEqual([]);
  });
});

describe("gap fade's market data calls", () => {
  it("are on the read-only allowlist (latest trades, many symbols' minute bars, a quote on either feed)", async () => {
    const { AlpacaClient } = await import("@/lib/alpaca");
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => { seen.push(new URL(url).pathname); return new Response(JSON.stringify({ trades: { A: { p: 10, t: "2026-12-30T14:20:00Z" } }, bars: {}, quotes: {} }), { status: 200 }); }) as unknown as typeof fetch;
    const c = new AlpacaClient({ creds: { keyId: "k", secretKey: "s" }, fetchImpl });
    expect(await c.getLatestTrades(["A"])).toEqual({ A: { p: 10, t: "2026-12-30T14:20:00Z" } });
    await c.getMinuteBarsMany(["A"], new Date(Date.now() - 3600_000 * 3), new Date(Date.now() - 3600_000), "sip");
    await c.getQuoteOn("A", new Date(Date.now() - 3600_000), "iex");
    expect(seen).toEqual(["/v2/stocks/trades/latest", "/v2/stocks/bars", "/v2/stocks/quotes"]);
  });
});
