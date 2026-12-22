/**
 * Desk marks (Vadim, 21 Dec 2026: "Some desks can't be scored yet"): every entry of the analyst-change list and the
 * drift list, and every insider buy and Congress buy from the open after it was filed (when it became public), marked
 * at the close 5, 10, 20 and 60 sessions later against SPY over the same sessions. Split-adjusted whole-market daily
 * bars. A study only: no cards, no book, never part of the scout's scores; the desks' own exits are unchanged.
 */
import type { DailyBar, MarketData } from "../alpaca";
import { query as q } from "../db";
import { addDays, toEt } from "../time";

export const MARKS = [5, 10, 20, 60] as const;
export type Desk = "upgrades" | "drift" | "insider" | "congress";
export const DESK_LABEL: Record<Desk, string> = { upgrades: "Analyst upgrades (long)", drift: "Down drift (short)", insider: "Insider buys (long)", congress: "Congress buys (long)" };

export interface MarkInput { desk: Desk; key: string; symbol: string; side: "long" | "short"; from: string; entry?: { date: string; price: number } | null }
export interface MarkRow { desk: Desk; key: string; symbol: string; side: "long" | "short"; entryDate: string | null; entryPrice: number | null; ret: Array<number | null>; spy: Array<number | null>; note: string | null }

const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Pure: the marks of one entry: from the given entry, or else the open of the first session after `from` (the filing
 * date), the signed return at the close of the 5th, 10th, 20th and 60th session (the entry day is the first), and
 * SPY's return over the same sessions (open to close). Null where that session has not closed yet.
 */
export function marksOf(i: MarkInput, bars: Array<Pick<DailyBar, "date" | "o" | "c">>, spy: Array<Pick<DailyBar, "date" | "o" | "c">>): { entryDate: string; entryPrice: number; ret: Array<number | null>; spy: Array<number | null> } | null {
  const sorted = bars.filter((b) => b.o > 0 && b.c > 0).sort((a, b) => a.date.localeCompare(b.date));
  const start = i.entry ? sorted.findIndex((b) => b.date >= i.entry!.date) : sorted.findIndex((b) => b.date > i.from);
  if (start < 0) return null;
  const entryDate = sorted[start].date, entryPrice = i.entry?.price ?? sorted[start].o;
  const sign = i.side === "long" ? 1 : -1;
  const spyAt = new Map(spy.map((b) => [b.date, b]));
  const spyIn = spyAt.get(entryDate)?.o ?? null;
  const ret = MARKS.map((n) => { const b = sorted[start + n - 1]; return b ? r2(sign * (b.c / entryPrice - 1) * 100) : null; });
  const spyRet = MARKS.map((n) => { const b = sorted[start + n - 1]; const s = b ? spyAt.get(b.date) : undefined; return s && spyIn ? r2((s.c / spyIn - 1) * 100) : null; });
  return { entryDate, entryPrice, ret, spy: spyRet };
}

/** Every desk's entries not yet fully marked. */
async function inputs(): Promise<MarkInput[]> {
  const d = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
  const [up, dr, ib, cg] = await Promise.all([
    q(`SELECT symbol, day, entry_date, entry_price FROM upgrade_list WHERE entry_date IS NOT NULL`),
    q(`SELECT symbol, event_date, entry_date, entry_price FROM drift_list WHERE entry_date IS NOT NULL`),
    q(`SELECT accession, symbol, filed FROM insider_buys WHERE symbol IS NOT NULL AND symbol <> ''`),
    q(`SELECT doc_id, ord, symbol, filed FROM congress_trades WHERE tx = 'buy' AND symbol IS NOT NULL AND symbol <> '' AND asset_type = 'stock'`),
  ]);
  return [
    ...up.map((r) => ({ desk: "upgrades" as const, key: `${r.symbol}|${d(r.day)}`, symbol: String(r.symbol), side: "long" as const, from: d(r.day), entry: { date: d(r.entry_date), price: Number(r.entry_price) } })),
    ...dr.map((r) => ({ desk: "drift" as const, key: `${r.symbol}|${d(r.event_date)}`, symbol: String(r.symbol), side: "short" as const, from: d(r.event_date), entry: { date: d(r.entry_date), price: Number(r.entry_price) } })),
    ...ib.map((r) => ({ desk: "insider" as const, key: String(r.accession), symbol: String(r.symbol).toUpperCase(), side: "long" as const, from: d(r.filed) })),
    ...cg.map((r) => ({ desk: "congress" as const, key: `${r.doc_id}|${r.ord}`, symbol: String(r.symbol).toUpperCase(), side: "long" as const, from: d(r.filed) })),
  ].filter((i) => /^[A-Z][A-Z.]{0,5}$/.test(i.symbol));
}

