import { describe, expect, it } from "vitest";
import { excursion, shortTarget } from "@/lib/scout/excursion";

const bar = (date: string, o: number, h: number, l: number, c: number) => ({ symbol: "X", date, o, h, l, c, v: 1 }) as never;

describe("the side rule", () => {
  it("covers a short at 10% when it trades there, and at the open when it gaps past", () => {
    const e = { date: "2026-12-01", price: 100 };
    expect(shortTarget(e, [bar("2026-12-01", 100, 101, 95, 96), bar("2026-12-02", 96, 97, 89, 90)], false)).toEqual({ date: "2026-12-02", fill: 90, gap: false });
    expect(shortTarget(e, [bar("2026-12-01", 100, 101, 95, 96), bar("2026-12-02", 50, 52, 48, 51)], false)).toEqual({ date: "2026-12-02", fill: 50, gap: true });
    expect(shortTarget(e, [bar("2026-12-01", 100, 101, 95, 96)], false)).toBeNull();
    // A mid-session entry day: only the close came after the entry.
    expect(shortTarget({ date: "2026-12-01", price: 100 }, [bar("2026-12-01", 120, 120, 80, 99)], true)).toBeNull();
  });
  it("records it with every call: a gap-down short keeps its whole gain, a long is held to the latest close", () => {
    const short = excursion("short", { date: "2026-12-01", price: 100 }, [bar("2026-12-01", 100, 101, 95, 96), bar("2026-12-02", 50, 52, 48, 51), bar("2026-12-03", 51, 70, 50, 65)])!;
    expect([short.sidePct, short.sideDate, short.sideGap, short.heldPct]).toEqual([50, "2026-12-02", true, 35]);
    const long = excursion("long", { date: "2026-12-01", price: 100 }, [bar("2026-12-01", 100, 112, 99, 111), bar("2026-12-02", 111, 115, 80, 82)])!;
    expect([long.sidePct, long.sideDate, long.maxGainPct, long.maxLossPct]).toEqual([-18, null, 15, -20]);
  });
});
