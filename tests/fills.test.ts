import { describe, expect, it } from "vitest";
import { fillProblem, netPositions, slippageBps } from "../lib/scout/fills";
import type { Fill } from "../lib/scout/store";

let id = 0;
const fill = (o: Partial<Fill>): Fill => ({ id: ++id, accountId: 1, cardId: null, symbol: "AAA", side: "buy", qty: 10, price: 100, fees: 1, orderAt: "2026-11-02T14:30:00Z", filledAt: `2026-11-02T14:${String(30 + id).padStart(2, "0")}:00Z`, borrow: null, accountValue: 50_000, note: null, recordedAt: "", ...o });

describe("live fills", () => {
  it("nets fills per account and symbol by average cost", () => {
    const [p] = netPositions([fill({ qty: 10, price: 100 }), fill({ qty: 10, price: 110 }), fill({ side: "sell", qty: 5, price: 120 })], new Map([["AAA", 125]]));
    expect(p).toMatchObject({ shares: 15, avgCost: 105, realized: 75, fees: 3, fills: 3, unrealized: 300 });
  });
  it("handles a short and its cover, and a flip through zero", () => {
    const [p] = netPositions([fill({ side: "short", qty: 10, price: 50, borrow: "easy" }), fill({ side: "cover", qty: 15, price: 40 })]);
    expect(p.shares).toBe(5);
    expect(p.realized).toBe(100);
    expect(p.avgCost).toBe(40);
  });
  it("measures slippage against the paper entry (positive is worse)", () => {
    expect(slippageBps("buy", 101, 100)).toBe(100);
    expect(slippageBps("short", 99, 100)).toBe(100);
    expect(slippageBps("buy", 99.5, 100)).toBe(-50);
  });
  it("says why a fill cannot be recorded", () => {
    const ok = { side: "buy", qty: 1, price: 10, fees: 0, orderAt: "2026-11-02T14:30:00Z", filledAt: "2026-11-02T14:31:00Z", borrow: null, symbol: "AAA" };
    expect(fillProblem(ok)).toBeNull();
    expect(fillProblem({ ...ok, side: "short" })).toMatch(/borrow/);
    expect(fillProblem({ ...ok, filledAt: "2026-11-02T14:29:00Z" })).toMatch(/before the order/);
    expect(fillProblem({ ...ok, qty: 0 })).toMatch(/quantity/);
  });
});
