/**
 * The call ledger: one row per card that has a price (a paper track, or a shadow entry for a held-back card), with
 * everything the exports report, decided in one place so the cards file, the calls file, the Scoreboard and the Book
 * cannot disagree:
 * - scored or not, and why (lib/scout/scored.ts): one result per story, leaderboard only, a result to score;
 * - the market-adjusted result: excess return against the sector fund and against SPY, and the points on $1,000;
 * - the book (config/book.ts): paper mode, account, account value at entry, size, shares, and whether the call
 *   became a position, joined one, was a conflict, was under the minimum price or found no room;
 * - the exit rule, due date and any exit problem (lib/scout/exit-checks.ts);
 * - the version, and whether it is the frozen one (config/freeze.ts).
 * Server only.
 */
import { BOOK } from "@/config/book";
import { toEt } from "@/lib/time";
import { buildBook, type Book, type BookCall, type BookRules } from "./book";
import { conflictCards, repeatCards } from "./dedupe";
import { checkExit, type ExitCheck } from "./exit-checks";
import { frozenVersion } from "./freeze";
import { loadIdeas } from "./ideas-load";
import { PLAYER_LABEL, playerOf, playerTerm, storiesOf, toRound, type Round } from "./scoreboard";
import { botOf } from "./card-files";
import { entryTimeOf } from "./live-entry";
import { originLink } from "./origin-tag";
import { notScoredBecause, roundStatus } from "./scored";
import * as store from "./store";

export interface LedgerRow {
  cardId: number; player: string; board: string; mode: "paper"; symbol: string; direction: "long" | "short"; cardDate: string | null;
  /** When the card was first published (ISO), its title, and the channel it came from (the origin tag, e.g. "Insider buy"). */
  cardAt: string; title: string; source: string; exitPrice: number | null;
  /** When and how it entered (lib/scout/live-entry.ts entryTimeOf), and a live entry's bid, ask and trade age. */
  entryTime: string | null; entryTimeEt: string | null; entryBasis: string | null; entryBid: number | null; entryAsk: number | null; entryTradeAgeS: number | null;
  /** Whose quote entryBid/entryAsk are (Schwab, or IEX's own book), Schwab's last trade, and the whole market's quote at that minute. */
  /** The next earnings report on or after the entry (or the card, before it enters): its date, days after, and whether it falls inside the time limit. */
  earningsReport: string | null; earningsBasis: string | null; daysToEarnings: number | null; daysEntryToEarnings: number | null; earningsInsideLimit: boolean | null; earningsPlay: boolean | null;
  entryQuoteSource: string | null; entryBrokerLast: number | null; entryNbboBid: number | null; entryNbboAsk: number | null; borrowDetail: string | null;
  entryDate: string | null; entryPrice: number | null; exitDate: string | null; exitReason: string | null; closed: boolean;
  scored: boolean; notScoredBecause: string | null; storyOf: number | null;
  ret: number | null; sectorRet: number | null; spyRet: number | null; excessVsSector: number | null; excessVsSpy: number | null; pointsVsSector: number | null; pointsVsSpy: number | null;
  account: string; accountValueAtEntry: number | null; positionDollars: number | null; shares: number | null; sharesToday: number | null; entryPriceToday: number | null; positionPnl: number | null; positionPnlVsSpy: number | null; positionPnlVsSector: number | null; borrow: string | null;
  bookStatus: string; heldBy: number | null;
  exitRule: string | null; dueDate: string | null; daysLeft: number | null; exitProblems: string;
  versionId: number; rules: string;
}

export interface Ledger { rows: Map<number, LedgerRow>; rounds: Round[]; book: Book; calls: BookCall[]; rules: BookRules; checks: ExitCheck[]; frozen: { versionId: number; frozenAt: string } | null }

const r4 = (x: number | null | undefined) => (x === null || x === undefined ? null : Math.round(x * 10000) / 10000);

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
/** The card scores the book can rank by. */
export function scoresOf(c: store.StoredCard): BookCall["scores"] {
  const k = c.card?.scores as Partial<Record<string, number>> | undefined;
  return { rank: num(c.rankScore), materiality: num(k?.materiality), confidence: num(c.card?.confidence), novelty: num(k?.novelty), breadth: num(k?.breadth_of_evidence), lateness: num(k?.lateness) };
}
/** Every name a call's source goes by, for the book's include and exclude lists: the desk, the origin tag ("Insider buy"), the source label and the idea term (an inbox bot's name). */
export function sourcesOf(c: store.StoredCard, cand: store.Candidate | undefined, file?: store.CardFile): string[] {
  const o = originLink(c.origin, cand?.term, cand?.observation, cand ? { label: cand.sourceLabel ?? null, url: cand.sourceUrl ?? null } : null);
  return [PLAYER_LABEL[playerOf(c.origin, cand?.term)], o.tag, cand?.sourceLabel ?? "", cand?.term ?? "", file?.label ?? "", file?.filePath ? botOf(file.filePath) : ""].filter((x) => x);
}

