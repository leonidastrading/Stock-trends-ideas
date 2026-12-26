import { describe, expect, it } from "vitest";
import { framesFor, latestShares } from "@/lib/sources/market-cap";
import { parseFinnhubDay } from "@/lib/sources/earnings-data";

describe("the earnings calendar without Nasdaq", () => {
  it("reads Finnhub's day, timing from its hour", () => {
    const rows = parseFinnhubDay({ earningsCalendar: [
      { symbol: "MU", date: "2026-12-17", hour: "amc", epsActual: 4.1, epsEstimate: 3.9, revenueActual: 6e10, revenueEstimate: 5.9e10 },
      { symbol: "BRK-B", date: "2026-12-17", hour: "bmo", epsEstimate: null },
      { symbol: "XYZ", date: "2026-12-18", hour: "" },
    ] }, "2026-12-17");
    expect(rows.map((r) => [r.symbol, r.timing, r.epsActual, r.epsEstimate, r.revenueEstimate])).toEqual([["MU", "after_close", 4.1, 3.9, 5.9e10], ["BRK.B", "before_open", null, null, null]]);
  });
  it("takes each company's latest SEC share count across quarters", () => {
    expect(framesFor("2026-12-25")).toEqual(["CY2026Q4I", "CY2026Q3I", "CY2026Q2I"]);
    expect(framesFor("2026-02-01", 2)).toEqual(["CY2026Q1I", "CY2025Q4I"]);
    const m = latestShares([{ data: [{ cik: 1, end: "2026-08-31", val: 100 }] }, { data: [{ cik: 1, end: "2026-10-31", val: 90 }, { cik: 2, end: "2026-10-01", val: 0 }] }]);
    expect([...m]).toEqual([["1", 90]]);
  });
});
