import { describe, expect, it } from "vitest";
import { borrowProblem, mgmtHeadline, mgmtLeads, parseVerdict, worstDayPct } from "@/lib/scout/mgmt-doubt";
import { playerOf } from "@/lib/scout/scoreboard";

describe("the management-doubt desk", () => {
  it("reads management headlines and passes over the rest", () => {
    for (const h of ["Acme CEO resigns effective immediately; no successor named", "Widget Co CFO departs for rival Gadget Inc", "Board ousts founder and chief executive over misconduct", "Former executive sues Foo Corp over safety cover-up", "Founder doubles down on $20 billion bet on robotaxis"]) expect(mgmtHeadline(h), h).toBe(true);
    for (const h of ["Acme beats on earnings, raises guidance", "Director buys 10,000 shares", "Acme names new head of marketing"]) expect(mgmtHeadline(h), h).toBe(false);
  });
  it("leads: single-company items from the last 26 hours, an 8-K only with item 5.02", () => {
    const now = new Date("2026-12-13T20:00:00Z");
    const n = (id: number, headline: string, source = "benzinga", summary = "", symbols = ["ACME"], ts = "2026-12-13T15:00:00Z") => ({ id, ts, headline, summary, symbols, source, url: "https://x" });
    const got = mgmtLeads([n(1, "Acme CEO resigns effective immediately"), n(2, "8-K", "SEC 8-K", "SEC filing, items 5.02, 9.01."), n(3, "8-K", "SEC 8-K", "SEC filing, items 2.02."), n(4, "Acme CEO resigns", "benzinga", "", ["ACME", "FOO"]), n(5, "Acme CEO resigns", "benzinga", "", ["ACME"], "2026-12-11T15:00:00Z")], now);
    expect(got.map((x) => x.id).sort()).toEqual([1, 2]);
  });
  it("the biggest one-day fall, counting the latest price", () => {
    expect(worstDayPct([100, 98, 55, 54])).toBeCloseTo(-43.9, 1);
    expect(worstDayPct([100, 101])).toBe(0);
  });
  it("borrow: at least 100,000 shares and a fee of 10% a year or less (Schwab sends the fee negative)", () => {
    const q = (qty: number, rate: number, shortable = true) => ({ shortable, htbRate: rate, borrowFields: { htbQuantity: qty, htbRate: rate } });
    expect(borrowProblem(q(2_000_000, 0))).toBeNull();
    expect(borrowProblem(q(40_000, 0))).toMatch(/40,000 shares to borrow, under 100,000/);
    expect(borrowProblem(q(500_000, -49))).toMatch(/borrow fee 49% a year, over 10%/);
    expect(borrowProblem(q(500_000, 0, false))).toMatch(/not shortable/);
    expect(borrowProblem(undefined)).toMatch(/no borrow reading/);
  });
  it("a card needs a quote found word for word in the text; no trade is an answer", () => {
    const text = "On December 12, the Board terminated John Smith as Chief Executive Officer, effective immediately. No successor has been named.";
    const v = (quote: string, verdict = "card") => JSON.stringify({ verdict, grade: "unplanned exit", quote, reason: `The board removed the CEO "effective immediately" with "no successor" named.`, skip_reason: "" });
    expect(parseVerdict(v("terminated John Smith as Chief Executive Officer, effective immediately"), text).verdict).toBe("card");
    expect(parseVerdict(v("the CEO was fired for fraud"), text)).toMatchObject({ verdict: "no_trade", skip_reason: expect.stringMatching(/quote is not in the text/) });
    expect(parseVerdict(v("", "no_trade"), text).verdict).toBe("no_trade");
  });
  it("its cards count for their own player, by the term's tag", () => {
    expect(playerOf("scout", "mgmt-doubt: ACME unplanned exit")).toBe("scout_mgmt");
  });
});
