import { describe, expect, it } from "vitest";
import { marksOf, markStats } from "@/lib/scout/desk-marks";

const day = (i: number) => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10);
describe("desk marks", () => {
  it("enters at the open after a filing and marks the 5th, 10th, 20th and 60th close against SPY", () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({ date: day(i), o: 100 + i, c: 101 + i }));
    const spy = Array.from({ length: 30 }, (_, i) => ({ date: day(i), o: 500, c: 505 }));
    const m = marksOf({ desk: "insider", key: "a", symbol: "X", side: "long", from: day(0) }, bars, spy)!;
    expect([m.entryDate, m.entryPrice]).toEqual([day(1), 101]);
    expect(m.ret).toEqual([4.95, 9.9, 19.8, null]);
    expect(m.spy).toEqual([1, 1, 1, null]);
    const s = marksOf({ desk: "drift", key: "b", symbol: "X", side: "short", from: day(0), entry: { date: day(0), price: 100 } }, bars, spy)!;
    expect(s.ret[0]).toBe(-5);
  });
  it("totals each desk against SPY, signed the trade's way", () => {
    const row = (side: "long" | "short", r: number, spy: number) => ({ desk: "drift" as const, key: "k", symbol: "X", side, entryDate: "2026-01-05", entryPrice: 1, ret: [r, null, null, null], spy: [spy, null, null, null], note: null });
    const [d] = markStats([row("short", 3, -1), row("short", -2, 1)]);
    expect(d.byMark[0]).toEqual({ n: 2, mean: 0.5, vsSpy: 0.5, beat: 0.5 });
  });
});
