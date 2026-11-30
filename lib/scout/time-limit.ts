/** The time limit cap (part of the frozen rules, in the version spec): from TIME_LIMIT_CAP_SINCE (card date, ET) a paper trade runs at most TIME_LIMIT_CAP_DAYS from its entry; a card whose own limit is shorter keeps it. Positions opened before keep the limits they started with. */
export const TIME_LIMIT_CAP_DAYS = 30;
export const TIME_LIMIT_CAP_SINCE = "2026-12-01";

/** Pure: the days a card's paper trade runs from its entry: its own time limit, capped from TIME_LIMIT_CAP_SINCE. */
export function tradeDays(cardDate: string, timeLimitDays: number): number {
  return cardDate >= TIME_LIMIT_CAP_SINCE ? Math.min(timeLimitDays, TIME_LIMIT_CAP_DAYS) : timeLimitDays;
}
