/** Loads everything the Book page shows: the paper book, the exit checks and the live accounts. Server only. */
import { toEt } from "@/lib/time";
import type { Book } from "./book";
import { summarize, type ExitCheck, type ExitSummary } from "./exit-checks";
import { netPositions, slippageBps, type NetPosition } from "./fills";
import { loadLedger } from "./ledger";
import * as store from "./store";

export interface BookPage {
  book: Book; checks: ExitCheck[]; summary: ExitSummary; today: string;
  accounts: store.LiveAccount[]; fills: Array<store.Fill & { slippageBps: number | null; paperEntry: number | null }>; live: NetPosition[];
}

export async function loadBook(): Promise<BookPage> {
  const today = toEt(new Date()).date;
  // The book and the exit checks come from the call ledger, the same one the exports and the Scoreboard read.
  const [{ book, checks }, accounts, fills, tracks] = await Promise.all([loadLedger(), store.liveAccounts().catch(() => []), store.allFills().catch(() => []), store.allTracks()]);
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
  return { book, checks, summary: summarize(checks), today, accounts, fills: withSlip, live: netPositions(fills, lastClose) };
}
