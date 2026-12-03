/** Loads everything the Book page shows: the paper book, the exit checks and the live accounts. Server only. */
import { toEt } from "@/lib/time";
import { bookDays, callMeasures, type Book, type BookDay, type BookRules, type CallMeasures } from "./book";
import { summarize, type ExitCheck, type ExitSummary } from "./exit-checks";
import { netPositions, slippageBps, type NetPosition } from "./fills";
import type { Marks, TradeRow } from "./equity";
import { loadLedger, type BookSettings } from "./ledger";
import * as store from "./store";

export interface BookPage {
  book: Book; rules: BookRules; resized: boolean; measures: { all: CallMeasures; closed: CallMeasures }; days: BookDay[];
  /** The account value at each close next to the same start money held in SPY from the first entry (the equity curve). */
  curve: Array<{ date: string; value: number; spy: number | null; open: number }>;
  /** Every position as a row for the Scoreboard's trade table, and the closes to redraw the curve for any subset. */
  trades: TradeRow[]; marks: Marks; checks: ExitCheck[]; summary: ExitSummary; today: string;
  accounts: store.LiveAccount[]; fills: Array<store.Fill & { slippageBps: number | null; paperEntry: number | null }>; live: NetPosition[];
}

/** `settings`: re-run the book over the same calls (size, cap, start value, daily cut, ranking, sources); config/book.ts when empty. */
export async function loadBook(settings: BookSettings = {}): Promise<BookPage> {
  const today = toEt(new Date()).date;
  // The book and the exit checks come from the call ledger, the same one the exports and the Scoreboard read.
  const [{ book, calls, rules, checks, rows }, accounts, fills, tracks] = await Promise.all([loadLedger(settings), store.liveAccounts().catch(() => []), store.allFills().catch(() => []), store.allTracks()]);
  const trackById = new Map(tracks.map((t) => [t.cardId, t]));

  // Live: real fills only, marked at the latest stored close; slippage against the paper entry of the card a fill follows.
  const syms = [...new Set(fills.map((f) => f.symbol))];
  const lastClose = new Map<string, number>();
  if (syms.length) {
    const bars = await store.loadBars(syms, toEt(new Date(Date.now() - 14 * 86400_000)).date, today);
    for (const b of bars.sort((a, b) => a.date.localeCompare(b.date))) lastClose.set(b.symbol, b.c);
  }
  const withSlip = fills.map((f) => {
    const t = f.cardId !== null ? trackById.get(f.cardId) : undefined;
    const paper = t?.entryPrice ?? null;
    return { ...f, paperEntry: paper, slippageBps: paper && (f.side === "buy" || f.side === "short") ? slippageBps(f.side, f.price, paper) : null };
  });
  // The book day by day, at each session's close (SPY's sessions), from the first entry.
  const first = book.positions.map((p) => p.entryDate).sort()[0];
  let days: BookDay[] = [];
  const marks: Marks = { sessions: [], closes: {}, spy: [] };
  if (first) {
    const syms = [...new Set(book.positions.map((p) => p.symbol))];
    const bars = await store.loadBars([...syms, "SPY"], first, today);
    const closes = new Map<string, Map<string, number>>();
    for (const b of bars) { if (!closes.has(b.symbol)) closes.set(b.symbol, new Map()); closes.get(b.symbol)!.set(b.date, b.c); }
    const sessions = [...(closes.get("SPY")?.keys() ?? [])].sort();
    days = bookDays(book, sessions, closes);
    marks.sessions = sessions;
    for (const sym of syms) marks.closes[sym] = sessions.map((d) => closes.get(sym)?.get(d) ?? null);
    marks.spy = sessions.map((d) => closes.get("SPY")?.get(d) ?? null);
  }
  const trades: TradeRow[] = book.positions.map((p) => {
    const r = rows.get(p.cardId), e = r ? toEt(new Date(r.cardAt)) : null;
    return {
      cardId: p.cardId, title: r?.title ?? "", cardAt: r?.cardAt ?? "", cardAtEt: e ? `${e.date} ${e.hhmm} ET` : "", desk: p.player, source: r?.source ?? "", symbol: p.symbol, direction: p.direction,
      entryDate: p.entryDate, entryPrice: p.entryPrice, entryTimeEt: r?.entryTimeEt ?? undefined, entryBasis: r?.entryBasis ?? undefined, daysToEarnings: r?.daysToEarnings ?? null, earningsReport: r?.earningsReport ?? null, earningsPlay: r?.earningsPlay ?? null, entryPriceToday: p.entryPriceToday, shares: p.shares, sharesToday: p.sharesToday, dollars: p.dollars,
      exitDate: p.exitDate, exitPrice: r?.exitPrice ?? null, exitReason: r?.exitReason ?? null, dueDate: r?.dueDate ?? null, closed: p.closed, ret: p.ret, pnl: p.pnl, pnlVsSpy: p.pnlVsSpy, note: p.note,
    };
  });
  const spy0 = marks.spy.find((x) => x !== null) ?? null;
  const curve = days.map((d, i) => ({ date: d.date, value: d.value, open: d.open, spy: spy0 && marks.spy[i] ? Math.round(book.start * (marks.spy[i]! / spy0) * 100) / 100 : null }));
  const resized = Object.values(settings).some((v) => v !== undefined);
  return { book, rules, resized, measures: { all: callMeasures(calls), closed: callMeasures(calls.filter((c) => c.closed)) }, days, curve, trades, marks, checks, summary: summarize(checks), today, accounts, fills: withSlip, live: netPositions(fills, lastClose) };
}
