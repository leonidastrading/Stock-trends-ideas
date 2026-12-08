import { describe, expect, it } from "vitest";
import { earningsGap, gapBand, gapLine } from "../lib/scout/earnings-gap";

describe("days from entry to the next earnings report", () => {
  const reports = [{ date: "2026-10-28", basis: "reported" }, { date: "2026-11-19", basis: "reported" }, { date: "2027-02-10", basis: "estimated" }];
  it("finds the first report on or after the entry and says if it falls inside the time limit", () => {
    expect(earningsGap(reports, "2026-11-16", "2026-12-16")).toEqual({ report: "2026-11-19", basis: "reported", days: 3, beforeLimit: true });
    expect(earningsGap(reports, "2026-11-19", "2026-11-30")).toMatchObject({ days: 0, beforeLimit: true });
    expect(earningsGap(reports, "2026-11-20", "2026-12-20")).toMatchObject({ report: "2027-02-10", days: 82, beforeLimit: false });
    expect(earningsGap([], "2026-11-20", null)).toEqual({ report: null, basis: null, days: null, beforeLimit: null });
    expect(earningsGap(reports, null, null).days).toBeNull();
  });
  it("bands and words it", () => {
    expect([0, 2, 3, 7, 8, 30, 31].map((d) => gapBand({ report: "x", basis: "reported", days: d, beforeLimit: null }))).toEqual(["0-2", "0-2", "3-7", "3-7", "8-30", "8-30", "31+"]);
    expect(gapLine(earningsGap(reports, "2026-11-16", "2026-12-16"), true)).toBe("Earnings report 2026-11-19 (reported): 3 days after the entry, inside the trade's time limit");
    expect(gapLine(earningsGap(reports, "2026-11-19", null), false)).toBe("Earnings report 2026-11-19 (reported): on the card's day");
  });
});

import { earningsDrawdownTable, earningsPlay } from "../lib/scout/earnings-gap";
describe("earnings play and drawdown by days to the report", () => {
  it("calls a card an earnings play when its catalyst names the report or falls on it", () => {
    expect(earningsPlay({ what: "Q3 earnings on Nov 19", date: "2026-11-19" }, "2026-11-19")).toBe(true);
    expect(earningsPlay({ what: "FDA decision", date: "2026-11-20" }, "2026-11-19")).toBe(true);
    expect(earningsPlay({ what: "FDA decision", date: "2026-12-20" }, "2026-11-19")).toBe(false);
    expect(earningsPlay({ what: "Investor day", date: "unknown" }, "2026-11-19")).toBe(false);
    expect(earningsPlay({ what: "Q3 earnings", date: "unknown" }, "2026-11-19")).toBe(true);
    // Guidance released on another day is not the coming report (card #887).
    expect(earningsPlay({ what: "2027 guidance and a board filing", date: "2026-12-03" }, "2027-01-27")).toBe(false);
    expect(earningsPlay({ what: "Q3 earnings", date: "unknown" }, null)).toBeNull();
  });
  it("sets the worst drop and big losers against days to the report, earnings plays apart", () => {
    const t = earningsDrawdownTable([
      { days: 1, play: false, worstPct: -18, heldPct: -12 }, { days: 1, play: false, worstPct: -4, heldPct: 2 },
      { days: 1, play: true, worstPct: -12, heldPct: 5 }, { days: 40, play: false, worstPct: -3, heldPct: 1 }, { days: null, play: null, worstPct: -2, heldPct: 0 },
    ]);
    expect(t.find((r) => r.band === "0-2" && r.play === "no")).toMatchObject({ cards: 2, avgWorstPct: -11, bigLosers: 1, avgHeldPct: -5 });
    expect(t.find((r) => r.band === "0-2" && r.play === "yes")).toMatchObject({ cards: 1, bigLosers: 1 });
    expect(t.find((r) => r.band === "31+" && r.play === "no")).toMatchObject({ cards: 1, bigLosers: 0 });
    expect(t.find((r) => r.band === "none known")).toMatchObject({ cards: 1 });
  });
});
