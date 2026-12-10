import { describe, expect, it } from "vitest";
import { FILING_READ, filingsText, parseFilingRead, readLatestFiling, reportToRead } from "@/lib/scout/filing-read";
import { parsePlan } from "@/lib/scout/investigate";

const REPORT = `Item 1A. Risk Factors. We are conducting an internal review of certain shipments to customers in Taiwan,   and we are cooperating with U.S. government inquiries. The outcome of the review could result in penalties. Item 2. Unregistered Sales.`;

describe("reading a company's own 10-Q / 10-K for an investigation", () => {
  it("keeps only quotes that are in the report word for word (spacing aside)", () => {
    const r = parseFilingRead(JSON.stringify({
      passages: [
        { about: "Confirms the Taiwan review.", quote: "We are conducting an internal review of certain shipments to customers in Taiwan, and we are cooperating with U.S. government inquiries." },
        { about: "Invented.", quote: "The company expects a fine of $2 billion from the Department of Commerce." },
      ],
      silent_on: ["which customer", ""],
    }), REPORT);
    expect(r.passages).toEqual([{ about: "Confirms the Taiwan review.", quote: "We are conducting an internal review of certain shipments to customers in Taiwan, and we are cooperating with U.S. government inquiries." }]);
    expect(r.dropped).toBe(1);
    expect(r.silentOn).toEqual(["which customer"]);
  });

  it("gives the model the whole report when it fits, else its legal, risk and discussion sections", () => {
    expect(reportToRead(REPORT, "10-Q")).toEqual({ text: REPORT, part: "all" });
    const long = `${"x".repeat(FILING_READ.maxChars)} Item 1A. Risk Factors ${"The review could result in penalties. ".repeat(20)} Item 2. Unregistered Sales of Equity`;
    const cut = reportToRead(long, "10-Q");
    expect(cut.part).toBe("sections");
    expect(cut.text.startsWith("=== RISK FACTORS ===\nThe review could result in penalties.")).toBe(true);
    expect(cut.text.length).toBeLessThan(2000);
  });

  it("fetches the latest report from EDGAR by ticker and reads it, with no web search", async () => {
    const hosts: string[] = [];
    const fetchImpl = (async (url: string) => {
      hosts.push(new URL(url).host);
      if (url.endsWith("company_tickers.json")) return Response.json({ 0: { cik_str: 1045810, ticker: "NVDA" } });
      if (url.includes("/submissions/CIK0001045810.json")) return Response.json({ cik: "1045810", filings: { recent: { accessionNumber: ["0001045810-26-000200", "0001045810-26-000100"], filingDate: ["2026-12-09", "2026-08-27"], form: ["10-Q", "10-Q"], primaryDocument: ["nvda-q3.htm", "nvda-q2.htm"], reportDate: ["2026-10-25", "2026-07-26"] } } });
      if (url.endsWith("/000104581026000200/nvda-q3.htm")) return new Response(`<html><body><p>${REPORT}</p></body></html>`, { headers: { "content-type": "text/html" } });
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    let asked = "";
    const f = await readLatestFiling("NVDA", "STORY: NVIDIA is reviewing Taiwan shipments.", { SEC_USER_AGENT: "test test@example.com" } as unknown as NodeJS.ProcessEnv, async (user) => {
      asked = user;
      return JSON.stringify({ passages: [{ about: "Confirms the review.", quote: "We are conducting an internal review of certain shipments to customers in Taiwan" }], silent_on: [] });
    }, fetchImpl);
    expect(f).toMatchObject({ ticker: "NVDA", form: "10-Q", filed: "2026-12-09", period: "2026-10-25", part: "all", url: "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000200/nvda-q3.htm", dropped: 0 });
    expect(f.passages).toHaveLength(1);
    expect(asked).toContain("THE REPORT: NVDA 10-Q filed 2026-12-09, for the period to 2026-10-25");
    expect(asked).toContain("internal review of certain shipments");
    expect(new Set(hosts)).toEqual(new Set(["www.sec.gov", "data.sec.gov"]));
    const text = filingsText([f, { ticker: "TSM", passages: [], silentOn: [], error: "no 10-Q or 10-K on file (a foreign company files other forms)" }]);
    expect(text).toContain("NVDA 10-Q filed 2026-12-09 for the period to 2026-10-25 (https://www.sec.gov/Archives/edgar/data/1045810/000104581026000200/nvda-q3.htm), fetched from EDGAR and read in full");
    expect(text).toContain(`- Confirms the review. "We are conducting an internal review of certain shipments to customers in Taiwan"`);
    expect(text).toContain("TSM: could not be read (no 10-Q or 10-K on file");
  });

  it("says why when the report cannot be fetched, and never throws", async () => {
    const none = await readLatestFiling("NVDA", "s", {} as NodeJS.ProcessEnv, async () => "{}");
    expect(none.error).toBe("SEC_USER_AGENT not set");
  });

  it("the plan names at most two companies whose report to read; older plans have none", () => {
    const base = { title: "t", summary: "s", companies: [], officials: [], programs: [], questions: [] };
    expect(parsePlan(JSON.stringify({ ...base, lookups: { filings_of: ["$nvda", "NVDA", "TSM", "not a ticker", "AMD"] } })).lookups.filings_of).toEqual(["NVDA", "TSM"]);
    expect(parsePlan(JSON.stringify({ ...base, lookups: {} })).lookups.filings_of).toEqual([]);
  });
});
