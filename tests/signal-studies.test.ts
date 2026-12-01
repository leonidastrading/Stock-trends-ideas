import { describe, expect, it } from "vitest";
import { COUNTING_MARKET, countPage, normCdf, oddsBands, optionOdds, parseFedReg, parseKalshiEvents, parsePolymarket, tagText } from "../lib/scout/signal-studies";
import type { Chain } from "../lib/sources/cboe-options";

describe("options-implied odds", () => {
  it("has a correct normal distribution", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 6);
    expect(normCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(normCdf(-1)).toBeCloseTo(0.1587, 3);
  });
  const now = new Date("2026-12-01T15:00:00Z");
  const strikes = [80, 90, 95, 100, 105, 110, 120, 130];
  const chain: Chain = { symbol: "ABC", spot: 100, asOf: "2026-12-01", contracts: ["2026-12-18", "2027-01-15", "2027-03-19"].flatMap((expiry) => strikes.flatMap((k) => (["call", "put"] as const).map((type) => ({ contract: `${type}${k}${expiry}`, type, strike: k, expiry, oi: 100, volume: 10, mid: null, iv: 0.4 })))) };
  it("uses the first expiry on or after the time limit, and odds fall as the move grows", () => {
    const o = optionOdds(chain, "long", 30, now)!;
    expect(o.expiry).toBe("2027-01-15");
    expect(o.atmIv).toBe(0.4);
    expect(o.p["0"]).toBeGreaterThan(o.p["5"]);
    expect(o.p["5"]).toBeGreaterThan(o.p["10"]);
    expect(o.p["10"]).toBeGreaterThan(o.p["20"]);
    expect(o.p["0"]).toBeGreaterThan(0.4);
    expect(o.p["0"]).toBeLessThan(0.55);
    // 45 days at 40% vol: a 1 s.d. move of 0.4 x sqrt(45/365), about 14%.
    expect(o.sdMovePct).toBeCloseTo(0.4 * Math.sqrt(45 / 365), 3);
  });
  it("reads a short as the chance of falling, and takes the last expiry when none reaches the limit", () => {
    const s = optionOdds(chain, "short", 400, now)!;
    expect(s.expiry).toBe("2027-03-19");
    expect(s.p["10"]).toBeGreaterThan(0.2);
    expect(optionOdds({ ...chain, contracts: [] }, "long", 30, now)).toBeNull();
  });
  it("groups cards by the odds of a 10% move and averages how they did", () => {
    const b = oddsBands([{ p10: 0.1, heldPct: -2 }, { p10: 0.15, heldPct: 4 }, { p10: 0.5, heldPct: 1 }, { p10: 0.3, heldPct: null }, { p10: null, heldPct: 9 }]);
    expect(b.map((x) => [x.key, x.cards, x.withResult, x.avgHeldPct, x.shareUp])).toEqual([["low", 2, 2, 1, 0.5], ["mid", 1, 0, null, null], ["high", 1, 1, 1, 1]]);
  });
});

describe("prediction markets", () => {
  it("reads Polymarket's yes price, one-day change and volume", () => {
    const m = parsePolymarket([{ id: "1", question: "Fed cuts in December?", slug: "fed-dec", outcomes: '["Yes","No"]', outcomePrices: '["0.62","0.38"]', oneDayPriceChange: -0.125, volume24hr: 900000, bestBid: 0.61, bestAsk: 0.63 }, { id: "2", question: "Who wins?", outcomes: '["A","B"]', outcomePrices: '["0.5","0.5"]' }]);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ venue: "polymarket", yes: 0.62, dayChangePts: -12.5, volume24h: 900000, bid: 0.61, ask: 0.63 });
  });
  it("reads Kalshi's dollar prices and contract volume, and leaves sports out", () => {
    const j = { events: [
      { category: "Economics", event_ticker: "KXFED-26DEC", series_ticker: "KXFED", title: "Fed decision", markets: [{ ticker: "KXFED-26DEC-H0", title: "Fed holds in December?", status: "active", yes_bid_dollars: "0.7000", yes_ask_dollars: "0.7200", last_price_dollars: "0.7100", previous_price_dollars: "0.5500", volume_24h_fp: "15000" }] },
      { category: "Sports", event_ticker: "KXNBA", markets: [{ ticker: "X", title: "Game", status: "active", yes_bid_dollars: "0.5", yes_ask_dollars: "0.52" }] },
    ] };
    const m = parseKalshiEvents(j);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ venue: "kalshi", id: "KXFED-26DEC-H0", yes: 0.71, dayChangePts: 16, volume24h: 15000, category: "Economics" });
  });
  it("tags a market or document to sectors by topic and agency, and to stocks only when the company is named", () => {
    const names = [{ symbol: "NVDA", name: "NVIDIA Corporation" }, { symbol: "TGT", name: "Target Corporation" }];
    expect(tagText("Will the Fed cut rates in December?", names)).toEqual({ symbols: [], sectors: ["financials", "real_estate", "utilities"] });
    expect(tagText("Will Nvidia face new chip export controls?", names).symbols).toEqual(["NVDA"]);
    expect(tagText("A target for tariffs on steel", names).symbols).toEqual([]);
    expect(tagText("Spectrum auction rules", names, ["Federal Communications Commission"]).sectors).toEqual(["communication"]);
    // Routine paperwork is never tagged, and wars and ceasefires touch oil and defense.
    expect(tagText("Agency Information Collection Activities; Proposals", names, ["Federal Aviation Administration"])).toEqual({ symbols: [], sectors: [] });
    expect(tagText("US x Iran ceasefire by December?", names).sectors).toEqual(["energy", "industrials"]);
    // Counting markets are left out of the swings.
    expect(COUNTING_MARKET.test("Will Elon Musk post 340-359 tweets from November 24 to December 1, 2026?")).toBe(true);
    expect(COUNTING_MARKET.test("Will Powell say 'recession' 3 times?")).toBe(true);
    expect(COUNTING_MARKET.test("Will Bitcoin dip to $55,000 by December 31, 2026?")).toBe(false);
    expect(COUNTING_MARKET.test("Fed cuts rates by 25 bps in December?")).toBe(false);
  });
});

