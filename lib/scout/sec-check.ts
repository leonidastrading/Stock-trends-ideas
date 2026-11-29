/**
 * The companies' own reported figures from SEC filings, for checking research claims and vendor figures: every value
 * of a fixed set of XBRL concepts (income, equity on both bases, debt, revenue, buybacks, dividends, shares, R&D, cash),
 * annual by default, each with its form, period, filing date and a link to the filing. Read through the app's declared
 * SEC User-Agent and rate limit (the same as every other SEC read), so it works where a plain web fetch is refused.
 * US filers report in us-gaap; foreign filers on Form 20-F in ifrs-full (IFRS names are listed alongside).
 */
export const CHECK_CONCEPTS: Array<{ taxonomy: "us-gaap" | "ifrs-full" | "dei"; concept: string; about: string }> = [
  { taxonomy: "us-gaap", concept: "NetIncomeLoss", about: "net income to the company's shareholders" },
  { taxonomy: "us-gaap", concept: "ProfitLoss", about: "net income including partners' (noncontrolling) shares" },
  { taxonomy: "us-gaap", concept: "Revenues", about: "revenue" },
  { taxonomy: "us-gaap", concept: "RevenueFromContractWithCustomerExcludingAssessedTax", about: "revenue (ASC 606)" },
  { taxonomy: "us-gaap", concept: "StockholdersEquity", about: "the company's own shareholders' equity" },
  { taxonomy: "us-gaap", concept: "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", about: "total equity including partners' interests" },
  { taxonomy: "us-gaap", concept: "MinorityInterest", about: "partners' (noncontrolling) interests" },
  { taxonomy: "us-gaap", concept: "LongTermDebtNoncurrent", about: "long-term debt, noncurrent" },
  { taxonomy: "us-gaap", concept: "LongTermDebt", about: "long-term debt including current portion" },
  { taxonomy: "us-gaap", concept: "LongTermDebtCurrent", about: "current portion of long-term debt" },
  { taxonomy: "us-gaap", concept: "IncomeTaxExpenseBenefit", about: "income tax" },
  { taxonomy: "us-gaap", concept: "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest", about: "pretax income" },
  { taxonomy: "us-gaap", concept: "PaymentsForRepurchaseOfCommonStock", about: "buybacks (cash paid)" },
  { taxonomy: "us-gaap", concept: "PaymentsOfDividends", about: "dividends paid" },
  { taxonomy: "us-gaap", concept: "PaymentsOfDividendsCommonStock", about: "dividends paid, common" },
  { taxonomy: "us-gaap", concept: "ResearchAndDevelopmentExpense", about: "R&D" },
  { taxonomy: "us-gaap", concept: "NetCashProvidedByUsedInOperatingActivities", about: "operating cash flow" },
  { taxonomy: "us-gaap", concept: "PaymentsToAcquirePropertyPlantAndEquipment", about: "capital spending" },
  { taxonomy: "us-gaap", concept: "CashAndCashEquivalentsAtCarryingValue", about: "cash" },
  { taxonomy: "us-gaap", concept: "WeightedAverageNumberOfDilutedSharesOutstanding", about: "diluted shares (weighted)" },
  { taxonomy: "dei", concept: "EntityCommonStockSharesOutstanding", about: "shares outstanding on the cover" },
  { taxonomy: "ifrs-full", concept: "ProfitLossAttributableToOwnersOfParent", about: "net income to the company's shareholders (IFRS)" },
  { taxonomy: "ifrs-full", concept: "ProfitLoss", about: "net income including partners' shares (IFRS)" },
  { taxonomy: "ifrs-full", concept: "Revenue", about: "revenue (IFRS)" },
  { taxonomy: "ifrs-full", concept: "EquityAttributableToOwnersOfParent", about: "the company's own shareholders' equity (IFRS)" },
  { taxonomy: "ifrs-full", concept: "Equity", about: "total equity (IFRS)" },
  { taxonomy: "ifrs-full", concept: "NoncurrentPortionOfNoncurrentBorrowings", about: "long-term borrowings, noncurrent (IFRS)" },
  { taxonomy: "ifrs-full", concept: "LongtermBorrowings", about: "long-term borrowings (IFRS)" },
  { taxonomy: "ifrs-full", concept: "PaymentsToAcquireOrRedeemEntitysShares", about: "buybacks (IFRS)" },
  { taxonomy: "ifrs-full", concept: "DividendsPaidClassifiedAsFinancingActivities", about: "dividends paid (IFRS)" },
  { taxonomy: "ifrs-full", concept: "ResearchAndDevelopmentExpense", about: "R&D (IFRS)" },
];

