import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PASS_MARK } from "@/config/pass-mark";
import { setQuerierForTests } from "@/lib/db";
import * as store from "@/lib/scout/store";
import { bothSides, dayRanks, factOf, loadCallFacts, markRow, markRows, oncePerStock, oppositePairs, pairLine, pairsByDesk, pairsByRank, whatIfRow, type CallFact } from "@/lib/scout/what-if";
import { sampleCard } from "./card.test";

const row = { cardId: 1, symbol: "ABC", direction: "long" as const, cardDate: "2026-12-01", entryDate: "2026-12-01", entry: 100, spyEntry: 500, lastClose: 104, spyLast: 505, hitOpen: null as number | null, markClose: null as number | null, spyMark: null as number | null };
const fact = (over: Partial<CallFact>): CallFact => ({ cardId: 1, symbol: "ABC", direction: "long", cardDate: "2026-12-01", entryDate: "2026-12-01", hold: 0, spy: 0, target: null, atMark: null, spyAtMark: null, ...over });

describe("what-if reports (pure)", () => {
  it("the pass mark is the one fixed on 10 Dec 2026", () => {
    expect(PASS_MARK).toEqual({ setOn: "2026-12-10", days: 30, minCards: 100, winPct: 60, overSpyPct: 3, groups: ["All calls", "Longs", "Shorts", "Promoted", "Late", "Top 5 of the day"] });
  });

  it("fills a target at the target, or at the open of a day that gapped past it, for longs and shorts", () => {
    expect(factOf(row).target).toBeNull();
    expect(factOf(row).hold).toBeCloseTo(0.04);
    expect(factOf(row).spy).toBeCloseTo(0.01);
    expect(factOf({ ...row, hitOpen: 105 }).target).toBeCloseTo(0.1); // crossed during the day
    expect(factOf({ ...row, hitOpen: 120 }).target).toBeCloseTo(0.2); // opened past it
    const short = { ...row, direction: "short" as const, lastClose: 104 };
    expect(factOf(short).hold).toBeCloseTo(-0.04);
    expect(factOf(short).spy).toBeCloseTo(-0.01);
    expect(factOf({ ...short, hitOpen: 95 }).target).toBeCloseTo(0.1);
    expect(factOf({ ...short, hitOpen: 80 }).target).toBeCloseTo(0.2);
    expect(factOf({ ...row, markClose: 90, spyMark: 510 })).toMatchObject({ atMark: expect.closeTo(-0.1), spyAtMark: expect.closeTo(0.02) });
  });

  it("a line counts the target only where it was reached, and gaps apart", () => {
    const r = whatIfRow("x", [fact({ hold: -0.2, spy: 0.01, target: 0.1 }), fact({ cardId: 2, hold: 0.3, spy: 0.01, target: 0.2 }), fact({ cardId: 3, hold: 0.02, spy: 0.01 })]);
    expect(r).toMatchObject({ calls: 3, hits: 2, gapped: 1 });
    expect(r.hold).toBeCloseTo(0.04);
    expect(r.overSpy).toBeCloseTo(0.03);
    expect(r.withTarget).toBeCloseTo((0.1 + 0.2 + 0.02) / 3);
    expect(r.gapFill).toBeCloseTo(0.2);
    expect(r.winPct).toBeCloseTo(66.67, 1);
    expect(whatIfRow("none", [])).toMatchObject({ calls: 0, hold: null, withTarget: null, gapFill: null });
  });

  it("keeps the first call on a stock, whichever side it took, and names stocks called both ways", () => {
    const fs = [fact({ cardId: 5, entryDate: "2026-12-03" }), fact({ cardId: 2, entryDate: "2026-12-02" }), fact({ cardId: 9, direction: "short", entryDate: "2026-12-04" }), fact({ cardId: 7, symbol: "XYZ" })];
    expect(oncePerStock(fs).map((f) => f.cardId).sort()).toEqual([2, 7]);
    expect([...bothSides(fs)]).toEqual(["ABC"]);
  });

  it("pairs a call with the latest earlier call the other way, and reads the winner from the second call", () => {
    const fs = [
      fact({ cardId: 1, entryDate: "2026-12-01", hold: 0.1 }), fact({ cardId: 2, direction: "short", entryDate: "2026-12-01", hold: -0.08 }), // same day: the long won
      fact({ cardId: 3, entryDate: "2026-12-05", hold: 0.04 }), // against the short #2: this long won
      fact({ cardId: 4, entryDate: "2026-12-06", hold: 0.03 }), // same side as #3, still against #2
      fact({ cardId: 5, symbol: "XYZ", entryDate: "2026-11-01" }), fact({ cardId: 6, symbol: "XYZ", direction: "short", entryDate: "2026-12-01", hold: 0.2 }), // 30 days apart: no pair
      fact({ cardId: 7, symbol: "QQ", entryDate: "2026-12-01" }), fact({ cardId: 8, symbol: "QQ", direction: "short", entryDate: "2026-12-02", hold: 0 }), // flat: no winner
    ];
    const ps = oppositePairs(fs);
    expect(ps.map((p) => [p.first.cardId, p.second.cardId, p.sameDay, p.winner])).toEqual([[1, 2, true, "first"], [7, 8, false, null], [2, 3, false, "second"], [2, 4, false, "second"]]);
    expect(pairLine("all", ps)).toMatchObject({ pairs: 4, firstWon: 1, secondWon: 2 });
    expect(pairLine("all", ps).secondAvg).toBeCloseTo((-0.08 + 0 + 0.04 + 0.03) / 4);
    const rank = new Map([[1, 20], [2, 10], [3, 30], [4, 10], [7, 5], [8, 5]]);
    expect(pairsByRank(ps, (id) => rank.get(id) ?? null).map((l) => [l.pairs, l.firstWon, l.secondWon])).toEqual([[1, 1, 0], [1, 0, 1]]); // #2 against #4 and #7 against #8 are ranked the same
    expect(pairsByDesk(ps, (id) => (id % 2 ? "odd desk" : "even desk"))).toEqual([{ desk: "even desk", asFirst: 2, wonAsFirst: 0, asSecond: 3, wonAsSecond: 1 }, { desk: "odd desk", asFirst: 2, wonAsFirst: 1, asSecond: 1, wonAsSecond: 1 }]);
  });

  it("ranks the calls of a day by the scout's score, and skips a day with five or fewer", () => {
    const day = (d: string, n: number, from: number) => Array.from({ length: n }, (_, i) => fact({ cardId: from + i, cardDate: d }));
    const ranks = dayRanks([...day("2026-12-01", 12, 1), ...day("2026-12-02", 5, 100)], (id) => (id === 12 ? null : 100 - id));
    expect([1, 2, 3, 4, 5].map((id) => ranks.get(id))).toEqual(["top", "top", "top", "top", "top"]);
    expect(ranks.get(6)).toBe("upper"); // 11 ranked: places 6 of 11
    expect(ranks.get(11)).toBe("lower");
    expect(ranks.has(12)).toBe(false); // no score
    expect(ranks.has(100)).toBe(false); // a five-call day
  });

  it("judges a group only at 100 calls, on wins or on the margin over SPY", () => {
    const at = (n: number, r: number, spy = 0) => Array.from({ length: n }, (_, i) => fact({ cardId: i, atMark: r, spyAtMark: spy }));
    expect(markRow("g", [...at(99, 0.05), fact({ cardId: 500 })])).toMatchObject({ judged: 99, waiting: 1, verdict: "waiting" });
    expect(markRow("g", [...at(60, 0.01, 0.01), ...at(40, -0.01, -0.01)])).toMatchObject({ judged: 100, winPct: 60, verdict: "pass" }); // 60% made money
    expect(markRow("g", [...at(50, 0.08), ...at(50, -0.02)])).toMatchObject({ winPct: 50, verdict: "pass" }); // +3 points over SPY
    expect(markRow("g", [...at(55, 0.02), ...at(45, -0.02)])).toMatchObject({ verdict: "fail" });
    const rows = markRows([fact({ cardId: 1 }), fact({ cardId: 2, direction: "short" })], (id) => (id === 1 ? "promoted" : "late"), new Map([[2, "top"]]));
    expect(rows.map((r) => [r.group, r.waiting])).toEqual([["All calls", 2], ["Longs", 1], ["Shorts", 1], ["Promoted", 1], ["Late", 1], ["Top 5 of the day", 1]]);
  });
});