describe("Federal Register and Bluesky", () => {
  it("reads both Federal Register lists", () => {
    const d = parseFedReg({ results: [{ document_number: "2026-1", title: " Tariff rule ", type: "Rule", agencies: [{ name: "Office of the United States Trade Representative" }], html_url: "u", publication_date: "2026-12-02", filed_at: "2026-12-01T08:45:00-05:00" }] }, "public inspection");
    expect(d[0]).toMatchObject({ number: "2026-1", stage: "public inspection", title: "Tariff rule", agencies: ["Office of the United States Trade Representative"], filedAt: "2026-12-01T08:45:00-05:00" });
  });
  it("counts a page's posts inside the window and knows when it has reached older ones", () => {
    const since = "2026-11-30T15:00:00Z";
    expect(countPage({ posts: [{ record: { createdAt: "2026-12-01T10:00:00Z" } }, { record: { createdAt: "2026-11-30T16:00:00Z" } }], cursor: "c" }, since)).toEqual({ n: 2, reachedOlder: false, cursor: "c" });
    expect(countPage({ posts: [{ record: { createdAt: "2026-12-01T10:00:00Z" } }, { record: { createdAt: "2026-11-29T10:00:00Z" } }] }, since)).toEqual({ n: 1, reachedOlder: true, cursor: null });
    expect(countPage({ posts: [] }, since).reachedOlder).toBe(true);
  });
});

describe("Nasdaq option chains for funds", () => {
  it("asks again as an ETF when Nasdaq says the symbol is not a stock", async () => {
    const { nasdaqChain, notInClass } = await import("../lib/sources/nasdaq-options");
    const notStock = { data: null, status: { bCodeMessage: [{ code: 1001, errorMessage: "Symbol not exists." }] } };
    expect(notInClass(notStock)).toBe(true);
    expect(notInClass({ data: { table: { rows: [] } }, status: { bCodeMessage: null } })).toBe(false);
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => { asked.push(new URL(url).searchParams.get("assetclass") ?? ""); return new Response(JSON.stringify(asked.length === 1 ? notStock : { data: null, status: {} })); }) as unknown as typeof fetch;
    await nasdaqChain("USO", fetchImpl).catch(() => null);
    expect(asked).toEqual(["stocks", "etf"]);
  });
});

describe("Bluesky login", () => {
  it("uses the public route without an app password, and the account's own server with one", async () => {
    const { blueskyRoute, pdsOf } = await import("../lib/scout/signal-studies");
    expect(await blueskyRoute({} as NodeJS.ProcessEnv)).toEqual({ base: "https://api.bsky.app", headers: {}, loggedIn: false });
    expect(pdsOf({ didDoc: { service: [{ id: "#atproto_pds", serviceEndpoint: "https://morel.us-east.host.bsky.network/" }] } })).toBe("https://morel.us-east.host.bsky.network");
    expect(pdsOf({})).toBe("https://bsky.social");
    const sent: Array<{ url: string; body: string }> = [];
    const ok = (async (url: string, init: RequestInit) => { sent.push({ url, body: String(init.body) }); return new Response(JSON.stringify({ accessJwt: "jwt", didDoc: { service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.example" }] } })); }) as unknown as typeof fetch;
    const r = await blueskyRoute({ BLUESKY_HANDLE: "@me.bsky.social", BLUESKY_APP_PASSWORD: "abcd-efgh" } as unknown as NodeJS.ProcessEnv, ok);
    expect(r).toEqual({ base: "https://pds.example", headers: { authorization: "Bearer jwt", "atproto-proxy": "did:web:api.bsky.app#bsky_appview" }, loggedIn: true });
    expect(JSON.parse(sent[0].body)).toEqual({ identifier: "me.bsky.social", password: "abcd-efgh" });
  });
  it("says a refused login plainly, without the password", async () => {
    const { blueskyRoute } = await import("../lib/scout/signal-studies");
    const no = (async () => new Response(JSON.stringify({ error: "AuthenticationRequired", message: "Invalid identifier or password" }), { status: 401 })) as unknown as typeof fetch;
    const err = await blueskyRoute({ BLUESKY_HANDLE: "me", BLUESKY_APP_PASSWORD: "secret-pass" } as unknown as NodeJS.ProcessEnv, no).catch((e: Error) => e.message);
    expect(err).toContain("Bluesky login refused (401: AuthenticationRequired Invalid identifier or password)");
    expect(err).not.toContain("secret-pass");
  });
});
