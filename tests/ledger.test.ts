import { describe, expect, it } from "vitest";
import { storyFirstOf } from "../lib/scout/ledger";
import { roundStatus } from "../lib/scout/scored";
import type { Round } from "../lib/scout/scoreboard";

const round = (o: Partial<Round> & { cardId: number }): Round => ({ player: "scout_trend", symbol: "AAA", direction: "long", entryDate: "2026-11-16", points: 10, sectorPoints: 8, study: null, closed: false, exitDate: null, ...o } as Round);

describe("one verdict on what is scored, shared by both exports", () => {
  const rounds = [
    round({ cardId: 1 }),
    round({ cardId: 2, entryDate: "2026-11-20" }),                      // same story as #1: a repeat
    round({ cardId: 3, entryDate: "2026-12-05" }),                      // past the story window: its own story
    round({ cardId: 4, symbol: "BBB", points: null, sectorPoints: null }), // no price since entry yet
    round({ cardId: 5, symbol: "CCC", study: "options desk, study only" }),
  ];
  const st = roundStatus(rounds, (xs) => storyFirstOf(xs as Round[]));
  it("scores the first call of each story only", () => {
    expect([...st.entries()].filter(([, v]) => v.scored).map(([k]) => k)).toEqual([1, 3]);
  });
  it("gives every other round its reason", () => {
    expect(st.get(2)).toMatchObject({ scored: false, storyOf: 1 });
    expect(st.get(2)!.reason).toMatch(/repeat of card #1/);
    expect(st.get(4)!.reason).toBe("no result yet (no price since entry)");
    expect(st.get(5)!.reason).toMatch(/^study only/);
  });
});

import { droppedRepeatCounts } from "../lib/scout/scored";

describe("repeats the loader leaves out are counted like the calls file", () => {
  it("counts entered, verified repeats by desk, side and board", () => {
    const cards = [
      { id: 10, status: "promoted", direction: "long" as const },
      { id: 11, status: "promoted", direction: "long" as const },   // repeat of 10, entered: counts
      { id: 12, status: "promoted", direction: "long" as const },   // repeat of 10, not entered yet: not counted
      { id: 13, status: "late", direction: "short" as const },      // repeat of 9, excluded track: not counted
    ];
    const trackOf = new Map([
      [10, { entryDate: "2026-11-16", direction: "long" as const }],
      [11, { entryDate: "2026-11-18", direction: "long" as const }],
      [12, { entryDate: null, direction: "long" as const }],
      [13, { entryDate: "2026-11-18", excluded: "wrong security", direction: "short" as const }],
    ]);
    const repeats = new Map([[11, 10], [12, 10], [13, 9]]);
    const out = droppedRepeatCounts(cards, trackOf, repeats, () => ({ player: "inbox_bot", board: "leaderboard" }));
    expect([...out.entries()]).toEqual([["inbox_bot|long|leaderboard", 1]]);
  });
});
