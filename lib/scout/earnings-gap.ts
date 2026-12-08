/**
 * How many days after a card's entry its stock's next earnings report fell (or falls): shown on every card, in the
 * exports and as a Scoreboard filter, so trades entered just before a report can be told apart. A measurement from
 * the earnings calendar, never written by the AI and never a rule: entering before a report is allowed.
 * Report dates come from the SEC (8-K item 2.02 dates on file), the earnings desk's history, and each stock's
 * current next-report date (confirmed or estimated, as the calendar gives it).
 */
import { query as q } from "../db";

export interface ReportDate { date: string; basis: string }
export interface EarningsGap { report: string | null; basis: string | null; days: number | null; beforeLimit: boolean | null }

const day = (d: string) => Date.parse(`${d}T12:00:00Z`);

/** Pure: the first report on or after `from` (the entry day; a report that day counts as 0 days), and whether it falls on or before `limit`. */
export function earningsGap(reports: ReportDate[], from: string | null, limit: string | null): EarningsGap {
  if (!from) return { report: null, basis: null, days: null, beforeLimit: null };
  const next = reports.filter((r) => r.date >= from).sort((a, b) => a.date.localeCompare(b.date))[0];
  if (!next) return { report: null, basis: null, days: null, beforeLimit: null };
  return { report: next.date, basis: next.basis, days: Math.round((day(next.date) - day(from)) / 86400_000), beforeLimit: limit ? next.date <= limit : null };
}

/** Pure: the Scoreboard band for a gap. */
export function gapBand(g: EarningsGap): string {
  if (g.days === null) return "none known";
  if (g.days <= 2) return "0-2";
  if (g.days <= 7) return "3-7";
  if (g.days <= 30) return "8-30";
  return "31+";
}

/** Pure: the line a card shows. */
export function gapLine(g: EarningsGap, entered: boolean): string {
  if (g.days === null) return "No earnings report on file after the entry";
  const when = g.days === 0 ? `on the ${entered ? "entry" : "card's"} day` : `${g.days} day${g.days === 1 ? "" : "s"} after the ${entered ? "entry" : "card was written"}`;
  return `Earnings report ${g.report} (${g.basis}): ${when}${g.beforeLimit === null ? "" : g.beforeLimit ? ", inside the trade's time limit" : ", after the trade's time limit"}`;
}

/** Every report date on file for these stocks, from all three sources (SEC filings and history are "reported"). */
export async function reportDatesFor(symbols: string[]): Promise<Map<string, ReportDate[]>> {
  const out = new Map<string, ReportDate[]>();
  if (!symbols.length) return out;
  const rows = await q(`SELECT symbol, date::text AS d, 'reported' AS basis FROM earnings_dates WHERE symbol = ANY($1::text[])
    UNION SELECT symbol, report_date::text, 'reported' FROM earnings_history WHERE symbol = ANY($1::text[])
    UNION SELECT symbol, last_earnings::text, 'reported' FROM symbol_info WHERE symbol = ANY($1::text[]) AND last_earnings IS NOT NULL
    UNION SELECT symbol, next_earnings::text, coalesce(next_basis, 'expected') FROM symbol_info WHERE symbol = ANY($1::text[]) AND next_earnings IS NOT NULL`, [symbols]).catch(() => []);
  for (const r of rows) {
    const list = out.get(String(r.symbol)) ?? [];
    const d = String(r.d).slice(0, 10);
    // The same date from two sources: "reported" wins over an estimate.
    const i = list.findIndex((x) => x.date === d);
    if (i < 0) list.push({ date: d, basis: String(r.basis) }); else if (r.basis === "reported") list[i] = { date: d, basis: "reported" };
    out.set(String(r.symbol), list);
  }
  return out;
}

/** Words that make a catalyst the earnings report itself. */
const EARNINGS_WORDS = /\b(earnings|quarterly (results|report)|q[1-4] (results|report|earnings)|results? (call|release|report)|reports? (results|earnings)|guidance|fiscal (quarter|year) results|eps)\b/i;

/**
 * Pure: was the card an earnings play? Yes when its catalyst date falls within 3 days of the report. With no date,
 * yes when the catalyst names the report (earnings, quarterly results, guidance): guidance already out on another
 * day is not the coming report. Read from the card's own catalyst, never asked of the AI. Null when there is no
 * report to compare with.
 */
export function earningsPlay(catalyst: { what?: string; date?: string } | null | undefined, report: string | null): boolean | null {
  if (!report) return null;
  const d = catalyst?.date && /^\d{4}-\d{2}-\d{2}$/.test(catalyst.date) ? catalyst.date : null;
  if (d) return Math.abs(day(d) - day(report)) <= 3 * 86400_000;
  return !!catalyst?.what && EARNINGS_WORDS.test(catalyst.what);
}

export const GAP_BANDS = [["0-2", "0–2 days"], ["3-7", "3–7 days"], ["8-30", "8–30 days"], ["31+", "over 30 days"], ["none known", "no report on file"]] as const;

export interface DrawdownRow { band: string; label: string; play: "yes" | "no"; cards: number; avgWorstPct: number | null; bigLosers: number; avgHeldPct: number | null }

/**
 * Pure: worst drop and result by days from the card to its next report, earnings plays and not apart. Worst drop is
 * the never-exit study's max loss (the worst close against the call since entry); a "big loser" fell 10% or more.
 */
export function earningsDrawdownTable(rows: Array<{ days: number | null; play: boolean | null; worstPct: number | null; heldPct: number | null }>): DrawdownRow[] {
  const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);
  const out: DrawdownRow[] = [];
  for (const [band, label] of GAP_BANDS) for (const play of ["no", "yes"] as const) {
    if (band === "none known" && play === "yes") continue;
    const inRow = rows.filter((r) => gapBand({ report: null, basis: null, days: r.days, beforeLimit: null }) === band && (band === "none known" || (play === "yes") === (r.play === true)));
    const worst = inRow.flatMap((r) => (r.worstPct === null ? [] : [r.worstPct]));
    out.push({ band, label, play, cards: inRow.length, avgWorstPct: avg(worst), bigLosers: worst.filter((w) => w <= -10).length, avgHeldPct: avg(inRow.flatMap((r) => (r.heldPct === null ? [] : [r.heldPct]))) });
  }
  return out;
}
