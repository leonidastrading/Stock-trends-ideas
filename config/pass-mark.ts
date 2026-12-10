/**
 * The pass mark: what the frozen batch has to show before anything is called an edge. Fixed on 10 Dec 2026, at Vadim's
 * instruction ("do all 5"), when no card under the freeze had a result. It judges results and shapes no card, so it is
 * not part of the rules hash; tests/what-if.test.ts fails if a figure moves. Do not move it after looking.
 */
export const PASS_MARK = {
  setOn: "2026-12-10",
  /** A call is judged on its close this many calendar days after its entry (the last session on or before that day). */
  days: 30,
  /** A group says nothing below this many judged calls. */
  minCards: 100,
  /** A group passes when this share of its calls made money... */
  winPct: 60,
  /** ...or when its calls beat SPY by this much on average (percentage points, counted with the call's direction). */
  overSpyPct: 3,
  /** The groups judged, named in advance. Six groups: one passing by luck alone is possible, so a pass means look closer. */
  groups: ["All calls", "Longs", "Shorts", "Promoted", "Late", "Top 5 of the day"],
} as const;
