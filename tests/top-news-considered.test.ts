import { describe, expect, it } from "vitest";
import { considered } from "@/lib/scout/top-news";

const pick = { at: "2026-11-29T15:00:00.000Z", symbols: ["ACME", "SPY"] };
const card = (o: object) => ({ id: 1, createdAt: "2026-11-29T16:00:00.000Z", status: "promoted", primaryTicker: "ACME", tickers: ["ACME"], ...o });
const cand = (o: object) => ({ createdAt: "2026-11-29T16:00:00.000Z", tickersHint: ["ACME"], outcome: "rejected", reason: "late: priced in", cardId: null, ...o });

describe("has the scout already considered a top story", () => {
  it("finds a card on the story's own stock from shortly before the headline on", () => {
    expect(considered(pick, [card({})], [])).toEqual({ kind: "card", cardId: 1, status: "promoted" });
    expect(considered(pick, [card({ createdAt: "2026-11-29T04:00:00.000Z" })], [])).toEqual({ kind: "card", cardId: 1, status: "promoted" });
    expect(considered(pick, [card({ createdAt: "2026-11-28T20:00:00.000Z" })], [])).toBeNull();
    expect(considered(pick, [card({ primaryTicker: "OTHER", tickers: ["OTHER", "ACME"] })], [])).toMatchObject({ kind: "card" });
  });

  it("finds research that made no card, but not one turned away by the budget", () => {
    expect(considered(pick, [], [cand({})])).toEqual({ kind: "read", reason: "late: priced in", at: "2026-11-29T16:00:00.000Z" });
    expect(considered(pick, [], [cand({ reason: "waiting: daily LLM cap reached ($5.00 of $5); queued" })])).toBeNull();
  });

  it("ignores index funds and stories with no stock of their own", () => {
    expect(considered({ at: pick.at, symbols: ["SPY"] }, [card({ primaryTicker: "SPY", tickers: ["SPY"] })], [])).toBeNull();
    expect(considered({ at: pick.at, symbols: [] }, [card({})], [])).toBeNull();
  });
});
