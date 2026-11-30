/** Loads everything the Book page shows: the paper book, the exit checks and the live accounts. Server only. */
import { BOOK } from "@/config/book";
import { toEt } from "@/lib/time";
import { buildBook, type Book, type BookCall } from "./book";
import { checkExit, summarize, type ExitCheck, type ExitSummary } from "./exit-checks";
import { netPositions, slippageBps, type NetPosition } from "./fills";
import { loadIdeas } from "./ideas-load";
import { PLAYER_LABEL, playerOf, toRound } from "./scoreboard";
import * as store from "./store";

export interface BookPage {
  book: Book; checks: ExitCheck[]; summary: ExitSummary; today: string;
  accounts: store.LiveAccount[]; fills: Array<store.Fill & { slippageBps: number | null; paperEntry: number | null }>; live: NetPosition[];
}

export async function loadBook(): Promise<BookPage> {
  const today = toEt(new Date()).date;
  const [cards, tracks, candidates, accounts, fills] = await Promise.all([store.allCards(), store.allTracks(), store.candidatesSince(3650), store.liveAccounts().catch(() => []), store.allFills().catch(() => [])]);
  const termByCard = new Map(candidates.filter((c) => c.cardId).map((c) => [c.cardId!, c.term]));
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const trackById = new Map(tracks.map((t) => [t.cardId, t]));

  // The book takes exactly the scored calls on the leaderboard (lib/scout/scored.ts), in entry order.
  const ideas = await loadIdeas(cards, tracks);
  const calls: BookCall[] = [];
  for (const i of ideas) {
    const c = cardById.get(i.cardId)!, t = trackById.get(i.cardId)!;
    const r = toRound(i, playerOf(c.origin, termByCard.get(c.id)), null, false, { versionId: c.versionId, term: termByCard.get(c.id) });
    if (r.study) continue;
    calls.push({ cardId: i.cardId, player: PLAYER_LABEL[r.player], symbol: i.symbol, direction: i.direction, entryDate: i.entryDate, entryPrice: (t as store.Track & { entryPriceRaw?: number | null }).entryPriceRaw ?? t.entryPrice ?? 0, exitDate: i.exitDate, closed: i.closed, ret: i.ret });
  }
  const book = buildBook(calls, BOOK);

  // Exit checks on every tracked call (scored or not: a call that should have closed is a fault either way).
  const lastSession = (await store.lastBarDate("SPY")) ?? today;
  const checks = tracks.filter((t) => cardById.has(t.cardId) && !t.excluded).map((t) => {
    const c = cardById.get(t.cardId)!;
    return checkExit({ cardId: t.cardId, symbol: t.symbol, direction: t.direction, cardDate: t.cardDate, timeLimitDays: c.timeLimitDays, catalystDate: c.catalystDate, deadlineDate: t.deadlineDate, entryDate: t.entryDate, exitDate: t.exitDate, exitReason: t.exitReason }, today, lastSession);
  });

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
