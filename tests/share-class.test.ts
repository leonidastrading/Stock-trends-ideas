import { describe, expect, it } from "vitest";
import { companyKey } from "@/lib/scout/tickers";
import { duplicateOf, repeatCards } from "@/lib/scout/dedupe";
import { pickReactions } from "@/lib/scout/earnings-reactions";

describe("one company, several share classes", () => {
  it("is one stock", () => {
    expect(["HEI", "HEI.A", "hei-a", "$HEI.A"].map(companyKey)).toEqual(["HEI", "HEI", "HEI", "HEI"]);
    expect([companyKey("GOOGL"), companyKey("BRK.B"), companyKey("FOXA"), companyKey("AAPL")]).toEqual(["GOOG", "BRK", "FOX", "AAPL"]);
  });
  it("blocks a second class of a stock already called, and scores it once", () => {
    const existing = [{ cardId: 1134, createdAt: "2026-12-16T13:32:38Z", symbol: "HEI", direction: "long" as const, player: "scout_earnings" as never, open: true }];
    expect(duplicateOf(existing, { origin: "scout", term: "earnings reaction: HEI.A -6.0% after its 2026-12-15 report", symbol: "HEI.A", direction: "long" })?.cardId).toBe(1134);
    const cards = [
      { id: 1134, createdAt: "2026-12-16T13:32:38Z", origin: "scout" as const, primaryTicker: "HEI", direction: "long" as const },
      { id: 1135, createdAt: "2026-12-16T13:33:24Z", origin: "scout" as const, primaryTicker: "HEI.A", direction: "long" as const },
    ];
    expect([...repeatCards(cards, new Map())]).toEqual([[1135, 1134]]);
  });
  it("researches one class of a company's earnings move", () => {
    expect(pickReactions([{ symbol: "HEI", pct: -6.6 }, { symbol: "HEI.A", pct: -6.0 }, { symbol: "XYZ", pct: 8 }]).map((r) => r.symbol)).toEqual(["XYZ", "HEI"]);
  });
});
