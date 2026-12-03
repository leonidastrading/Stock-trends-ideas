import { describe, expect, it } from "vitest";
import { applyGates, EARNINGS_LATE_MOVE_PCT } from "@/lib/scout/card";
import { baseSession, passAt, passReports, pickReactions, reactionContext, reactionOf, REACT, type ReactionFacts } from "@/lib/scout/earnings-reactions";
import { originTag } from "@/lib/scout/origin-tag";
import { PLAYER_LABEL, playerOf } from "@/lib/scout/scoreboard";
import type { DailyBar, MinuteBar } from "@/lib/alpaca";
import type { EarningsReport } from "@/lib/sources/earnings-data";
import { etToIso } from "@/lib/time";
import { sampleCard } from "./card.test";

const rep = (p: Partial<EarningsReport>): EarningsReport => ({ symbol: "DELL", name: "Dell Technologies", reportDate: "2026-11-24", timing: "after_close", epsActual: 2.59, epsEstimate: 2.47, marketCap: 227e9, quarterEnd: "2026-10-31", lastYearEps: 2.15, estimates: 20, ...p });
const bar = (symbol: string, date: string, c: number) => ({ symbol, date, o: c, h: c, l: c, c, v: 1e6 }) as unknown as DailyBar;
const min = (date: string, hhmm: string, c: number): MinuteBar => ({ t: etToIso(date, hhmm), o: c, h: c, l: c, c, v: 1000 });
const sessions = ["2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25"];

describe("earnings reaction desk", () => {
  it("runs an evening pass and a morning pass, and nothing in between", () => {
    expect(passAt(17 * 60 + 29)).toBeNull();
    expect(passAt(17 * 60 + 30)).toBe("evening");
    expect(passAt(19 * 60 + 50)).toBe("evening");
    expect(passAt(19 * 60 + 51)).toBeNull();
    expect(passAt(8 * 60 + 29)).toBeNull();
    expect(passAt(8 * 60 + 30)).toBe("morning");
    expect(passAt(10 * 60 + 30)).toBe("morning");
    expect(passAt(13 * 60)).toBeNull();
  });
  it("measures from the last close before the report was public", () => {
    expect(baseSession("2026-11-24", "after_close", sessions)).toBe("2026-11-24");
    expect(baseSession("2026-11-24", "before_open", sessions)).toBe("2026-11-23");
    expect(baseSession("2026-11-24", "unknown", sessions)).toBe("2026-11-23");
    expect(baseSession("2026-11-22", "after_close", sessions)).toBeNull();
  });
  it("has no upper size limit: a $227 billion company is covered, one under $2 billion is not", () => {
    const cap = (r: EarningsReport) => r.marketCap;
    const all = [rep({}), rep({ symbol: "TINY", marketCap: 1.5e9 }), rep({ symbol: "ANF", timing: "before_open" }), rep({ symbol: "ZZZ", timing: "unknown", epsActual: null })];
    expect(passReports("evening", "2026-11-24", "2026-11-23", all, cap).map((r) => r.symbol)).toEqual(["DELL", "ANF"]);
    expect(REACT.minCap).toBe(2e9);
  });
  it("reads after-the-close reports that evening and again the next morning, before-the-open reports that morning", () => {
    const cap = (r: EarningsReport) => r.marketCap;
    const today = [rep({ symbol: "ANF", reportDate: "2026-11-25", timing: "before_open" }), rep({ symbol: "ADSK", reportDate: "2026-11-25", timing: "after_close" })];
    const got = passReports("morning", "2026-11-25", "2026-11-24", [...today, rep({}), rep({ symbol: "OLD", timing: "before_open" })], cap).map((r) => r.symbol);
    expect(got).toEqual(["ANF", "DELL"]);
  });
  it("measures the move after hours, before the open, and in the session", () => {
    const daily = [bar("DELL", "2026-11-23", 120), bar("DELL", "2026-11-24", 125)];
    const evening = reactionOf("DELL", daily, [min("2026-11-24", "15:59", 125), min("2026-11-24", "16:30", 119), min("2026-11-24", "17:10", 117.5)], "2026-11-24")!;
    expect(evening).toMatchObject({ baseClose: 125, price: 117.5, pct: -6, session: "after-hours" });
    const morning = reactionOf("DELL", daily, [min("2026-11-24", "17:10", 117.5), min("2026-11-25", "08:10", 121)], "2026-11-24")!;
    expect(morning).toMatchObject({ pct: -3.2, session: "pre-market" });
    const open = reactionOf("DELL", daily, [min("2026-11-25", "09:45", 130)], "2026-11-24")!;
    expect(open).toMatchObject({ pct: 4, session: "regular" });
    // A bar from before the close is not a reaction; no later price at all is no measurement.
    expect(reactionOf("DELL", daily, [min("2026-11-24", "15:59", 125)], "2026-11-24")).toBeNull();
    expect(reactionOf("DELL", daily, [], "2026-11-21")).toBeNull();
    // With no minute bars, a later daily close is used.
    expect(reactionOf("DELL", daily, [], "2026-11-23")).toMatchObject({ baseClose: 120, price: 125, pct: 4.2 });
  });
  it("researches every move of 5% or more either way, largest first, with no limit per pass", () => {
    const rows = [{ s: "A", pct: 4.9 }, { s: "B", pct: -6 }, { s: "C", pct: 12 }, { s: "D", pct: -5 }, { s: "E", pct: 7 }];
    expect(pickReactions(rows).map((r) => r.s)).toEqual(["C", "E", "B", "D"]);
    expect(pickReactions(Array.from({ length: 40 }, (_, i) => ({ s: String(i), pct: 6 + i }))).length).toBe(40);
    expect("perPass" in REACT).toBe(false);
    expect(pickReactions(rows, 2).map((r) => r.s)).toEqual(["C", "E"]);
    expect(pickReactions(rows, 0)).toEqual([]);
  });
  it("tells research the results, the outlook, the measured reaction, and leaves the direction open", () => {
    const f: ReactionFacts = {
      symbol: "DELL", name: "Dell Technologies", reportDate: "2026-11-24", timing: "after_close", quarterEnd: "2026-10-31", marketCap: 227e9,
      epsActual: 2.59, epsEstimate: 2.47, estimateFrozen: true, lastYearEps: 2.15, revenueActual: 27.0e9, revenueEstimate: 27.1e9, guidance: "raised", pressUrl: "https://www.sec.gov/x",
      reaction: { baseDate: "2026-11-24", baseClose: 125, price: 117.5, at: etToIso("2026-11-24", "17:10"), pct: -6, session: "after-hours" },
      headlines: [{ at: etToIso("2026-11-24", "16:06"), headline: "Dell raises full-year AI server outlook" }],
    };
    const c = reactionContext(f);
    expect(c).toContain("Dell Technologies (DELL), worth about $227.00 billion, reported results for the quarter ended 2026-10-31 after the close on 2026-11-24.");
    expect(c).toContain("EPS: $2.59 against $2.47 expected (the estimate recorded before the release; +4.9%); a year earlier $2.15.");
    expect(c).toContain("Revenue: $27.00 billion against $27.10 billion expected (-0.4%).");
    expect(c).toContain("Outlook, read by code from the press release (https://www.sec.gov/x): raised.");
    expect(c).toContain("closed at $125.00 on 2026-11-24, the last close before the report. It last traded at $117.50 at 5:10 PM ET on 2026-11-24 (after-hours, thin; prices are 15 minutes delayed): -6.0% since that close.");
    expect(c).toContain("- 4:06 PM ET 2026-11-24: Dell raises full-year AI server outlook");
    expect(c).toContain("The direction is yours to decide.");
    expect(c).not.toContain("~");
    const none = reactionContext({ ...f, epsActual: null, pressUrl: null, revenueActual: null, revenueEstimate: null, headlines: [] });
    expect(none).toContain("EPS: not on the earnings calendar yet (expected $2.47). Confirm from the release that the company has reported; if it has not, write no card.");
    expect(none).toContain("The press release was not found on SEC EDGAR yet");
  });
  it("scores its cards on their own line and tags them", () => {
    expect(playerOf("scout", "earnings reaction: DELL -6.0% after its 2026-11-24 report")).toBe("scout_earnings");
    expect(PLAYER_LABEL.scout_earnings).toBe("Scout · earnings reactions");
    expect(originTag("scout", "earnings reaction: DELL -6.0% after its 2026-11-24 report").tag).toBe("Earnings");
    // An earnings idea you sent yourself stays yours.
    expect(playerOf("human", "earnings reaction: DELL")).toBe("you");
  });
});

