import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MarketData } from "@/lib/alpaca";
import { setQuerierForTests } from "@/lib/db";
import { SCHEMA_SQL } from "@/lib/schema";
import { fiveMinute, marketCalls, runMarketCall, scoreCall } from "@/lib/scout/market-call";

vi.mock("@/lib/scout/top-news", () => ({ generalNews: async () => [{ at: "2026-12-21T13:00:00Z", headline: "Stocks rise before the open", source: "Google News" }] }));
vi.mock("@/lib/scout/store", () => ({ tryLock: async () => true, loadSettings: async () => ({ model: "m" }), logLlmCall: async () => undefined }));

describe("market call", () => {
  it("builds 5-minute bars and scores a call", () => {
    const m = (t: string, o: number, c: number) => ({ t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1 });
    expect(fiveMinute([m("2026-12-21T14:30:00Z", 1, 2), m("2026-12-21T14:31:00Z", 2, 3), m("2026-12-21T14:35:00Z", 3, 1)])).toEqual([{ t: "2026-12-21T14:30:00.000Z", o: 1, h: 3, l: 1, c: 3, v: 2 }, { t: "2026-12-21T14:35:00.000Z", o: 3, h: 3, l: 1, c: 1, v: 1 }]);
    expect(scoreCall("above", 100, 101)).toEqual({ right: true, movePct: 1 });
    expect(scoreCall("below", 100, 101)).toEqual({ right: false, movePct: 1 });
  });

  describe("the job", () => {
    let pg: PGlite;
    beforeAll(async () => {
      pg = new PGlite();
      setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
      await pg.exec(SCHEMA_SQL.match(/CREATE TABLE IF NOT EXISTS market_calls \([\s\S]*?\n\);/)![0]);
      for (const alter of SCHEMA_SQL.match(/ALTER TABLE market_calls [^;]*;/g) ?? []) await pg.exec(alter);
    });
    afterAll(() => setQuerierForTests(null));
    const days = Array.from({ length: 80 }, (_, i) => { const d = new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10); return { symbol: "SPY", date: d, o: 600 + i, h: 601 + i, l: 599 + i, c: 600 + i, v: 1 }; });
    const data = {
      getMinuteBars: async () => [{ t: "2026-12-21T14:30:00Z", o: 700, h: 701, l: 699, c: 700, v: 10 }, { t: "2026-12-21T14:59:00Z", o: 700, h: 702, l: 700, c: 701, v: 10 }],
      getDailyBars: async (_s: string[], start: string) => (start === "2026-12-21" ? [{ symbol: "SPY", date: "2026-12-21", o: 700, h: 705, l: 699, c: 703, v: 1 }] : days),
      getNews: async () => [{ id: 1, ts: "2026-12-21T12:00:00Z", headline: "CPI cooler than expected", summary: "", symbols: ["SPY"], source: "benzinga" }],
    } as unknown as MarketData;
    const seen: string[] = [];
    const callModel = async (a: { user: string }) => { seen.push(a.user); return { text: JSON.stringify({ call: "above", confidence: 62, summary: "Cooler CPI", reasons: ["CPI"], key_news: ["CPI cooler than expected"], risks: "Fed", events_today: [] }), stopReason: null, modelServed: "m", usage: { input_tokens: 1, output_tokens: 1 }, costUsd: 0.01 }; };

    it("calls once at 10 AM from the charts and news, and scores it after the close", async () => {
      expect(await runMarketCall({ data, callModel, now: new Date("2026-12-21T14:40:00Z") })).toBe("market call: nothing due"); // 9:40 AM
      expect(await runMarketCall({ data, callModel, now: new Date("2026-12-21T15:01:00Z") })).toBe("market call: called above from 701.00 (62)");
      expect(seen[0]).toMatch(/SPY now 701\.00/);
      expect(seen[0]).toMatch(/CPI cooler than expected/);
      expect(seen[0]).toMatch(/Stocks rise before the open/);
      expect(await runMarketCall({ data, callModel, now: new Date("2026-12-21T15:06:00Z") })).toBe("market call: nothing due");
      expect(await runMarketCall({ data, callModel, now: new Date("2026-12-21T21:25:00Z") })).toBe("market call: 2026-12-21 above right (+0.29%)");
      const [c] = await marketCalls(3650);
      expect([c.call, c.price, c.close, c.right]).toEqual(["above", 701, 703, true]);
      // Yesterday's close 679 (the last daily bar): up 3.24% at the call, so price alone said above too, and was right.
      expect([c.prevClose, c.moveAtCall, c.priceCall, c.priceRight, c.keyNews]).toEqual([679, 3.24, "above", true, ["CPI cooler than expected"]]);
    });
  });
});
