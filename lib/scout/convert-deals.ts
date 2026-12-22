/**
 * Variable-price financing study: a company that sells a convertible note (or an equity line) priced off its lowest
 * recent price is shorted at the next open and bought back at the close 20 sessions later. Deals come from SEC
 * full-text search of 8-K and 6-K filings for the variable-price wording; prices from Alpaca's whole-market daily bars.
 * Paper only, before costs and borrow; no cards, no AI calls, never scored.
 */
import type { DailyBar, MarketData } from "../alpaca";
import { query as q } from "../db";
import { getJson } from "../http";
import { relayRoute } from "../sources/edgar";
import { addDays, toEt } from "../time";
import { companyKey } from "./tickers";

export const DEALS = {
  holdDays: 20,
  // Also measured: the same short closed after 5, 10 and 30 sessions.
  marks: [5, 10, 30] as const,
  // Costs as in the backtest: 1% slippage round trip and 15% a year borrow (252 sessions).
  slippagePct: 1,
  borrowPctYear: 15,
  backfillMonths: 24,
  forms: "8-K,6-K",
  // The variable-price wording: the price is set off the lowest recent price (convertible notes and equity lines).
  phrases: [
    '"lowest daily VWAP"',
    '"lowest VWAP" "conversion price"',
    '"lowest daily volume weighted average price"',
    '"lowest volume weighted average price" "conversion price"',
    '"lowest trading price" "conversion price"',
    '"lowest closing price" "convertible note"',
    '"variable conversion price"',
  ],
};

export interface DealHit { adsh: string; cik: string; symbol: string; company: string; form: string; filed: string; url: string; phrase: string }

type Fts = { hits: { total: { value: number }; hits: Array<{ _id: string; _source: { ciks?: string[]; display_names?: string[]; file_date?: string; form?: string; adsh?: string } }> } };