/** The job: mark what is due, 100 symbols a batch, until the deadline. Rows complete at 60 sessions are left alone. */
export async function runDeskMarks(data: MarketData | null, now: Date, deadline = Date.now() + 240_000): Promise<string> {
  if (!data) return "desk marks: waiting for market data (Alpaca keys)";
  const today = toEt(now).date;
  const done = new Set((await q(`SELECT desk, key FROM desk_marks WHERE ret_60 IS NOT NULL OR note IS NOT NULL`)).map((r) => `${r.desk}|${r.key}`));
  const todo = (await inputs()).filter((i) => !done.has(`${i.desk}|${i.key}`) && i.from < today).sort((a, b) => a.from.localeCompare(b.from));
  if (!todo.length) return "desk marks: nothing due";
  let marked = 0;
  // In date windows, so one bars call covers many entries.
  for (let i = 0; i < todo.length && Date.now() < deadline; i += 100) {
    const batch = todo.slice(i, i + 100);
    const from = batch[0].entry?.date ?? batch[0].from, to = [addDays(batch.at(-1)!.from, 100), today].sort()[0];
    const syms = [...new Set([...batch.map((b) => b.symbol), "SPY"])];
    const bars = await data.getDailyBars(syms, from, to, { feed: "sip" }).catch(() => null);
    if (!bars) continue;
    const spy = bars.filter((b) => b.symbol === "SPY");
    for (const b of batch) {
      const m = marksOf(b, bars.filter((x) => x.symbol === b.symbol), spy);
      const note = !m && b.from < addDays(today, -10) ? "no prices after the filing (delisted, renamed or not on the market data)" : null;
      if (!m && !note) continue;
      await q(`INSERT INTO desk_marks (desk, key, symbol, side, entry_date, entry_price, ret_5, ret_10, ret_20, ret_60, spy_5, spy_10, spy_20, spy_60, note, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())
        ON CONFLICT (desk, key) DO UPDATE SET entry_date = $5, entry_price = $6, ret_5 = $7, ret_10 = $8, ret_20 = $9, ret_60 = $10, spy_5 = $11, spy_10 = $12, spy_20 = $13, spy_60 = $14, note = $15, updated_at = now()`,
        [b.desk, b.key, b.symbol, b.side, m?.entryDate ?? null, m?.entryPrice ?? null, ...(m?.ret ?? [null, null, null, null]), ...(m?.spy ?? [null, null, null, null]), note]);
      marked++;
    }
  }
  return `desk marks: ${marked} marked, ${Math.max(0, todo.length - marked)} left`;
}

export async function deskMarks(): Promise<MarkRow[]> {
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return (await q(`SELECT * FROM desk_marks`)).map((r) => ({
    desk: r.desk as Desk, key: String(r.key), symbol: String(r.symbol), side: r.side as "long" | "short",
    entryDate: r.entry_date ? (r.entry_date instanceof Date ? r.entry_date.toISOString() : String(r.entry_date)).slice(0, 10) : null, entryPrice: n(r.entry_price),
    ret: [n(r.ret_5), n(r.ret_10), n(r.ret_20), n(r.ret_60)], spy: [n(r.spy_5), n(r.spy_10), n(r.spy_20), n(r.spy_60)], note: (r.note as string) ?? null,
  }));
}

/** Pure: per desk and mark: count, mean return, mean against SPY (signed the trade's way), and the share that beat SPY. */
export function markStats(rows: MarkRow[]): Array<{ desk: Desk; n: number; byMark: Array<{ n: number; mean: number | null; vsSpy: number | null; beat: number | null }> }> {
  const desks = [...new Set(rows.map((r) => r.desk))];
  return desks.map((desk) => {
    const rs = rows.filter((r) => r.desk === desk && r.entryDate);
    return { desk, n: rs.length, byMark: MARKS.map((_, k) => {
      const xs = rs.filter((r) => r.ret[k] !== null && r.spy[k] !== null);
      const ex = xs.map((r) => r.ret[k]! - (r.side === "long" ? 1 : -1) * r.spy[k]!);
      const avg = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
      return { n: xs.length, mean: avg(xs.map((r) => r.ret[k]!)), vsSpy: avg(ex), beat: xs.length ? ex.filter((x) => x > 0).length / xs.length : null };
    }) };
  });
}
