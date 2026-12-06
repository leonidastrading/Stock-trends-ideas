import { describe, expect, it } from "vitest";
import { noRealTrades } from "@/lib/scout/research";

describe("no real trades", () => {
  const bar = (symbol: string, date: string, v: number) => ({ symbol, date, v });
  const since = "2026-11-06";
  it("is true for a stock that traded once but not in the last 30 days (EFTY, halted since Oct 2025)", () => {
    expect(noRealTrades([bar("EFTY", "2025-10-01", 9000), bar("EFTY", "2026-12-04", 0), bar("SPY", "2026-12-04", 5e7)], "EFTY", since)).toBe(true);
    expect(noRealTrades([bar("EFTY", "2025-10-01", 9000)], "EFTY", since)).toBe(true);
  });
  it("is false once anything traded lately, and when no prices could be read at all", () => {
    expect(noRealTrades([bar("EFTY", "2025-10-01", 9000), bar("EFTY", "2026-12-04", 300)], "EFTY", since)).toBe(false);
    expect(noRealTrades([], "EFTY", since)).toBe(false);
  });
});