/** Pure: the story each scorable round belongs to (its first card). */
export function storyFirstOf(rounds: Round[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const s of storiesOf(rounds)) for (const id of s.cardIds) out.set(id, s.first.cardId);
  return out;
}

export type BookSettings = Partial<Pick<BookRules, "positionPct" | "grossCap" | "startValue" | "maxNewPerDay" | "rankBy" | "include" | "exclude">>;

/** `settings`: the book's size, cap and filters to use instead of config/book.ts (re-running the book over the same calls; never a rule). */
export async function loadLedger(settings: BookSettings = {}): Promise<Ledger> {
  const today = toEt(new Date()).date;
  const [cards, tracks, candidates, calibrated, entries, frozen] = await Promise.all([
    store.allCards(), store.allTracks(), store.candidatesSince(3650), store.calibratedVersionIds(), store.callEntries().catch(() => [] as store.CallEntry[]), frozenVersion(),
  ]);
  const fileOf = new Map((await store.allCardFiles().catch(() => [] as store.CardFile[])).map((f) => [f.cardId, f]));
  const termByCard = new Map(candidates.filter((c) => c.cardId).map((c) => [c.cardId!, playerTerm(c)]));
  const candOf = new Map(candidates.filter((c) => c.cardId).map((c) => [c.cardId!, c]));
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const trackOf = new Map(tracks.map((t) => [t.cardId, t]));
  const entryOf = new Map(entries.map((e) => [e.cardId, e]));
  const ideas = await loadIdeas(cards, tracks);
  const rounds = ideas.map((i) => {
    const c = cardById.get(i.cardId)!;
    return toRound(i, playerOf(c.origin, termByCard.get(c.id)), typeof c.card.confidence === "number" ? c.card.confidence : null, calibrated.has(c.versionId), { versionId: c.versionId, term: termByCard.get(c.id) });
  });
  const status = roundStatus(rounds, (xs) => storyFirstOf(xs as Round[]));
  const roundOf = new Map(rounds.map((r) => [r.cardId, r]));

  // The book takes exactly the scored calls, in entry order.
  const calls: BookCall[] = rounds.filter((r) => status.get(r.cardId)?.scored).map((r) => {
    const t = trackOf.get(r.cardId) as store.Track & { entryPriceRaw?: number | null };
    return { cardId: r.cardId, player: PLAYER_LABEL[r.player], symbol: r.symbol, direction: r.direction, entryDate: r.entryDate, entryPrice: t?.entryPriceRaw ?? t?.entryPrice ?? 0, splitFactor: t?.splitFactor ?? 1,
      exitDate: r.exitDate, closed: r.closed, ret: r.ret, excessSpy: r.excess, excessSector: r.excessSector, borrow: t?.borrow ?? null,
      scores: scoresOf(cardById.get(r.cardId)!), sources: sourcesOf(cardById.get(r.cardId)!, candOf.get(r.cardId), fileOf.get(r.cardId)) };
  });
  const rules: BookRules = { ...BOOK, ...settings };
  const book = buildBook(calls, rules);
  const position = new Map(book.positions.map((p) => [p.cardId, p]));
  const skip = new Map(book.skips.map((s) => [s.cardId, s]));

  const lastSession = (await store.lastBarDate("SPY")) ?? today;
  const checks = tracks.filter((t) => cardById.has(t.cardId) && !t.excluded).map((t) => {
    const c = cardById.get(t.cardId)!;
    return checkExit({ cardId: t.cardId, symbol: t.symbol, direction: t.direction, cardDate: t.cardDate, timeLimitDays: c.timeLimitDays, catalystDate: c.catalystDate, deadlineDate: t.deadlineDate, entryDate: t.entryDate, exitDate: t.exitDate, exitReason: t.exitReason }, today, lastSession);
  });
  const checkOf = new Map(checks.map((c) => [c.cardId, c]));
  const repeats = repeatCards(cards, termByCard, tracks), conflicts = conflictCards(cards, tracks);

  const reportDates = await import("./earnings-gap").then(({ reportDatesFor }) => reportDatesFor([...new Set(cards.map((c) => c.primaryTicker))])).catch(() => new Map());
  const { earningsGap, earningsPlay } = await import("./earnings-gap");
  const rows = new Map<number, LedgerRow>();
  for (const c of cards) {
    const t = trackOf.get(c.id), e = entryOf.get(c.id), r = roundOf.get(c.id);
    if (!t && !e) continue;
    const st = r ? status.get(c.id)! : null;
    const why = st ? st.reason : (notScoredBecause({ status: c.status, hasTrack: !!t, entered: !!t?.entryDate, excluded: !!t?.excluded, priceUnverified: !!t?.priceCheck, repeatOf: repeats.get(c.id) ?? null, conflictWith: conflicts.get(c.id) ?? null }) ?? "no result yet (no price since entry)");
    const p = position.get(c.id), s = skip.get(c.id), x = checkOf.get(c.id);
    const bookStatus = p ? `${p.closed ? "position, closed" : "position, open"}${p.note ? ` (${p.note})` : ""}` : s ? `not traded: ${s.reason}` : st?.scored ? "not traded" : "not offered to the book (not scored)";
    // Frozen: the frozen version's cards written from the moment of the freeze (the same version's earlier cards ran
    // under the rules' start dates, not the freeze, and are kept apart).
    const rules = frozen ? (c.versionId === frozen.versionId ? (c.createdAt >= frozen.frozenAt ? `frozen version v${frozen.versionId}` : `frozen version v${frozen.versionId}, written before the freeze`) : c.createdAt >= frozen.frozenAt ? "trial (a version after the freeze)" : "before the freeze (another version)") : "no freeze recorded yet";
    rows.set(c.id, {
      cardId: c.id, player: PLAYER_LABEL[playerOf(c.origin, termByCard.get(c.id))], cardAt: c.createdAt, title: c.title, exitPrice: t?.exitPrice ?? null,
      ...(() => { const w = entryTimeOf({ entryDate: t?.entryDate ?? e?.entryDate ?? null, entryAt: t?.entryAt, entryBasis: t?.entryBasis, cardAt: c.createdAt });
        return { entryTime: w?.at ?? null, entryTimeEt: w?.label ?? null, entryBasis: w ? (t ? w.basis : `${w.basis} (untracked card: ${e?.basis ?? "shadow entry"})`) : null, entryBid: t?.entryBid ?? null, entryAsk: t?.entryAsk ?? null, entryTradeAgeS: t?.entryTradeAgeS ?? null,
          ...(() => {
            // Counted from the card's creation (the main number), and from the entry beside it.
            const dates = reportDates.get(t?.symbol ?? e?.symbol ?? c.primaryTicker) ?? [];
            const g = earningsGap(dates, toEt(new Date(c.createdAt)).date, t?.deadlineDate ?? null);
            const ge = earningsGap(dates, t?.entryDate ?? e?.entryDate ?? null, t?.deadlineDate ?? null);
            return { earningsReport: g.report, earningsBasis: g.basis, daysToEarnings: g.days, daysEntryToEarnings: ge.days, earningsInsideLimit: g.beforeLimit, earningsPlay: earningsPlay(c.card.catalyst, g.report) };
          })(),
          entryQuoteSource: t?.entryQuoteSource ?? null, entryBrokerLast: t?.entryBrokerLast ?? null, entryNbboBid: t?.entryNbboBid ?? null, entryNbboAsk: t?.entryNbboAsk ?? null, borrowDetail: t?.borrowDetail ?? null }; })(),
      source: (() => { const k = candOf.get(c.id); return originLink(c.origin, k?.term, k?.observation, k ? { label: k.sourceLabel ?? null, url: k.sourceUrl ?? null } : null).tag; })(), board: r?.study ? `study only: ${r.study}` : r ? "leaderboard" : "not scored", mode: "paper",
      symbol: t?.symbol ?? e?.symbol ?? c.primaryTicker, direction: t?.direction ?? e?.direction ?? c.direction, cardDate: t?.cardDate ?? null,
      entryDate: t?.entryDate ?? e?.entryDate ?? null, entryPrice: t?.entryPrice ?? e?.entryPrice ?? null, exitDate: t?.exitDate ?? null, exitReason: t?.exitReason ?? null, closed: !!t?.exitDate,
      scored: !!st?.scored, notScoredBecause: st?.scored ? null : why, storyOf: st?.storyOf ?? null,
      ret: r4(r?.ret), sectorRet: r4(r?.sectorRet), spyRet: r4(r?.spyRet), excessVsSector: r4(r?.excessSector), excessVsSpy: r4(r?.excess), pointsVsSector: r?.sectorPoints ?? null, pointsVsSpy: r?.points ?? null,
      account: BOOK.account, accountValueAtEntry: p?.accountValueAtEntry ?? null, positionDollars: p?.dollars ?? null, shares: p?.shares ?? null, sharesToday: p ? p.sharesToday : null, entryPriceToday: p ? p.entryPriceToday : t?.entryPrice ?? null,
      positionPnl: p?.pnl ?? null, positionPnlVsSpy: p?.pnlVsSpy ?? null, positionPnlVsSector: p?.pnlVsSector ?? null, borrow: t?.direction === "short" ? t?.borrow ?? "not recorded (before 26 Nov 2026)" : null,
      bookStatus, heldBy: s?.heldBy ?? null,
      exitRule: x?.rule ?? null, dueDate: t?.deadlineDate ?? null, daysLeft: x?.daysLeft ?? null, exitProblems: x?.problems.join("; ") ?? "",
      versionId: c.versionId, rules,
    });
  }
  return { rows, rounds, book, calls, rules, checks, frozen };
}

