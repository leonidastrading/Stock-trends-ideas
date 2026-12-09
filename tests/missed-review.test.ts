import { describe, expect, it } from "vitest";
import { buildMissedPrompt, closedPct, MISSED_CAUSES, MISSED_REVIEW_SCHEMA, parseMissedReview, type MissedInputs } from "../lib/scout/missed-review";
import { pricePath } from "../lib/scout/loss-review";
import { buildLessonsInput, checkLessons, lessonsText, LESSONS_SCHEMA } from "../lib/scout/lessons";
import type { DailyBarRow } from "../lib/scout/store";

const bar = (symbol: string, date: string, c: number): DailyBarRow => ({ symbol, date, o: c, h: c, l: c, c, v: 1 });
const sym = [bar("MOD", "2026-11-16", 131.51), bar("MOD", "2026-11-18", 136), bar("MOD", "2026-11-19", 139.99), bar("MOD", "2026-12-05", 205), bar("MOD", "2026-12-07", 208.9)];
const spy = sym.map((b) => bar("SPY", b.date, 500));
const xli = sym.map((b) => bar("XLI", b.date, 100));

describe("missed-move review", () => {
  it("signs the closed trade's result by direction", () => {
    expect(closedPct("long", 131.51, 139.99)).toBe(6.4);
    expect(closedPct("short", 100, 90)).toBe(10);
  });
  const inputs: MissedInputs = {
    card: { id: 50, createdAt: "2026-11-14T20:30:00Z", direction: "long", primaryTicker: "MOD", sector: "industrials", status: "promoted", timeLimitDays: 30,
      card: { title: "MOD data-center cooling", thesis: "Long MOD", kind: "b2b", origin: "scout", observation: "Orders rising", evidence: [], tickers: [{ symbol: "MOD", company: "Modine" }], why_not_priced: "Not in estimates", lateness: { news_stories_30d: 2, stock_move_30d_pct: 4, stock_move_90d_pct: 9, already_obvious: false }, catalyst: { what: "Investor Day", date: "2026-11-18" }, direction: "long", invalidation: "Orders fall", time_limit_days: 30, scores: { novelty: 6, materiality: 5, breadth_of_evidence: 4, lateness: 7 }, confidence: 55, unknowns: [] } as never },
    entry: { date: "2026-11-16", price: 131.51 }, exit: { date: "2026-11-19", price: 139.99, reason: "catalyst", pct: 6.4 }, best: { date: "2026-12-07", pct: 58.8 }, deadline: "2026-12-16",
    path: pricePath("long", { date: "2026-11-16", price: 131.51 }, sym, spy, xli, "2026-12-07"), sectorEtf: "XLI",
    earnings: { report: null, basis: null, daysFromCard: null, insideLimit: null, play: null },
    headlines: [{ ts: "2026-12-05T13:00:00Z", headline: "Modine to sell unit", source: "benzinga" }], web: [],
  };
  it("shows the model the close, the best point after it and the headlines", () => {
    const t = buildMissedPrompt(inputs, "2026-12-09");
    expect(t).toContain("Card #50, written 2026-11-14: LONG MOD");
    expect(t).toContain("Closed 2026-11-19 at 139.99 (catalyst): 6.4%.");
    expect(t).toContain("Best point since the entry: 58.8% on 2026-12-07, after the trade closed. Left on the table: 52.4 points.");
    expect(t).toContain("(trade closed)");
    expect(t).toContain("- 2026-12-05 [benzinga] Modine to sell unit");
  });
  it("accepts only the listed causes and keeps the schema in step", () => {
    const ok = { cause: "closed_on_catalyst", knowable_when_written: "partly", paragraph: "x".repeat(60), what_the_card_missed: "The later deal.", lesson: "none", evidence: [] };
    expect(parseMissedReview(JSON.stringify(ok)).cause).toBe("closed_on_catalyst");
    expect(() => parseMissedReview(JSON.stringify({ ...ok, cause: "luck" }))).toThrow(/validation/);
    expect(MISSED_REVIEW_SCHEMA.properties.cause.enum).toEqual(Object.keys(MISSED_CAUSES));
    expect(LESSONS_SCHEMA.properties.lessons.items.properties.cause.enum).toContain("time_limit_too_short");
  });
  it("lets a lesson be drawn from missed moves and losses together", () => {
    const reply = JSON.stringify({ lessons: [{ rule: "Set the time limit past the deal the card names.", applies_when: "a card on a pending deal", cause: "time_limit_too_short", loser_ids: [1], missed_ids: [50, 99], winner_ids: [] }] });
    const out = checkLessons(reply, [1], [], [50]);
    expect(out[0].loserIds).toEqual([1]);
    expect(out[0].missedIds).toEqual([50]);
    const input = buildLessonsInput([], [], "2026-12-09", [{ cardId: 50, exitPct: 6.4, bestPct: 58.8, cause: "closed_on_catalyst", knowable: "partly", missed: "The deal.", lesson: "Name the deal.", card: null }]);
    expect(input).toContain("#50  | closed 6.4%, best +58.8%");
    const block = lessonsText(null, "MOD", [], [{ cardId: 50, direction: "long", entryDate: "2026-11-16", exitPct: 6.4, bestPct: 58.8, bestDate: "2026-12-07", cause: "closed_on_catalyst", paragraph: "It sold a unit.", lesson: "none" }]);
    expect(block).toContain("MOD: what the scout's earlier card on this stock left on the table");
  });
});