/** The 25 names of the strict long-term list the workbook researches. */
export const WORKBOOK_TICKERS = ["FTNT", "IDXX", "IBKR", "NVDA", "UI", "MANH", "MEDP", "LRCX", "ASML", "QCOM", "CF", "TPL", "AMAT", "RACE", "CTAS", "MSFT", "DECK", "QLYS", "FAST", "MLI", "TSM", "GOOGL", "ANET", "MPWR", "PG"];

export interface Fact { start?: string; end: string; val: number; accn: string; fy?: number; fp?: string; form: string; filed: string; frame?: string }
export interface FactRow { ticker: string; cik: string; taxonomy: string; concept: string; about: string; unit: string; fy: number | null; fp: string; form: string; start: string; end: string; val: number; filed: string; accn: string; frame: string; url: string }

const ANNUAL = /^(10-K|10-K\/A|20-F|20-F\/A|40-F|40-F\/A)$/;

/** Pure: the facts of one company as rows; annual forms only unless `quarters`, newest period first, the latest filing of each value. */
export function factRows(ticker: string, cik: string, facts: Record<string, Record<string, { units?: Record<string, Fact[]> }>>, quarters = false, fromYear = 2015): FactRow[] {
  const out: FactRow[] = [];
  const num = cik.replace(/^0+/, "");
  for (const c of CHECK_CONCEPTS) {
    const units = facts[c.taxonomy]?.[c.concept]?.units ?? {};
    for (const [unit, list] of Object.entries(units)) {
      // One row per period and form: a value repeated in later filings (as the prior-year column) keeps its latest filing.
      const best = new Map<string, Fact>();
      for (const f of list) {
        if (!quarters && !ANNUAL.test(f.form)) continue;
        if (quarters && !ANNUAL.test(f.form) && !/^10-Q/.test(f.form) && !/^6-K/.test(f.form)) continue;
        if (Number(f.end.slice(0, 4)) < fromYear) continue;
        const k = `${f.start ?? ""}|${f.end}|${ANNUAL.test(f.form) ? "A" : "Q"}`;
        const was = best.get(k);
        if (!was || f.filed > was.filed) best.set(k, f);
      }
      for (const f of best.values()) {
        const acc = f.accn.replace(/-/g, "");
        out.push({ ticker, cik, taxonomy: c.taxonomy, concept: c.concept, about: c.about, unit, fy: f.fy ?? null, fp: f.fp ?? "", form: f.form, start: f.start ?? "", end: f.end, val: f.val, filed: f.filed, accn: f.accn, frame: f.frame ?? "", url: `https://www.sec.gov/Archives/edgar/data/${num}/${acc}/` });
      }
    }
  }
  return out.sort((a, b) => a.concept.localeCompare(b.concept) || b.end.localeCompare(a.end) || (a.start < b.start ? 1 : -1));
}

/** Read the facts of each ticker (one SEC request each, at the app's SEC rate). */
export async function secCheck(tickers: string[], env: NodeJS.ProcessEnv = process.env, quarters = false, fetchImpl: typeof fetch = fetch, deadline = Infinity): Promise<{ rows: FactRow[]; notes: string[] }> {
  const ua = env.SEC_USER_AGENT?.trim();
  if (!ua) return { rows: [], notes: ["SEC_USER_AGENT is not set: the SEC refuses requests that do not name the tool and a contact"] };
  const { cikFor } = await import("../sources/edgar");
  const { secFactsByCik } = await import("../sources/fmp");
  const headers = { "user-agent": ua, "accept-encoding": "gzip, deflate" };
  const rows: FactRow[] = [], notes: string[] = [];
  for (const t of tickers) {
    if (Date.now() > deadline) { notes.push(`${t}: not read (out of time; ask for fewer tickers)`); continue; }
    const cik = await cikFor(t, headers, fetchImpl).catch(() => null);
    if (!cik) { notes.push(`${t}: not in the SEC's ticker list`); continue; }
    const facts = await secFactsByCik(cik, env, fetchImpl);
    if (facts === "no-company" || !facts) { notes.push(`${t}: no XBRL facts returned (CIK ${cik})`); continue; }
    // The full SEC fact carries accn, fy, fp and filed; the shared reader types only the fields it uses.
    const mine = factRows(t, cik, facts as unknown as Parameters<typeof factRows>[2], quarters);
    if (!mine.length) notes.push(`${t}: none of the listed concepts reported (CIK ${cik})`);
    rows.push(...mine);
    await new Promise((r) => setTimeout(r, 150));
  }
  return { rows, notes };
}
