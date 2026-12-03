import { describe, expect, it } from "vitest";
import { breakingArticles, isPolymarketUrl, isPriceLevel, isSports, marketLine, PM_BREAKING, type GammaMarket } from "../lib/sources/polymarket-breaking";
import { hoursBetweenReads, SITES } from "../lib/scout/sites";

const m = (over: Partial<GammaMarket> = {}): GammaMarket => ({
  question: "Jensen Huang out as Nvidia CEO by March 31?", slug: "huang-out-march", outcomes: '["Yes","No"]', outcomePrices: '["0.215","0.785"]',
  oneDayPriceChange: 0.06, oneWeekPriceChange: 0.11, volume24hr: 151_599, endDate: "2027-03-31T00:00:00Z", description: "Resolves Yes if he resigns.",
  events: [{ slug: "jensen-huang-out", title: "Jensen Huang out as Nvidia CEO?" }], ...over,
});
const now = new Date("2026-12-03T18:30:00Z");

describe("Polymarket as a followed website", () => {
  it("knows its own addresses", () => {
    expect(isPolymarketUrl("https://polymarket.com/predictions?_c=breaking")).toBe(true);
    expect(isPolymarketUrl("https://www.polymarket.com/")).toBe(true);
    expect(isPolymarketUrl("https://notpolymarket.com/")).toBe(false);
    expect(isPolymarketUrl("not a url")).toBe(false);
  });

  it("writes a market's odds now, a day ago, the move and the money", () => {
    expect(marketLine(m())).toBe('"Jensen Huang out as Nvidia CEO by March 31?": 22% yes now, 16% a day ago (+6 points in a day, +11 in a week); $152k traded in 24 hours; resolves by 2027-03-31');
    expect(marketLine(m({ outcomePrices: "bad" }))).toBeNull();
  });

  it("keeps markets that moved 5 points on enough money, and leaves sports out", () => {
    const rows = [
      m(),
      m({ question: "small move", slug: "a", oneDayPriceChange: 0.03, events: [{ slug: "a", title: "A" }] }),
      m({ question: "thin", slug: "b", volume24hr: 9_000, events: [{ slug: "b", title: "B" }] }),
      m({ question: "Chiefs vs. Rams", slug: "c", sportsMarketType: "moneyline", oneDayPriceChange: 0.5, events: [{ slug: "c", title: "C" }] }),
      m({ question: "game", slug: "d", gameStartTime: "2026-12-04 01:15:00+00", oneDayPriceChange: -0.5, events: [{ slug: "d", title: "D" }] }),
      m({ question: "closed", slug: "e", closed: true, events: [{ slug: "e", title: "E" }] }),
    ];
    expect(isSports(rows[3])).toBe(true);
    const out = breakingArticles(rows, now);
    expect(out.map((a) => a.url)).toEqual(["https://polymarket.com/event/jensen-huang-out?moved=2026-12-03"]);
    expect(out[0].title).toBe("Prediction market odds moved: Jensen Huang out as Nvidia CEO? (+6 points in a day, now 22%)");
    expect(out[0].summary).toContain("Odds are what traders are betting with real money, not facts");
    expect(out[0].summary).toContain("- \"Jensen Huang out as Nvidia CEO by March 31?\": 22% yes now");
    expect(out[0].summary).toContain("How the top market resolves: Resolves Yes if he resigns.");
    expect(PM_BREAKING.minMovePts).toBe(5);
  });

  it("leaves out bets on where a quoted price will be, and keeps other price questions", () => {
    expect(isPriceLevel(m({ question: "Will the price of Bitcoin be above $56,000 on December 4?" }))).toBe(true);
    expect(isPriceLevel(m({ question: "Will Bitcoin dip to $47,500 in December?" }))).toBe(true);
    expect(isPriceLevel(m({ question: "Will Ethereum hit $1,250 by December 31, 2026?" }))).toBe(true);
    expect(isPriceLevel(m({ question: "Will the average Ornn B200 rental price in March 2027 be above $9.50?" }))).toBe(false);
    expect(isPriceLevel(m({ question: "US x Iran Effective Ceasefire by November 30?" }))).toBe(false);
    expect(isPriceLevel(m())).toBe(false);
    expect(breakingArticles([m({ question: "Will Bitcoin dip to $47,500 in December?", slug: "p", oneDayPriceChange: 0.4, events: [{ slug: "btc", title: "BTC" }] })], now)).toEqual([]);
  });

  it("groups an event's markets into one article, biggest move first, and counts a fall like a rise", () => {
    const ladder = (q: string, slug: string, change: number) => m({ question: q, slug, oneDayPriceChange: change, events: [{ slug: "pm-israel", title: "Prime Minister of Israel after the next election?" }] });
    const out = breakingArticles([ladder("Will Eizenkot be next?", "x1", 0.32), m(), ladder("Will Netanyahu be next?", "x2", -0.66), ladder("Will Eizenkot be next?", "x1", 0.32)], now);
    expect(out).toHaveLength(2);
    expect(out[0].url).toBe("https://polymarket.com/event/pm-israel?moved=2026-12-03");
    expect(out[0].title).toContain("(-66 points in a day");
    expect(out[0].summary.match(/^- /gm)).toHaveLength(2);
    expect(out[0].summary.indexOf("Netanyahu")).toBeLessThan(out[0].summary.indexOf("Eizenkot"));
  });

  it("an event that moves again on a later day is a new article", () => {
    expect(breakingArticles([m()], new Date("2026-12-04T15:00:00Z"))[0].url).toBe("https://polymarket.com/event/jensen-huang-out?moved=2026-12-04");
  });

  it("is read every 4 hours; other sites once a day", () => {
    expect(hoursBetweenReads("https://polymarket.com/predictions?_c=breaking")).toBe(4);
    expect(hoursBetweenReads("https://example.com/news")).toBe(SITES.everyHours);
  });
});
