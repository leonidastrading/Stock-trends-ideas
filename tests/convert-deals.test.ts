import { describe, expect, it } from "vitest";
import { afterCosts, dealResult, dealStats, parseHits } from "@/lib/scout/convert-deals";

describe("convertible deals study", () => {
  it("reads a full-text hit into a deal with its ticker and filing link", () => {
    const hits = parseHits({ hits: { total: { value: 1 }, hits: [
      { _id: "0001641172-25-021041:form8-k.htm", _source: { ciks: ["0002032545"], display_names: ["CALLAN JMB INC.  (CJMB)  (CIK 0002032545)"], file_date: "2025-07-25", form: "8-K", adsh: "0001641172-25-021041" } },
      { _id: "x:y.htm", _source: { ciks: ["1"], display_names: ["No Ticker Corp  (CIK 0000000001)"], file_date: "2025-07-25", form: "8-K", adsh: "x" } },
    ] } }, '"lowest daily VWAP"');
    expect(hits).toEqual([{ adsh: "0001641172-25-021041", cik: "0002032545", symbol: "CJMB", company: "CALLAN JMB INC.", form: "8-K", filed: "2025-07-25", url: "https://www.sec.gov/Archives/edgar/data/2032545/000164117225021041/form8-k.htm", phrase: '"lowest daily VWAP"' }]);
  });

  it("shorts the next open, exits at the 20th close, and marks 5, 10 and 30 sessions", () => {
    const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    // Two sessions before the filing at $10 on 1M shares; then from $10 the stock falls $0.10 a session.
    const bars = [{ date: day(0), o: 10, h: 10, l: 10, c: 10, v: 1e6 }, { date: day(1), o: 10, h: 10, l: 10, c: 10, v: 1e6 },
      ...Array.from({ length: 35 }, (_, i) => ({ date: day(3 + i), o: 10 - i * 0.1, h: 10 - i * 0.1 + 0.5, l: 10 - i * 0.1 - 0.1, c: 10 - (i + 1) * 0.1, v: 1 }))];
    const r = dealResult(bars, day(2))!;
    expect([r.entryDate, r.entry, r.exitDate, r.retPct, r.ret5, r.ret10, r.ret30, r.advUsd]).toEqual([day(3), 10, day(22), 20, 5, 10, 30, 1e7]);
    expect(r.worst).toBe(-5);
    expect(dealResult(bars.slice(0, 12), day(2))!.retPct).toBeNull();
    expect(afterCosts(20, 20)).toBeCloseTo(20 - 1 - 15 * 20 / 252);
  });

  it("totals closed deals", () => {
    const row = (retPct: number | null) => ({ retPct, best: 1, worst: -1 }) as never;
    expect(dealStats([row(10), row(-2), row(4), row(null)])).toMatchObject({ n: 3, mean: 4, median: 4, right: 2 / 3 });
  });
});

describe("the schema", () => {
  it("ends every statement at a line ending in ';' (a trailing comment would glue two statements together)", async () => {
    const { schemaStatements } = await import("@/lib/schema");
    const { SCHEMA_SQL } = await import("@/lib/schema");
    expect(SCHEMA_SQL.split("\n").filter((l) => /;\s*--/.test(l))).toEqual([]);
    expect(schemaStatements().some((s) => s.includes("convert_deal_scans"))).toBe(true);
  });
});
