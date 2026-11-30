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
  /** Each new position: this share of the account's value at entry (start value plus closed P&L so far). 1% = $1,000 at the start, the Scoreboard's stake. */
  positionPct: 0.01,
  /** No new position once longs plus shorts (at cost) would pass this share of the account's value. */
  grossCap: 1.0,
  /** Calls entered under this price stay ideas only: no position (spreads, borrow and halts make paper fills unreal there). */
  minPrice: 5,
  /**
   * One net position per symbol. "first_holds": while a position is open, a later call the same way joins it (no
   * new money) and a call the other way is logged as a conflict and not traded; the position ends with its own call.
   */
  conflict: "first_holds" as const,
} as const;
