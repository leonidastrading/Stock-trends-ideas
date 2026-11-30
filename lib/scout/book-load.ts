/** Loads everything the Book page shows: the paper book, the exit checks and the live accounts. Server only. */
import { toEt } from "@/lib/time";
import { bookDays, callMeasures, type Book, type BookDay, type BookRules, type CallMeasures } from "./book";
import { summarize, type ExitCheck, type ExitSummary } from "./exit-checks";
import { netPositions, slippageBps, type NetPosition } from "./fills";
import { loadLedger, type BookSettings } from "./ledger";
import * as store from "./store";

export interface BookPage {
  book: Book; rules: BookRules; resized: boolean; measures: { all: CallMeasures; closed: CallMeasures }; days: BookDay[];
  /** The account value at each close next to the same start money held in SPY from the first entry (the equity curve). */
  curve: Array<{ date: string; value: number; spy: number | null; open: number }>; checks: ExitCheck[]; summary: ExitSummary; today: string;
  accounts: store.LiveAccount[]; fills: Array<store.Fill & { slippageBps: number | null; paperEntry: number | null }>; live: NetPosition[];
}

/** `settings`: re-run the book over the same calls (size, cap, start value, daily cut, ranking, sources); config/book.ts when empty. */
export async function loadBook(settings: BookSettings = {}): Promise<BookPage> {
  const today = toEt(new Date()).date;
  // The book and the exit checks come from the call ledger, the same one the exports and the Scoreboard read.
  const [{ book, calls, rules, checks }, accounts, fills, tracks] = await Promise.all([loadLedger(settings), store.liveAccounts().catch(() => []), store.allFills().catch(() => []), store.allTracks()]);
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
  if (first) {
    const syms = [...new Set(book.positions.map((p) => p.symbol))];
    const bars = await store.loadBars([...syms, "SPY"], first, today);
    const closes = new Map<string, Map<string, number>>();
    for (const b of bars) { if (!closes.has(b.symbol)) closes.set(b.symbol, new Map()); closes.get(b.symbol)!.set(b.date, b.c); }
    const sessions = [...(closes.get("SPY")?.keys() ?? [])].sort();
    days = bookDays(book, sessions, closes);
  }
  const spy = new Map(days.length ? [...(await store.loadBars(["SPY"], days[0].date, today))].map((b) => [b.date, b.c] as const) : []);
  const spy0 = days.length ? spy.get(days[0].date) : undefined;
  const curve = days.map((d) => ({ date: d.date, value: d.value, open: d.open, spy: spy0 && spy.get(d.date) ? Math.round(book.start * (spy.get(d.date)! / spy0) * 100) / 100 : null }));
  const resized = Object.values(settings).some((v) => v !== undefined);
  return { book, rules, resized, measures: { all: callMeasures(calls), closed: callMeasures(calls.filter((c) => c.closed)) }, days, curve, checks, summary: summarize(checks), today, accounts, fills: withSlip, live: netPositions(fills, lastClose) };
}
