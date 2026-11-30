import { describe, expect, it } from "vitest";
import { checkExit, summarize, type ExitCheckInput } from "../lib/scout/exit-checks";

const base: ExitCheckInput = { cardId: 1, symbol: "AAA", direction: "long", cardDate: "2026-11-24", timeLimitDays: 60, catalystDate: null, deadlineDate: "2027-01-23", entryDate: "2026-11-24", exitDate: null, exitReason: null };

describe("exit checks", () => {
  it("reads the rule from the deadline and counts the days left", () => {
    const c = checkExit(base, "2026-11-30", "2026-11-27");
    expect(c.rule).toBe("time limit");
    expect(c.daysLeft).toBe(54);
    expect(c.problems).toEqual([]);
    expect(c.notes).toContain("no catalyst date: ends on the time limit");
  });
  it("labels the retired catalyst rule and a passed catalyst within the rule", () => {
    expect(checkExit({ ...base, cardDate: "2026-11-16", deadlineDate: "2026-11-20", catalystDate: "2026-11-19" }, "2026-11-30", "2026-11-27").rule).toBe("catalyst (retired rule)");
    expect(checkExit({ ...base, catalystDate: "2026-11-26" }, "2026-11-30", "2026-11-27").notes[0]).toMatch(/held to the time limit by rule/);
  });
  it("flags an open call past its due date", () => {
    const c = checkExit({ ...base, cardDate: "2026-11-02", timeLimitDays: 10, deadlineDate: "2026-11-12" }, "2026-11-30", "2026-11-27");
    expect(c.problems[0]).toMatch(/past its due date/);
    expect(summarize([c]).problems).toBe(1);
  });
  it("summarizes holding by rule", () => {
    const closed = checkExit({ ...base, cardDate: "2026-11-16", deadlineDate: "2026-11-20", catalystDate: "2026-11-19", entryDate: "2026-11-17", exitDate: "2026-11-20", exitReason: "catalyst" }, "2026-11-30", "2026-11-27");
    const s = summarize([closed, checkExit(base, "2026-11-30", "2026-11-27")]);
    expect(s.byRule["catalyst (retired rule)"]).toMatchObject({ closed: 1, medianHeld: 3 });
    expect(s.byRule["time limit"]).toMatchObject({ open: 1, medianLimit: 60 });
  });
});