/** The ledger's columns, in order, for the CSV exports. */
export const LEDGER_COLUMNS: Array<[string, (r: LedgerRow) => unknown]> = [
  ["next_earnings_report", (r) => r.earningsReport ?? ""], ["days_card_to_earnings", (r) => r.daysToEarnings], ["days_entry_to_earnings", (r) => r.daysEntryToEarnings], ["earnings_play", (r) => (r.earningsPlay === null ? "" : r.earningsPlay)], ["earnings_inside_time_limit", (r) => (r.earningsInsideLimit === null ? "" : r.earningsInsideLimit)], ["earnings_date_basis", (r) => r.earningsBasis ?? ""],
  ["entry_time", (r) => r.entryTimeEt ?? ""], ["entry_time_utc", (r) => r.entryTime ?? ""], ["entry_basis", (r) => r.entryBasis ?? ""], ["entry_bid", (r) => r.entryBid], ["entry_ask", (r) => r.entryAsk], ["entry_quote_source", (r) => r.entryQuoteSource ?? ""], ["entry_trade_age_s", (r) => r.entryTradeAgeS], ["entry_broker_last", (r) => r.entryBrokerLast], ["entry_market_bid", (r) => r.entryNbboBid], ["entry_market_ask", (r) => r.entryNbboAsk],
  ["scored", (r) => r.scored], ["not_scored_because", (r) => r.notScoredBecause ?? ""], ["story_of_card", (r) => r.storyOf ?? ""],
  ["mode", (r) => r.mode], ["account", (r) => r.account], ["account_value_at_entry", (r) => r.accountValueAtEntry], ["position_dollars", (r) => r.positionDollars], ["shares", (r) => r.shares], ["shares_after_splits", (r) => r.sharesToday], ["entry_price_after_splits", (r) => r.entryPriceToday], ["position_pnl", (r) => r.positionPnl], ["position_pnl_vs_spy", (r) => r.positionPnlVsSpy], ["position_pnl_vs_sector", (r) => r.positionPnlVsSector], ["borrow_at_entry", (r) => r.borrow ?? ""], ["borrow_source", (r) => r.borrowDetail ?? ""],
  ["book_status", (r) => r.bookStatus], ["held_by_card", (r) => r.heldBy ?? ""],
  ["return", (r) => r.ret], ["sector_fund_return", (r) => r.sectorRet], ["spy_return", (r) => r.spyRet], ["excess_vs_sector", (r) => r.excessVsSector], ["excess_vs_spy", (r) => r.excessVsSpy], ["points_vs_sector", (r) => r.pointsVsSector], ["points_vs_spy", (r) => r.pointsVsSpy],
  ["exit_rule", (r) => r.exitRule ?? ""], ["due_date", (r) => r.dueDate ?? ""], ["days_left", (r) => r.daysLeft], ["exit_problems", (r) => r.exitProblems],
  ["version", (r) => r.versionId], ["rules", (r) => r.rules],
];
