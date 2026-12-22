/**
 * How the scout's calls become positions (the Book page). Ideas and positions are kept apart: every scored call
 * stays an idea on the Scoreboard; the book is what one account could actually hold, one net position per symbol.
 * Paper only: the book is computed from the paper tracks, and real fills go in their own ledger (live accounts).
 * Changing a number here changes every past position (the book is recomputed, not stored); say so in the commit.
 */
export const BOOK = {
  /** The paper account every scored call is offered to. */
  account: "Paper book",
  startValue: 100_000,
  startDate: "2026-11-13",
  /** Each new position aims at this share of the account's value at entry (start value plus closed P&L so far): 1% = $1,000 at the start, the Scoreboard's stake; whole shares, rounded to the nearest, at least one. */
  positionPct: 0.01,
  /**
   * Gross exposure limit, longs plus shorts as a share of the account (1.5 = 150%): a call that would take the book past
   * it is turned away ("no room under the gross cap"). From 23 Dec 2026 (Vadim): with no cap the book reached 4.86x gross
   * and 2x net long, so its result said more about leverage than skill. ?cap=none on the Book page shows it uncapped.
   */
  grossCap: 1.5 as number | null,
  /** Book filters, all off: the most new positions opened per entry day (null: no limit). */
  maxNewPerDay: null as number | null,
  /** The card score that ranks the day's calls under a daily cut: rank | materiality | confidence | novelty | breadth | lateness (least late first). null: card order. */
  rankBy: null as "rank" | "materiality" | "confidence" | "novelty" | "breadth" | "lateness" | null,
  /** Sources the book takes or leaves out, matched (any part, any case) against each call's desk, origin tag ("Insider buy"), source label and inbox bot. null: all. */
  include: null as string[] | null,
  exclude: null as string[] | null,
  /** Calls entered under this price stay ideas only: no position (spreads, borrow and halts make paper fills unreal there). */
  minPrice: 5,
  /**
   * One net position per symbol. "first_holds": while a position is open, a later call the same way joins it (no
   * new money) and a call the other way is logged as a conflict and not traded; the position ends with its own call.
   */
  conflict: "first_holds" as const,
} as const;
