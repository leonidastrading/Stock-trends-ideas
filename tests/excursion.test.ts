import { describe, expect, it } from "vitest";
import { brokenSeries, dollars, excursion, intradayEntry, shadowEntry } from "@/lib/scout/excursion";
import type { DailyBarRow } from "@/lib/scout/store";

const bar = (date: string, o: number, h: number, l: number, c: number): DailyBarRow => ({ symbol: "X", date, o, h, l, c, v: 1 });
const bars = [bar("2026-11-02", 100, 104, 98, 102), bar("2026-11-03", 102, 112, 101, 110), bar("2026-11-04", 110, 111, 90, 92), bar("2026-11-05", 92, 95, 91, 94)];

describe("a call as if it never exited", () => {
  it("finds a long's best high and worst low since entry, and the return held to the latest close", () => {
    const x = excursion("long", { date: "2026-11-02", price: 100 }, bars)!;
    expect(x).toMatchObject({ maxGainPct: 12, maxGainDate: "2026-11-03", maxGainPrice: 112, daysToGain: 1, maxLossPct: -10, maxLossDate: "2026-11-04", maxLossPrice: 90, heldPct: -6, throughDate: "2026-11-05", lastClose: 94 });
  });

  it("turns it around for a short", () => {
    const x = excursion("short", { date: "2026-11-02", price: 100 }, bars)!;
    expect(x).toMatchObject({ maxGainPct: 10, maxGainDate: "2026-11-04", maxLossPct: -12, maxLossDate: "2026-11-03", heldPct: 6 });
  });

  it("counts only the close on a mid-session entry day, and ignores bars before entry", () => {
    const x = excursion("long", { date: "2026-11-02", price: 103 }, [bar("2026-11-01", 50, 200, 10, 60), ...bars])!;
    expect(intradayEntry(103, bars[0])).toBe(true);
    expect(x.maxGainPrice).toBe(112);
    expect(x.maxLossPrice).toBe(90);
    const y = excursion("long", { date: "2026-11-05", price: 93 }, bars)!;
    expect(y).toMatchObject({ maxGainPct: 1.08, maxGainDate: "2026-11-05", maxLossPct: 0, maxLossDate: "2026-11-05" });
  });

  it("reports nothing without prices since entry, flags a split-sized gap, and puts it in dollars", () => {
    expect(excursion("long", { date: "2026-12-01", price: 100 }, bars)).toBeNull();
    expect(brokenSeries(bars)).toBeNull();
    expect(brokenSeries([bar("2026-11-02", 100, 101, 99, 100), bar("2026-11-03", 50, 51, 49, 50)])).toMatch(/2026-11-03/);
    expect(dollars(12.5)).toBe(125);
  });

  it("gives a held-back card a shadow entry at the next open after it was written", () => {
    // Written 2026-11-02 at 11:00 ET (16:00 UTC): enters at the next session's open.
    expect(shadowEntry({ id: 1, createdAt: "2026-11-02T16:00:00Z", status: "not_promoted", primaryTicker: "X", direction: "long" }, bars)).toEqual({ date: "2026-11-03", price: 102 });
    // Written before the open: that day's open.
    expect(shadowEntry({ id: 2, createdAt: "2026-11-02T13:00:00Z", status: "not_promoted", primaryTicker: "X", direction: "long" }, bars)).toEqual({ date: "2026-11-02", price: 100 });
  });
});