describe("what-if reports from the stored bars (PGlite)", () => {
  let pg: PGlite;
  beforeAll(() => {
    pg = new PGlite();
    setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
  });
  afterAll(() => setQuerierForTests(null));

  it("reads each tracked call's hold, target fill and 30-day close, and keeps a note's tag", async () => {
    const v = await store.ensureVersion("h", "m", "high", {});
    const mk = async (symbol: string, direction: "long" | "short", entryDate: string, entryPrice: number) => {
      const c = await store.insertCard({ versionId: v.id, origin: "scout", card: sampleCard(), model: "m", modelServed: null, prompt: "", replyText: "", usage: null, costUsd: null, status: "promoted", gateNotes: [], catalystDate: null, rankScore: 15 });
      await store.insertTrack({ cardId: c.id, symbol, sectorEtf: "XLK", direction, cardDate: entryDate, deadlineDate: "2027-03-01" });
      await store.setEntry(c.id, { entryDate, entryPrice, spyEntry: 500, sectorEntry: 200 });
      return c.id;
    };
    const bar = (symbol: string, date: string, o: number, h: number, l: number, c: number) => ({ symbol, date, o, h, l, c, v: 1000 });
    const up = await mk("UPP", "long", "2026-11-02", 100), down = await mk("DWN", "short", "2026-11-02", 100), fresh = await mk("NEW", "long", "2026-12-08", 50), excluded = await mk("BAD", "long", "2026-11-02", 10);
    await store.addTrackEvent(excluded, "excluded", "wrong security");
    await store.upsertBars([
      bar("SPY", "2026-11-02", 500, 501, 499, 500), bar("SPY", "2026-12-02", 520, 521, 519, 520), bar("SPY", "2026-12-09", 525, 526, 524, 525),
      // UPP: the entry day's own high of 115 is not counted; it gaps to 118 two days later.
      bar("UPP", "2026-11-02", 100, 115, 99, 101), bar("UPP", "2026-11-04", 118, 121, 117, 120), bar("UPP", "2026-12-02", 90, 91, 89, 90), bar("UPP", "2026-12-09", 95, 96, 94, 95),
      // DWN: trades down through 90 inside a day.
      bar("DWN", "2026-11-02", 100, 101, 99, 100), bar("DWN", "2026-11-05", 96, 97, 88, 89), bar("DWN", "2026-12-02", 110, 111, 109, 110), bar("DWN", "2026-12-09", 120, 121, 119, 120),
      bar("NEW", "2026-12-08", 50, 51, 49, 50), bar("NEW", "2026-12-09", 51, 52, 50, 52), bar("BAD", "2026-11-02", 10, 11, 9, 10),
    ]);
    const facts = new Map((await loadCallFacts()).map((f) => [f.cardId, f]));
    expect([...facts.keys()].sort((a, b) => a - b)).toEqual([up, down, fresh]);
    expect(facts.get(up)).toMatchObject({ hold: expect.closeTo(-0.05), spy: expect.closeTo(0.05), target: expect.closeTo(0.18), atMark: expect.closeTo(-0.1), spyAtMark: expect.closeTo(0.04) });
    expect(facts.get(down)).toMatchObject({ hold: expect.closeTo(-0.2), spy: expect.closeTo(-0.05), target: expect.closeTo(0.1), atMark: expect.closeTo(-0.1) });
    expect(facts.get(fresh)).toMatchObject({ hold: expect.closeTo(0.04), target: null, atMark: null, spyAtMark: null });
    await store.setNoteTag(up, "own");
    await store.setNoteTag(up, "passed_on");
    expect([...(await store.noteTags()).entries()]).toEqual([[up, "passed_on"]]);
  });
});