describe("late rule for earnings reaction cards", () => {
  const busy = { newsStories30d: 400, stockMove30dPct: 45, stockMove90dPct: 60, newsBaseline30d: 20 };
  const obvious = sampleCard({ lateness: { news_stories_30d: 400, stock_move_30d_pct: 45, stock_move_90d_pct: 60, already_obvious: true } });
  it("leaves every other card exactly as before: heavy coverage, a 30-day run or the model's own flag make it late", () => {
    expect(applyGates(obvious, busy).status).toBe("late");
    expect(applyGates(sampleCard({ lateness: { ...sampleCard().lateness, already_obvious: true } }), { newsStories30d: 4, stockMove30dPct: 5, stockMove90dPct: 12 }).status).toBe("late");
    expect(applyGates(obvious, busy, { reactionPct: null }).status).toBe("late");
  });
  it("a long on a stock sold after its report is not late, whatever the coverage and the model's flag (Dell)", () => {
    const g = applyGates(obvious, busy, { wholeCompany: true, reactionPct: -6 });
    expect(g.status).toBe("promoted");
    expect(g.card.lateness.already_obvious).toBe(false);
    expect(g.notes.join(" ")).toContain("the stock has moved -6.0% in the trade's direction since the report (late above +10%)");
    expect(g.notes.join(" ")).not.toContain("model itself judged");
  });
  it("is late only when the stock has already moved more than 10% the trade's way since the report", () => {
    expect(EARNINGS_LATE_MOVE_PCT).toBe(10);
    expect(applyGates(sampleCard(), busy, { reactionPct: 10 }).status).toBe("promoted");
    expect(applyGates(sampleCard(), busy, { reactionPct: 10.1 }).status).toBe("late");
    const short = sampleCard({ direction: "short" });
    expect(applyGates(short, busy, { reactionPct: 14 }).status).not.toBe("late");
    expect(applyGates(short, busy, { reactionPct: -14 }).status).toBe("late");
  });
});
