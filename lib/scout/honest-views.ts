/**
 * The Scoreboard's plain checks on its own numbers (Vadim, 7 Dec 2026, from the Berkshire letters). Display only:
 * nothing here changes a score. The same calls are shown after an estimate of what trading them would cost, without
 * their five best calls, split into longs and shorts, and split by whether the market rose or fell over each call
 * (stocks rise most years, so a long starts with a head start and a short starts behind), and earnings bets (the
 * company's report is the card's catalyst) apart from the rest.
 */
import { splitMarked, STAKE, type MarkedRow, type Round } from "./scoreboard";

/**
 * The cost estimate, in % of the position. Round trip: the bid-ask spread recorded at a live entry (else 0.10%), paid
 * once across entry and exit, plus 0.10% for commissions and slippage. Shorts also pay to borrow the shares, by the
 * broker's reading at entry: easy 0.5% a year, hard or not shortable 10%, not read 3%.
 */
export const COSTS = { slippagePct: 0.1, defaultSpreadPct: 0.1, borrowYearPct: { easy: 0.5, hard: 10, "not shortable": 10, unknown: 3 } } as const;

export interface TradeCosts { entryBid?: number | null; entryAsk?: number | null; borrow?: "easy" | "hard" | "not shortable" | null }

const days = (a: string, b: string) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 86400_000));

/** Pure: a call's estimated cost, % of the position. */
export function costPct(r: Pick<Round, "direction" | "entryDate" | "exitDate">, t: TradeCosts | undefined, today: string): number {
  const bid = t?.entryBid ?? null, ask = t?.entryAsk ?? null;
  const spread = bid && ask && ask > bid ? ((ask - bid) / ((ask + bid) / 2)) * 100 : COSTS.defaultSpreadPct;
  const borrow = r.direction === "short" ? (COSTS.borrowYearPct[t?.borrow ?? "unknown"] * days(r.entryDate, r.exitDate ?? today)) / 365 : 0;
  return Math.round((spread + COSTS.slippagePct + borrow) * 1000) / 1000;
}

/** Pure: the checks, each a row of the same shape as the Scoreboard's other tables (points on its stake, against SPY). */
export function honestViews(rounds: Round[], costsOf: (cardId: number) => TradeCosts | undefined, today: string, earningsBet: (cardId: number) => boolean | null = () => null): Array<MarkedRow & { note: string }> {
  const scored = rounds.filter((r) => r.points !== null);
  const costed = scored.map((r) => ({ ...r, points: Math.round(r.points! - (costPct(r, costsOf(r.cardId), today) / 100) * STAKE) }));
  const best5 = new Set(scored.slice().sort((a, b) => b.points! - a.points!).slice(0, 5).map((r) => r.cardId));
  const groups: Array<[string, Round[], string]> = [
    ["All calls", scored, "as scored, before costs"],
    ["All calls after estimated costs", costed, `spread at entry (else ${COSTS.defaultSpreadPct}%) + ${COSTS.slippagePct}% slippage; shorts also pay borrow`],
    ["Without the 5 best calls", scored.filter((r) => !best5.has(r.cardId)), "does the record rest on a few big winners?"],
    ["Longs", scored.filter((r) => r.direction === "long"), ""],
    ["Shorts", scored.filter((r) => r.direction === "short"), ""],
    ["The market rose over the call", scored.filter((r) => r.spyRet !== null && r.spyRet > 0), "SPY up from entry to exit (or the latest close)"],
    ["The market fell over the call", scored.filter((r) => r.spyRet !== null && r.spyRet <= 0), "SPY flat or down"],
    ["Earnings bets", scored.filter((r) => earningsBet(r.cardId) === true), "the company's report is the card's catalyst"],
    ["Not earnings bets", scored.filter((r) => earningsBet(r.cardId) === false), "a report on file, but not the catalyst"],
  ];
  return groups.flatMap(([key, rs, note]) => splitMarked(rs, () => key, [key]).map((row) => ({ ...row, note })));
}
