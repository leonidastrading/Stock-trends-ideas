import { describe, expect, it } from "vitest";
import { byStockCount, cardsPerStock } from "@/lib/scout/per-day";

describe("Ideas: cards on the stock", () => {
  const card = (primaryTicker: string, direction: "long" | "short", createdAt: string) => ({ primaryTicker, direction, createdAt });
  const cards = [card("NVDA", "long", "2026-12-01"), card("AMD", "long", "2026-12-02"), card("NVDA", "short", "2026-12-03"), card("MU", "long", "2026-12-04"), card("NVDA", "long", "2026-12-05"), card("AMD", "short", "2026-12-06")];

  it("counts each stock's cards with its longs and shorts", () => {
    expect(cardsPerStock(cards).get("NVDA")).toEqual({ n: 3, long: 2, short: 1 });
    expect(cardsPerStock(cards).get("MU")).toEqual({ n: 1, long: 1, short: 0 });
  });

  it("puts the stock with the most cards first, keeps a stock's cards together and newest first", () => {
    const counts = cardsPerStock(cards);
    expect(cards.slice().sort(byStockCount(counts)).map((c) => `${c.primaryTicker} ${c.createdAt.slice(8)}`)).toEqual(["NVDA 05", "NVDA 03", "NVDA 01", "AMD 06", "AMD 02", "MU 04"]);
    expect(cards.slice().sort(byStockCount(counts, -1)).map((c) => c.primaryTicker)).toEqual(["MU", "AMD", "AMD", "NVDA", "NVDA", "NVDA"]);
  });
});
