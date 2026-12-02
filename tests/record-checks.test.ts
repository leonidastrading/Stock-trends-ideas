import { describe, expect, it } from "vitest";
import { lastQuoteBefore } from "../lib/alpaca";
import { alpacaDetail } from "../lib/scout/price-sanity";
import { changedVerdicts } from "../lib/scout/record-checks";
import { readSchwabQuote, schwabBorrow } from "../lib/sources/schwab";

describe("Schwab quotes and borrow", () => {
  const entry = { quote: { bidPrice: 152.05, askPrice: 152.1, lastPrice: 152.08, quoteTime: Date.parse("2026-12-01T15:41:07Z") }, reference: { description: "Entegris", isShortable: true, isHardToBorrow: false, htbRate: 0, exchange: "Q" } };
  it("reads the bid, ask, last and borrow flags, keeping the borrow fields as sent", () => {
    expect(readSchwabQuote("ENTG", entry)).toMatchObject({ bid: 152.05, ask: 152.1, last: 152.08, quoteTime: "2026-12-01T15:41:07.000Z", shortable: true, hardToBorrow: false, htbRate: 0, borrowFields: { isShortable: true, isHardToBorrow: false, htbRate: 0 } });
    expect(readSchwabQuote("X", {})).toBeNull();
  });
  it("turns Schwab's flags into the scout's borrow reading, with the source named", () => {
    expect(schwabBorrow(readSchwabQuote("KRE", entry)!)).toEqual({ reading: "easy", detail: "Schwab: isShortable=true, isHardToBorrow=false, htbRate=0" });
    expect(schwabBorrow(readSchwabQuote("X", { quote: { bidPrice: 1 }, reference: { isShortable: true, isHardToBorrow: true } })!)?.reading).toBe("hard");
    expect(schwabBorrow(readSchwabQuote("X", { quote: { bidPrice: 1 }, reference: { isShortable: false } })!)?.reading).toBe("not shortable");
    // No flag at all: no reading from Schwab (Alpaca is asked instead).
    expect(schwabBorrow(readSchwabQuote("X", { quote: { bidPrice: 1 }, reference: {} })!)).toBeNull();
    expect(alpacaDetail({ shortable: false })).toBe("Alpaca: shortable=false, borrow_status=?, easy_to_borrow=?");
  });
});

describe("market quote at a live entry", () => {
  it("takes the last real quote at or before the entry", () => {
    const at = new Date("2026-12-01T15:41:07Z");
    expect(lastQuoteBefore([
      { t: "2026-12-01T15:40:30Z", bp: 152.0, ap: 152.1 }, { t: "2026-12-01T15:41:05Z", bp: 152.04, ap: 152.09 },
      { t: "2026-12-01T15:41:06Z", bp: 0, ap: 152.1 }, { t: "2026-12-01T15:41:08Z", bp: 151, ap: 151.2 },
    ], at)).toEqual({ bid: 152.04, ask: 152.09, t: "2026-12-01T15:41:05Z" });
    expect(lastQuoteBefore([], at)).toBeNull();
  });
});

describe("verdict log", () => {
  it("logs a card's verdict when it first appears and again only when it changes", () => {
    const last = new Map([[1, { scored: true, reason: null, board: "leaderboard" }], [2, { scored: false, reason: "not entered yet", board: "not scored" }]]);
    const now = [
      { cardId: 1, scored: true, reason: null, board: "leaderboard", storyOf: 1, versionId: 9 },
      { cardId: 2, scored: false, reason: "repeat of card #1 (same player, stock and direction within the story window)", board: "leaderboard", storyOf: 1, versionId: 9 },
      { cardId: 3, scored: true, reason: null, board: "leaderboard", storyOf: 3, versionId: 9 },
    ];
    expect(changedVerdicts(now, last).map((v) => v.cardId)).toEqual([2, 3]);
  });
});
