import { describe, expect, it } from "vitest";
import { buildLessonsInput, causeTally, checkLessons, isKnowable, LESSON_MIN_CARDS, LESSONS_SCHEMA, lessonsText, type CardLine, type LessonSet, type LoserRow, type WinnerRow } from "../lib/scout/lessons";
import { JOBS } from "../lib/scout/jobs";
import { versionSpec } from "../lib/scout/version";

const line = (over: Partial<CardLine> = {}): CardLine => ({ direction: "short", symbol: "QNT", kind: "second_order", sector: "technology", status: "late", date: "2026-11-24", limitDays: 30, confidence: 55, move30dPct: 12.4, stories30d: 4, title: "Lock-up expiry", ...over });
const loser = (cardId: number, over: Partial<LoserRow> = {}): LoserRow => ({ cardId, worstPct: -20, cause: "crowded_unwind", knowable: "partly", missed: "The short interest.", lesson: "Do not short a heavily shorted stock without a dated catalyst.", card: line(), ...over });
const winner = (cardId: number): WinnerRow => ({ cardId, bestPct: 31.2, card: line({ direction: "long", symbol: "ARQQ", title: "Quantum keys" }) });

describe("lessons: what the scout is shown", () => {
  it("lists only the reviews with a knowable cause, worst first, and the winners", () => {
    const text = buildLessonsInput([loser(1, { worstPct: -12 }), loser(2, { worstPct: -79.2 }), loser(3, { knowable: "no", cause: "thesis_broken_by_news" })], [winner(9)], "2026-12-03");
    expect(text).toContain("3 loss reviews; 2 with a cause that could have been seen");
    expect(text.indexOf("#2 SHORT QNT")).toBeLessThan(text.indexOf("#1 SHORT QNT"));
    expect(text).not.toContain("#3 SHORT");
    expect(text).toContain("worst -79.2% | cause crowded_unwind, knowable partly");
    expect(text).toContain("stock +12% in the 30 days before, 4 news stories");
    expect(text).toContain("#9 LONG ARQQ");
    expect(text).toContain("best +31.2%: Quantum keys");
    expect(isKnowable({ knowable: "no" })).toBe(false);
  });

  it("counts the causes, most common first", () => {
    expect(causeTally([{ cause: "a" }, { cause: "b" }, { cause: "b" }])).toEqual([{ cause: "b", n: 2 }, { cause: "a", n: 1 }]);
  });
});

describe("lessons: the reply is checked by code", () => {
  const reply = (lessons: unknown[]) => JSON.stringify({ lessons });
  const l = (loser_ids: number[], winner_ids: number[] = [], rule = "Give a short on a heavily shorted stock a dated catalyst.") => ({ rule, applies_when: "a short on a heavily shorted stock", cause: "crowded_unwind", loser_ids, winner_ids });

  it("keeps only card ids that were in the lists, without repeats", () => {
    const out = checkLessons(reply([l([1, 2, 2, 77], [9, 10])]), [1, 2, 3], [9]);
    expect(out).toEqual([{ rule: "Give a short on a heavily shorted stock a dated catalyst.", appliesWhen: "a short on a heavily shorted stock", cause: "crowded_unwind", loserIds: [1, 2], missedIds: [], winnerIds: [9] }]);
  });

  it("drops a lesson drawn from one losing card: one case is not a pattern", () => {
    expect(LESSON_MIN_CARDS).toBe(2);
    expect(checkLessons(reply([l([1]), l([1, 77])]), [1, 2, 3], [])).toEqual([]);
  });

  it("orders by the number of losing cards", () => {
    const out = checkLessons(reply([l([1, 2], [], "Second rule, from two cards."), l([1, 2, 3], [], "First rule, from three cards.")]), [1, 2, 3], []);
    expect(out.map((x) => x.loserIds.length)).toEqual([3, 2]);
  });

  it("refuses a reply that is not the asked shape", () => {
    expect(() => checkLessons("not json", [], [])).toThrow(/not valid JSON/);
    expect(() => checkLessons(JSON.stringify({ lessons: [{ rule: "x" }] }), [], [])).toThrow(/validation/);
    expect(LESSONS_SCHEMA.properties.lessons.items.required).toEqual(["rule", "applies_when", "cause", "loser_ids", "missed_ids", "winner_ids"]);
  });
});

describe("lessons: the block research reads", () => {
  const set: LessonSet = { id: 3, at: "2026-12-03T18:00:00Z", revision: 2, reviewsN: 171, knowableN: 96, winnersN: 140, missedN: 0, causes: [{ cause: "market_or_sector", n: 41 }, { cause: "entered_late", n: 30 }],
    lessons: [{ rule: "Give a short on a heavily shorted stock a dated catalyst.", appliesWhen: "a short on a heavily shorted stock", cause: "crowded_unwind", loserIds: [1, 2, 5], winnerIds: [9] }] };
  const own = [{ cardId: 361, direction: "short", entryDate: "2026-11-24", worstPct: -79.2, worstDate: "2026-12-02", cause: "crowded_unwind", paragraph: "The stock doubled in a sector rally.", lesson: "none" }];

  it("names the set, the counts behind each lesson and how to use them", () => {
    const t = lessonsText(set, "QNT", []);
    expect(t).toContain("lessons set #3, 2026-12-03");
    expect(t).toContain("drawn from 171 reviews");
    expect(t).toContain("the market or the sector moved against it (41)");
    expect(t).toContain("1. Give a short on a heavily shorted stock a dated catalyst. Applies to: a short on a heavily shorted stock. (3 losing cards; 1 winning)");
    expect(t).toContain("patterns from past losses, not bans");
    expect(t).not.toContain("earlier card");
  });

  it("adds the scout's own loss reviews on the same stock", () => {
    const t = lessonsText(set, "QNT", own);
    expect(t).toContain("QNT: what went wrong on the scout's earlier card on this stock");
    expect(t).toContain("- Card #361 (short, entered 2026-11-24; -79.2% at its worst on 2026-12-02): A crowded trade unwound. The stock doubled in a sector rally.");
    expect(t).not.toContain("Lesson: none");
  });

  it("is empty with no lessons and no earlier loser, and shows an earlier loser even before the first set", () => {
    expect(lessonsText(null, "QNT", [])).toBe("");
    expect(lessonsText({ ...set, lessons: [] }, "QNT", [])).toBe("");
    expect(lessonsText(null, "QNT", own)).toMatch(/^QNT: what went wrong/);
  });
});

describe("lessons: part of the frozen rules", () => {
  it("the method is in the version spec, and the job is scheduled", () => {
    const spec = versionSpec("m", "e") as unknown as { lessons: { since: string; minCards: number; review: { triggerPct: number } } };
    expect(spec.lessons.since).toBe("2026-12-03");
    expect(spec.lessons.minCards).toBe(2);
    expect(spec.lessons.review.triggerPct).toBe(-10);
    expect(JOBS.lessons.everyMin).toBe(60);
    expect(JOBS.lossreview.everyMin).toBe(10);
  });
});

describe("the reviews' budget", () => {
  it("is a fifth of the day's AI cap, shared with the lessons, so research keeps the rest", async () => {
    const { LOSS_REVIEW_SHARE, reviewBudget } = await import("../lib/scout/loss-review");
    expect(LOSS_REVIEW_SHARE).toBe(0.2);
    expect(reviewBudget(10)).toBe(2);
    expect(reviewBudget(25)).toBe(5);
    expect(reviewBudget(0)).toBe(0);
  });
});
