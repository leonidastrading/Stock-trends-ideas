import { describe, expect, it } from "vitest";
import { bsPrice, impliedVol, parseNasdaqChain } from "../lib/sources/nasdaq-options";

describe("implied volatility", () => {
  it("recovers the volatility a Black-Scholes price was made with", () => {
    for (const [type, k, v] of [["call", 100, 0.2], ["put", 90, 0.35], ["call", 130, 0.6]] as const) {
      const price = bsPrice(type, 100, k, 0.25, v);
      expect(impliedVol(type, price, 100, k, 0.25)).toBeCloseTo(v, 3);
    }
  });
  it("gives null where there is no time value to solve from", () => {
    expect(impliedVol("call", 10, 120, 100, 0.25)).toBeNull(); // below intrinsic (about 21)
    expect(impliedVol("put", 0, 100, 90, 0.25)).toBeNull();
    expect(impliedVol("call", 5, 100, 100, 0)).toBeNull();
  });
});

describe("Nasdaq option chain", () => {
  const json = {
    data: {
      lastTrade: "LAST TRADE: $352.4 (AS OF NOV 30, 2026 11:53 AM ET)",
      table: {
        rows: [
          { expirygroup: "December 18, 2026", strike: null, drillDownURL: null },
          { expirygroup: "", expiryDate: "Dec 18", strike: "350.00", c_Bid: "9.80", c_Ask: "10.20", c_Last: "10.00", c_Volume: "1,204", c_Openinterest: "12,345",
            p_Bid: "--", p_Ask: "7.50", p_Last: "7.10", p_Volume: "--", p_Openinterest: "820", drillDownURL: "/market-activity/stocks/aapl/option-chain/call-put-options/aapl--261218c00350000" },
          { expirygroup: "", strike: "5.00", c_Bid: "1", c_Ask: "1", drillDownURL: "/market-activity/stocks/aapl1/option-chain/call-put-options/aapl1--261218c00005000" },
        ],
      },
    },
  };
  const now = new Date("2026-11-30T17:00:00Z");
  it("reads spot, date and both sides of each standard contract, in Cboe's contract codes", () => {
    const c = parseNasdaqChain(json, "AAPL", now)!;
    expect(c.spot).toBe(352.4);
    expect(c.asOf).toBe("2026-11-30");
    expect(c.contracts.map((x) => x.contract)).toEqual(["AAPL261218C00350000", "AAPL261218P00350000"]);
    const [call, put] = c.contracts;
    expect(call).toMatchObject({ type: "call", strike: 350, expiry: "2026-12-18", oi: 12345, volume: 1204, mid: 10 });
    expect(call.iv).toBeGreaterThan(0.1);
    expect(call.iv).toBeLessThan(1);
    // A one-sided quote: mid from the last trade, no volatility solved.
    expect(put).toMatchObject({ type: "put", oi: 820, volume: 0, mid: 7.1, iv: null });
  });
  it("returns null without a last trade", () => {
    expect(parseNasdaqChain({ data: { lastTrade: "", table: { rows: [] } } }, "AAPL", now)).toBeNull();
  });
});
