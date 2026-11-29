import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { secCheck, WORKBOOK_TICKERS } from "@/lib/scout/sec-check";
import { csvCell } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * CSV of the companies' own reported figures from their SEC filings (XBRL company facts), for checking research claims.
 * /api/export/sec-facts?tickers=CF,MPWR&quarters=1 — default: the 25 workbook names, annual forms (10-K, 20-F, 40-F).
 */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const u = new URL(request.url);
  const asked = (u.searchParams.get("tickers") ?? "").split(/[,\s]+/).map((t) => t.trim().toUpperCase()).filter((t) => /^[A-Z][A-Z.\-]{0,6}$/.test(t));
  const tickers = (asked.length ? asked : WORKBOOK_TICKERS).slice(0, 40);
  const { rows, notes } = await secCheck(tickers, process.env, u.searchParams.get("quarters") === "1", fetch, Date.now() + 270_000);
  const head = ["ticker", "cik", "taxonomy", "concept", "about", "unit", "fiscal_year", "fiscal_period", "form", "period_start", "period_end", "value", "filed", "accession", "frame", "filing_url"];
  const lines = rows.map((r) => [r.ticker, r.cik, r.taxonomy, r.concept, r.about, r.unit, r.fy, r.fp, r.form, r.start, r.end, r.val, r.filed, r.accn, r.frame, r.url].map(csvCell).join(","));
  const tail = notes.map((n) => ["#note", n].map(csvCell).join(","));
  return new NextResponse([head.join(","), ...lines, ...tail].join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="sec-facts-${tickers.length === WORKBOOK_TICKERS.length && !asked.length ? "workbook-25" : tickers.join("-").slice(0, 60)}.csv"` } });
}
