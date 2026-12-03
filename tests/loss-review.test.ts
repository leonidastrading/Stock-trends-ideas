import { describe, expect, it } from "vitest";
import { buildLossPrompt, causeCounts, CAUSES, LOSS_REVIEW_SCHEMA, parseLossReview, pricePath, type LossInputs } from "../lib/scout/loss-review";
import { PUSH_IDS } from "../lib/push-categories";
import type { DailyBarRow } from "../lib/scout/store";

const bar = (symbol: string, date: string, c: number): DailyBarRow => ({ symbol, date, o: c, h: c, l: c, c, v: 1 });
const sym = [bar("ABC", "2026-11-17", 100), bar("ABC", "2026-11-18", 99), bar("ABC", "2026-11-19", 84), bar("ABC", "2026-11-20", 86)];
const spy = [bar("SPY", "2026-11-16", 500), bar("SPY", "2026-11-17", 500), bar("SPY", "2026-11-18", 501), bar("SPY", "2026-11-19", 499), bar("SPY", "2026-11-20", 502)];
const xlk = [bar("XLK", "2026-11-17", 200), bar("XLK", "2026-11-18", 200), bar("XLK", "2026-11-19", 198), bar("XLK", "2026-11-20", 199)];

describe("loss review", () => {
  it("finds the day that did the damage, with the market and sector that day", () => {
    const p = pricePath("long", { date: "2026-11-17", price: 100 }, sym, spy, xlk, "2026-11-20");
    expect(p.days.map((d) => d.tradePct)).toEqual([0, -1, -16, -14]);
    expect(p.worstDay).toEqual({ date: "2026-11-19", tradeDayPct: -15.2, spyDayPct: -0.4, sectorDayPct: -1 });
    expect(p.spyPct).toBe(0.4);
    // A short is signed the other way: the same fall is a gain, so there is no worst day against it.
    expect(pricePath("short", { date: "2026-11-17", price: 100 }, sym, spy, xlk, "2026-11-19").worstDay).toBeNull();
  });
  const inputs: LossInputs = {
    card: { id: 65, createdAt: "2026-11-16T20:30:00Z", direction: "long", primaryTicker: "ABC", sector: "technology", status: "promoted", timeLimitDays: 30,
      card: { title: "ABC demand", thesis: "Long ABC: demand is rising", kind: "consumer", origin: "scout", observation: "Searches doubled", evidence: [], tickers: [{ symbol: "ABC", company: "ABC Corp" }], why_not_priced: "Not in estimates", lateness: { news_stories_30d: 2, stock_move_30d_pct: 4, stock_move_90d_pct: 9, already_obvious: false }, catalyst: { what: "Holiday sales update", date: "2026-12-10" }, direction: "long", invalidation: "Searches fall back", time_limit_days: 30, scores: { novelty: 6, materiality: 5, breadth_of_evidence: 4, lateness: 7 }, confidence: 55, unknowns: ["margins"] } as never },
    entry: { date: "2026-11-17", price: 100 }, worstPct: -16, worstDate: "2026-11-19", heldPct: -14, throughDate: "2026-11-20", exit: null,
    path: pricePath("long", { date: "2026-11-17", price: 100 }, sym, spy, xlk, "2026-11-20"), sectorEtf: "XLK",
    earnings: { report: "2026-11-18", basis: "reported", daysFromCard: 2, insideLimit: true, play: false },
    headlines: [{ ts: "2026-11-18T21:05:00Z", headline: "ABC cuts full-year outlook", source: "benzinga" }], web: [],
  };
  it("shows the model the card, the path, the earnings report's place and the headlines", () => {
    const t = buildLossPrompt(inputs, "2026-11-21");
    expect(t).toContain("Card #65, written 2026-11-16: LONG ABC");
    expect(t).toContain("Worst point: -16% on 2026-11-19");
    expect(t).toContain("The worst single day for the trade: 2026-11-19, -15.2% (SPY -0.4%, XLK -1% that day)");
    expect(t).toContain("report 2026-11-18 (reported), 2 days after the card was written, inside the time limit; the card's catalyst is not the report");
    expect(t).toContain("- 2026-11-18 [benzinga] ABC cuts full-year outlook");
    expect(t).toContain("The paper trade is still open.");
  });
  it("accepts a well-formed review and refuses a cause that is not on the list", () => {
    const ok = { cause: "earnings_not_planned", knowable_when_written: "yes", paragraph: "The card expected a holiday sales update on 10 Dec, but ABC reported on 18 Nov, two days after the card, and cut its outlook; the stock fell 15.2% the next day while SPY fell 0.4%.", what_the_card_missed: "The report date was public.", lesson: "Check the next report date before entering.", evidence: [{ date: "2026-11-18", source: "benzinga", headline: "ABC cuts full-year outlook" }] };
    expect(parseLossReview(JSON.stringify(ok)).cause).toBe("earnings_not_planned");
    expect(() => parseLossReview(JSON.stringify({ ...ok, cause: "bad luck" }))).toThrow(/validation/);
    expect(LOSS_REVIEW_SCHEMA.properties.cause.enum).toEqual(Object.keys(CAUSES));
  });
  it("counts reviews by cause, and has its own phone-alert switch", () => {
    expect(causeCounts([{ cause: "earnings_not_planned", knowable: "yes" }, { cause: "earnings_not_planned", knowable: "partly" }, { cause: "market_or_sector", knowable: "no" }])).toEqual([
      { cause: "earnings_not_planned", label: CAUSES.earnings_not_planned, n: 2, knowable: 1, partly: 1 }, { cause: "market_or_sector", label: CAUSES.market_or_sector, n: 1, knowable: 0, partly: 0 },
    ]);
    expect(PUSH_IDS).toContain("lossreview");
  });
});
