/** No card on a company whose stock does not trade in the US (lib/scout/unlisted.ts), before the spend and after the reply. */
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Asset, DailyBar, MarketData } from "@/lib/alpaca";
import { setQuerierForTests } from "@/lib/db";
import type { CallModel } from "@/lib/scout/llm";
import { researchCandidate } from "@/lib/scout/research";
import * as store from "@/lib/scout/store";
import { unlistedReason } from "@/lib/scout/unlisted";
import type { Source } from "@/lib/sources";
import { sampleCard } from "./card.test";

const asset = (symbol: string, tradable = true): Asset => ({ symbol, name: `${symbol} Inc. Common Stock`, exchange: "NASDAQ", active: true, tradable });
const LISTED: Record<string, Asset> = { HUBB: asset("HUBB"), NVDA: asset("NVDA"), DEAD: asset("DEAD", false) };
const lookup = { getAsset: async (s: string) => LISTED[s] ?? null };

describe("unlistedReason", () => {
  it("names the stocks when none of them trades in the US", async () => {
    expect(await unlistedReason(lookup, ["NSCL"])).toMatch(/^not listed: NSCL is not a US-listed stock that trades .*no card$/);
    expect(await unlistedReason(lookup, ["NSCL", "DEAD"])).toMatch(/^not listed: NSCL, DEAD are not US-listed stocks that trade /);
  });
  it("passes when one of them trades, when none is named, and when the lookup is down", async () => {
    expect(await unlistedReason(lookup, ["NSCL", "NVDA"])).toBeNull();
    expect(await unlistedReason(lookup, [])).toBeNull();
    expect(await unlistedReason({ getAsset: async () => { throw new Error("503"); } }, ["NSCL"])).toBeNull();
    expect(await unlistedReason({}, ["NSCL"])).toBeNull();
    expect(await unlistedReason(null, ["NSCL"])).toBeNull();
  });
});

describe("research", () => {
  let pg: PGlite;
  const now = new Date("2026-11-10T12:00:00Z");
  const DATES = ["2026-11-06", "2026-11-09", "2026-11-10"];
  const data: MarketData = {
    getDailyBars: async (symbols, from, to) => symbols.flatMap((symbol): DailyBar[] => DATES.filter((d) => d >= from && d <= to).map((date) => ({ symbol, date, o: 100, h: 101, l: 99, c: 100, v: 1000 }))),
    getNews: async () => [], getCalendar: async () => [], getAsset: lookup.getAsset,
  };
  const source: Source = { id: "edgar", label: "EDGAR", about: "", configured: () => true, probe: async () => ({ source: "edgar", status: "ok", signals: [{ source: "edgar", metric: "filings_30d", value: 11, baseline: 3, changeVs12m: 2.67, asOf: "2026-11-10", note: "11 filings vs 3/month" }] }) };
  let calls = 0;
  const replies: string[] = [];
  const callModel: CallModel = async () => { calls++; return { text: replies.shift() ?? JSON.stringify(sampleCard()), stopReason: "end_turn", modelServed: "m", usage: { input_tokens: 1, output_tokens: 1 }, costUsd: 0.01 }; };
  const deps = { data, sources: [source], callModel, now, env: {} as NodeJS.ProcessEnv };
  beforeAll(() => { pg = new PGlite(); setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] }); });
  afterAll(() => setQuerierForTests(null));

  it("an idea on a company that is not listed is turned away before any model call", async () => {
    const r = await researchCandidate({ origin: "scout", term: "Nscale suspends its campus", kindHint: "event", tickersHint: ["NSCL"], observation: null }, deps);
    expect(r.outcome).toBe("rejected");
    expect(r.candidate?.reason).toMatch(/^not listed: NSCL is not a US-listed stock/);
    expect(calls).toBe(0);
  });

  it("a card the model puts on an unlisted stock is not logged", async () => {
    const t = sampleCard().tickers[0];
    replies.push(JSON.stringify(sampleCard({ tickers: [{ ...t, symbol: "NSCL", company: "Nscale plc" }] })));
    const r = await researchCandidate({ origin: "scout", term: "ai campus funding strain", kindHint: "event", tickersHint: [], observation: null }, deps);
    expect(r.outcome).toBe("rejected");
    expect(r.candidate?.reason).toMatch(/^not listed: none of the card's tickers is the company's own US-listed stock \(NSCL is not a listed symbol now; dropped\)/);
    expect(await store.cardsSince(30)).toHaveLength(0);
  });
});
