import { describe, expect, it } from "vitest";
import { buildBook, type BookCall } from "../lib/scout/book";
import { bookSettings, settingsQuery } from "../lib/scout/book-settings";
import { exitRuleOf } from "../lib/scout/exit-checks";
import { excursion } from "../lib/scout/excursion";
import { tradeDays, TIME_LIMIT_CAP_DAYS } from "../lib/scout/time-limit";
import type { DailyBarRow } from "../lib/scout/store";

describe("30-day cap on the time limit", () => {
  it("caps cards written from 1 Dec 2026 and keeps a shorter limit of their own", () => {
    expect(TIME_LIMIT_CAP_DAYS).toBe(30);
    expect(tradeDays("2026-12-01", 90)).toBe(30);
    expect(tradeDays("2026-12-03", 21)).toBe(21);
    // Cards written before keep the limit they started with.
    expect(tradeDays("2026-11-30", 90)).toBe(90);
  });
  it("recognises a capped due date as the time-limit rule", () => {
    const base = { cardId: 1, symbol: "AAA", direction: "long" as const, cardDate: "2026-12-02", timeLimitDays: 90, catalystDate: null, entryDate: "2026-12-03", exitDate: null, exitReason: null };
    expect(exitRuleOf({ ...base, deadlineDate: "2027-01-02" })).toBe("time limit");
    expect(exitRuleOf({ ...base, deadlineDate: "2027-03-03" })).toBe("time limit");
    expect(exitRuleOf({ ...base, deadlineDate: "2027-01-20" })).toBe("catalyst (retired rule)");
  });
});

describe("no-cap record", () => {
  const bar = (date: string, c: number): DailyBarRow => ({ symbol: "AAA", date, o: c, h: c, l: c, c, v: 1 });
  const bars = [bar("2026-11-02", 100), bar("2026-11-05", 90), bar("2026-11-12", 95), bar("2026-11-20", 101), bar("2026-12-10", 110)];
  it("finds the recovery date, the days under water and the N-day returns on the side of the call", () => {
    const x = excursion("long", { date: "2026-11-02", price: 100 }, bars)!;
    expect(x.recoveredDate).toBe("2026-11-20");
    expect(x.daysUnderwater).toBe(18);
    expect(x.ret10).toBeCloseTo(-5, 5);   // last close on or before 12 Nov: 95
    expect(x.ret30).toBeCloseTo(1, 5);    // on or before 2 Dec: 101
    expect(x.ret60).toBeNull();           // 1 Jan 2027 has not passed in the bars
    expect(x.ret90).toBeNull();
  });
  it("measures a short on its own side", () => {
    const x = excursion("short", { date: "2026-11-02", price: 100 }, bars)!;
    expect(x.ret10).toBeCloseTo(5, 5);
    expect(x.recoveredDate ?? null).toBeNull();
    expect(x.daysUnderwater).toBeGreaterThan(0);
  });
});

describe("book filters", () => {
  const rules = { startValue: 100_000, positionPct: 0.01, grossCap: null, minPrice: 5 };
  const call = (cardId: number, materiality: number, sources: string[], entryDate = "2026-12-02"): BookCall => ({ cardId, player: "Scout", symbol: `S${cardId}`, direction: "long", entryDate, entryPrice: 50, exitDate: null, closed: false, ret: 0, scores: { materiality, lateness: 10 - materiality }, sources });
  const calls = [call(1, 3, ["Scout · insiders", "Insider buy"]), call(2, 9, ["Scout · news"]), call(3, 6, ["Inbox", "youtube-bot"]), call(4, 1, ["Scout · news"], "2026-12-03")];

  it("is off by default: every call is taken", () => {
    expect(buildBook(calls, rules).positions).toHaveLength(4);
  });
  it("keeps the best-ranked calls under a daily cut and marks the rest", () => {
    const b = buildBook(calls, { ...rules, maxNewPerDay: 1, rankBy: "materiality" });
    expect(b.positions.map((p) => p.cardId)).toEqual([2, 4]);
    expect(b.skips.filter((s) => s.reason === "below the daily cut").map((s) => s.cardId).sort()).toEqual([1, 3]);
    // Lateness ranks the least late first.
    expect(buildBook(calls, { ...rules, maxNewPerDay: 1, rankBy: "lateness" }).positions.map((p) => p.cardId)).toEqual([2, 4]);
  });
  it("takes or leaves out sources by any part of their names", () => {
    const ex = buildBook(calls, { ...rules, exclude: ["insider buy"] });
    expect(ex.skips).toEqual([expect.objectContaining({ cardId: 1, reason: "source not in the book" })]);
    expect(buildBook(calls, { ...rules, include: ["YouTube"] }).positions.map((p) => p.cardId)).toEqual([3]);
  });
  it("reads and writes the filters as settings", () => {
    const s = bookSettings((k) => ({ maxPerDay: "3", rankBy: "novelty", exclude: "Insider buy, Congress", include: "" } as Record<string, string>)[k]);
    expect(s).toEqual({ maxNewPerDay: 3, rankBy: "novelty", exclude: ["Insider buy", "Congress"] });
    expect(settingsQuery(s)).toBe("maxPerDay=3&rankBy=novelty&exclude=Insider+buy%2CCongress");
    expect(bookSettings((k) => ({ maxPerDay: "0", rankBy: "luck" } as Record<string, string>)[k])).toEqual({});
  });
});