/** Pure: one search page's filings with a US ticker. */
export function parseHits(json: Fts, phrase: string): DealHit[] {
  return (json.hits?.hits ?? []).flatMap((h) => {
    const s = h._source, name = s.display_names?.[0] ?? "";
    const m = /^(.*?)\s+\(([^)]*)\)\s+\(CIK/.exec(name);
    const symbol = m?.[2].split(/,\s*/)[0]?.trim().toUpperCase();
    const cik = s.ciks?.[0], adsh = s.adsh ?? h._id.split(":")[0], file = h._id.split(":")[1];
    if (!m || !symbol || !/^[A-Z][A-Z.]{0,5}$/.test(symbol) || !cik || !adsh || !s.file_date) return [];
    return [{ adsh, cik, symbol, company: m[1].trim(), form: s.form ?? "", filed: s.file_date, url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${adsh.replace(/-/g, "")}/${file ?? ""}`, phrase }];
  });
}

export interface DealResult { entryDate: string; entry: number; exitDate: string | null; exit: number | null; retPct: number | null; best: number; worst: number; last: number; lastDate: string; days: number; ret5: number | null; ret10: number | null; ret30: number | null; advUsd: number | null }

/**
 * Pure: a short from the first open after the filing day, out at the close of its 20th session (the entry day is the
 * first); best and worst from daily lows and highs, signed (a short gains when the stock falls). Null before the entry.
 */
export function dealResult(bars: Array<Pick<DailyBar, "date" | "o" | "h" | "l" | "c" | "v">>, filed: string, hold = DEALS.holdDays): DealResult | null {
  const sorted = bars.filter((b) => b.o > 0 && b.c > 0).sort((a, b) => a.date.localeCompare(b.date));
  const all = sorted.filter((b) => b.date > filed).slice(0, Math.max(hold, ...DEALS.marks));
  const w = all.slice(0, hold);
  if (!w.length) return null;
  const entry = w[0].o, last = w.at(-1)!;
  const r = (p: number) => Math.round((1 - p / entry) * 10000) / 100;
  const at = (n: number) => (all.length >= n ? r(all[n - 1].c) : null);
  // Dollar volume a day over the 20 sessions before the filing (as traded: close × volume).
  const before = sorted.filter((b) => b.date <= filed).slice(-20);
  const done = w.length === hold;
  return { entryDate: w[0].date, entry, exitDate: done ? last.date : null, exit: done ? last.c : null, retPct: done ? r(last.c) : null, best: r(Math.min(...w.map((b) => b.l))), worst: r(Math.max(...w.map((b) => b.h))), last: last.c, lastDate: last.date, days: w.length,
    ret5: at(5), ret10: at(10), ret30: at(30), advUsd: before.length ? Math.round(before.reduce((s, b) => s + b.c * (b.v ?? 0), 0) / before.length) : null };
}

/** Pure: a short's result after slippage and borrow for `days` sessions. */
export const afterCosts = (retPct: number, days: number) => retPct - DEALS.slippagePct - (DEALS.borrowPctYear * days) / 252;

/** SEC full-text search: through the relay when one is set up, else directly with the declared User-Agent. */
async function fts(phrase: string, start: string, end: string, from: number, env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): Promise<Fts> {
  const target = `https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(phrase)}&forms=${DEALS.forms}&dateRange=custom&startdt=${start}&enddt=${end}&from=${from}`;
  const r = relayRoute(env);
  if (r) return getJson<Fts>(r.url(target), { headers: r.headers, minIntervalMs: 150, timeoutMs: 20_000, fetchImpl });
  return getJson<Fts>(target, { headers: { "user-agent": env.SEC_USER_AGENT?.trim() || "TrendScout research contact@example.com" }, minIntervalMs: 150, timeoutMs: 20_000, fetchImpl });
}

/** Every deal filed in [start, end], stored (one per company within 5 days: the first filing). Returns how many were new. */
export async function scanDeals(start: string, end: string, env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): Promise<number> {
  const hits: DealHit[] = [];
  for (const phrase of DEALS.phrases) {
    for (let from = 0; from < 2000; from += 100) {
      const page = await fts(phrase, start, end, from, env, fetchImpl);
      hits.push(...parseHits(page, phrase));
      if ((page.hits?.hits?.length ?? 0) < 100) break;
    }
  }
  let added = 0;
  const seen = new Set<string>();
  for (const h of hits.sort((a, b) => a.filed.localeCompare(b.filed) || a.adsh.localeCompare(b.adsh))) {
    if (seen.has(h.adsh)) continue;
    seen.add(h.adsh);
    const r = await q(
      `INSERT INTO convert_deals (adsh, cik, symbol, company, form, filed, url, phrase)
       SELECT $1, $2, $3, $4, $5, $6::date, $7, $8
       WHERE NOT EXISTS (SELECT 1 FROM convert_deals WHERE cik = $2 AND adsh <> $1 AND filed BETWEEN $6::date - 5 AND $6::date + 5)
       ON CONFLICT (adsh) DO NOTHING RETURNING adsh`,
      [h.adsh, h.cik, h.symbol, h.company.slice(0, 200), h.form, h.filed, h.url, h.phrase],
    );
    added += r.length;
  }
  return added;
}

/** Entries, tracking and exits for open deals, 50 at a time from the oldest, until the deadline. */
export async function measureDeals(data: MarketData, now: Date, deadline: number): Promise<{ measured: number; closed: number; noPrices: number }> {
  const today = toEt(now).date;
  const open = await q(`SELECT adsh, symbol, filed::text AS filed, entry_raw FROM convert_deals WHERE (exit_date IS NULL OR ret30 IS NULL) AND note IS NULL AND filed < $1 ORDER BY filed`, [today]);
  let measured = 0, closed = 0, noPrices = 0;
  for (let i = 0; i < open.length && Date.now() < deadline; i += 50) {
    const batch = open.slice(i, i + 50);
    const syms = [...new Set(batch.map((r) => String(r.symbol)))];
    const from = addDays(String(batch[0].filed), -35), to = [addDays(String(batch.at(-1)!.filed), 60), today].sort()[0];
    // Split-adjusted for the return (a reverse split inside the hold is no "gain"); as traded for the price level.
    const [adj, raw] = await Promise.all([
      data.getDailyBars(syms, from, to, { feed: "sip", adjustment: "split" }).catch(() => null),
      data.getDailyBars(syms, from, to, { feed: "sip", adjustment: "raw" }).catch(() => null),
    ]);
    if (!adj) continue;
    for (const row of batch) {
      const sym = String(row.symbol), filed = String(row.filed);
      const res = dealResult(adj.filter((b) => b.symbol === sym), filed);
      if (!res) {
        if (filed < addDays(today, -10)) { await q(`UPDATE convert_deals SET note = $2 WHERE adsh = $1`, [row.adsh, "no prices after the filing (delisted, renamed or not on Alpaca)"]); noPrices++; }
        continue;
      }
      const entryRaw = row.entry_raw ?? raw?.find((b) => b.symbol === sym && b.date === res.entryDate)?.o ?? null;
      const advRaw = (() => { const b = (raw ?? []).filter((x) => x.symbol === sym && x.date <= filed).slice(-20); return b.length ? Math.round(b.reduce((s, x) => s + x.c * (x.v ?? 0), 0) / b.length) : res.advUsd; })();
      await q(`UPDATE convert_deals SET entry_date = $2, entry_price = $3, entry_raw = $4, exit_date = $5, exit_price = $6, ret_pct = $7, best_pct = $8, worst_pct = $9, last_price = $10, last_date = $11, ret5 = $12, ret10 = $13, ret30 = $14, adv_usd = $15 WHERE adsh = $1`,
        [row.adsh, res.entryDate, res.entry, entryRaw, res.exitDate, res.exit, res.retPct, res.best, res.worst, res.last, res.lastDate, res.ret5, res.ret10, res.ret30, advRaw]);
      measured++;
      if (res.exitDate) closed++;
    }
  }
  return { measured, closed, noPrices };
}

/** The job: the last ten days' filings every run, one older month of the two-year backfill, then prices. */
export async function runConvertDeals(deps: { data: MarketData | null; env: NodeJS.ProcessEnv; now: Date; fetchImpl?: typeof fetch }, deadline = Date.now() + 240_000): Promise<string> {
  const today = toEt(deps.now).date;
  const out: string[] = [];
  try {
    out.push(`${await scanDeals(addDays(today, -10), today, deps.env, deps.fetchImpl)} new in 10 days`);
    const done = new Set((await q(`SELECT month FROM convert_deal_scans`)).map((r) => String(r.month)));
    // Calendar months, newest first; the month in progress is covered by the ten-day scan.
    const [y, m] = today.split("-").map(Number);
    for (let k = 1; k <= DEALS.backfillMonths && Date.now() < deadline - 120_000; k++) {
      const d = new Date(Date.UTC(y, m - 1 - k, 1));
      const key = d.toISOString().slice(0, 7);
      if (done.has(key)) continue;
      const start = `${key}-01`, end = addDays(new Date(Date.UTC(y, m - k, 1)).toISOString().slice(0, 10), -1);
      out.push(`${await scanDeals(start, end, deps.env, deps.fetchImpl)} new in ${key}`);
      await q(`INSERT INTO convert_deal_scans (month) VALUES ($1) ON CONFLICT DO NOTHING`, [key]);
      break;
    }
  } catch (err) {
    out.push(`search failed: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`);
  }
  if (deps.data) {
    const m = await measureDeals(deps.data, deps.now, deadline);
    out.push(`${m.measured} priced, ${m.closed} closed${m.noPrices ? `, ${m.noPrices} with no prices` : ""}`);
  } else out.push("prices waiting for market data (Alpaca keys)");
  return `convertible deals: ${out.join("; ")}`;
}

export interface DealRow { cik: string; ret5: number | null; ret10: number | null; ret30: number | null; advUsd: number | null; adsh: string; symbol: string; company: string; form: string; filed: string; url: string; phrase: string; entryDate: string | null; entry: number | null; entryRaw: number | null; exitDate: string | null; exit: number | null; retPct: number | null; best: number | null; worst: number | null; last: number | null; lastDate: string | null; note: string | null }

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const day = (v: unknown) => (v === null || v === undefined ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10));

export async function dealRows(): Promise<DealRow[]> {
  return (await q(`SELECT * FROM convert_deals ORDER BY filed DESC, symbol`)).map((r) => ({
    cik: String(r.cik), ret5: num(r.ret5), ret10: num(r.ret10), ret30: num(r.ret30), advUsd: num(r.adv_usd), adsh: String(r.adsh), symbol: String(r.symbol), company: String(r.company ?? ""), form: String(r.form ?? ""), filed: day(r.filed)!, url: String(r.url), phrase: String(r.phrase ?? ""),
    entryDate: day(r.entry_date), entry: num(r.entry_price), entryRaw: num(r.entry_raw), exitDate: day(r.exit_date), exit: num(r.exit_price), retPct: num(r.ret_pct),
    best: num(r.best_pct), worst: num(r.worst_pct), last: num(r.last_price), lastDate: day(r.last_date), note: (r.note as string) ?? null,
  }));
}

/** Pure: count, mean, median, share right and the mean best and worst, for the closed deals. */
export function dealStats(rows: DealRow[], pick: (r: DealRow) => number | null = (r) => r.retPct): { n: number; mean: number | null; median: number | null; right: number | null; best: number | null; worst: number | null } {
  const c = rows.filter((r) => pick(r) !== null);
  const r = c.map((x) => pick(x)!).sort((a, b) => a - b);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  return { n: r.length, mean: avg(r), median: r.length ? (r.length % 2 ? r[(r.length - 1) / 2] : (r[r.length / 2 - 1] + r[r.length / 2]) / 2) : null, right: r.length ? r.filter((x) => x > 0).length / r.length : null, best: avg(c.flatMap((x) => (x.best === null ? [] : [x.best]))), worst: avg(c.flatMap((x) => (x.worst === null ? [] : [x.worst]))) };
}

/** The company's latest variable-price financing filed within `days` (any share class), for the long gate (card.ts TOXIC_LONG). */
export async function recentDeal(symbol: string, now: Date, days = 60): Promise<{ filed: string; form: string; url: string } | null> {
  const key = companyKey(symbol);
  const since = addDays(toEt(now).date, -days);
  const rows = await q(`SELECT symbol, filed::text AS filed, form, url FROM convert_deals WHERE filed >= $1 ORDER BY filed DESC`, [since]);
  const r = rows.find((x) => companyKey(String(x.symbol)) === key);
  return r ? { filed: String(r.filed).slice(0, 10), form: String(r.form), url: String(r.url) } : null;
}
