import { describe, expect, it } from "vitest";
import { factRows } from "@/lib/scout/sec-check";

const facts = {
  "us-gaap": {
    StockholdersEquity: { units: { USD: [
      { end: "2025-12-31", val: 4838e6, accn: "0001324404-26-000007", fy: 2025, fp: "FY", form: "10-K", filed: "2026-02-25" },
      { end: "2024-12-31", val: 4985e6, accn: "0001324404-25-000010", fy: 2024, fp: "FY", form: "10-K", filed: "2025-02-20" },
      { end: "2024-12-31", val: 4985e6, accn: "0001324404-26-000007", fy: 2025, fp: "FY", form: "10-K", filed: "2026-02-25" },
      { end: "2025-09-30", val: 4900e6, accn: "0001324404-25-000030", fy: 2025, fp: "Q3", form: "10-Q", filed: "2025-11-05" },
    ] } },
    NotAConceptWeAsk: { units: { USD: [{ end: "2025-12-31", val: 1, accn: "x", form: "10-K", filed: "2026-02-25" }] } },
  },
};

describe("SEC facts for checking claims", () => {
  it("keeps annual forms, one row per period with its latest filing, and links the filing", () => {
    const rows = factRows("CF", "0001324404", facts);
    expect(rows.map((r) => [r.end, r.val, r.filed])).toEqual([["2025-12-31", 4838e6, "2026-02-25"], ["2024-12-31", 4985e6, "2026-02-25"]]);
    expect(rows[0]).toMatchObject({ concept: "StockholdersEquity", about: "the company's own shareholders' equity", form: "10-K", url: "https://www.sec.gov/Archives/edgar/data/1324404/000132440426000007/" });
  });

  it("adds quarterly filings when asked", () => {
    expect(factRows("CF", "0001324404", facts, true).map((r) => r.end)).toEqual(["2025-12-31", "2025-09-30", "2024-12-31"]);
  });
});
