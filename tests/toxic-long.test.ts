import { describe, expect, it } from "vitest";
import { applyGates, TOXIC_LONG_NOTE } from "@/lib/scout/card";

const card = (direction: "long" | "short", origin: "scout" | "human") => ({
  kind: "event", title: "Insiders buy after the dip", origin, direction, thesis: "t", observation: "o", why_not_priced: "w",
  tickers: [{ symbol: "ABC", company: "ABC Corp", why: "w", sector: "health", revenue_share_pct: 100, share_is_estimate: false }],
  evidence: [{ source: "edgar", metric: "m", value: "v", change_vs_12m: "n/a", as_of: "2026-12-20" }],
  scores: { novelty: 3, lateness: 3, materiality: 3, breadth_of_evidence: 3 }, lateness: { news_stories_30d: 1, stock_move_30d_pct: 0, stock_move_90d_pct: 0, already_obvious: false },
}) as never;
const measured = { newsStories30d: 1, stockMove30dPct: 0, stockMove90dPct: 0, hasPrices: true, lastClose: 20 } as never;
const deal = { filed: "2026-12-01", form: "8-K", url: "https://www.sec.gov/x" };

describe("no scout long on a stock with a recent variable-price financing", () => {
  it("holds back a scout long, not a short or a hand-picked long", () => {
    const g = applyGates(card("long", "scout"), measured, { toxicDeal: deal });
    expect(g.status).toBe("not_promoted");
    expect(g.notes.some((n) => n.startsWith(TOXIC_LONG_NOTE))).toBe(true);
    expect(applyGates(card("long", "scout"), measured, { toxicDeal: null }).status).toBe("promoted");
    expect(applyGates(card("long", "human"), measured, { toxicDeal: deal }).status).toBe("promoted");
  });
});
