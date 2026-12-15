import { describe, expect, it } from "vitest";
import { firstTouch } from "@/lib/scout/excursion";

const b = (date: string, o: number, h: number, l: number, c: number) => ({ symbol: "X", date, o, h, l, c, v: 1 });

describe("up 10% before down 10%", () => {
  const bars = [b("2026-12-01", 100, 104, 97, 102), b("2026-12-02", 102, 111, 101, 108), b("2026-12-03", 108, 109, 85, 88)];
  it("a long that rose 10% first, a short that lost 10% first", () => {
    expect(firstTouch("long", { date: "2026-12-01", price: 100 }, bars)).toEqual({ hit: "gain", date: "2026-12-02" });
    expect(firstTouch("short", { date: "2026-12-01", price: 100 }, bars)).toEqual({ hit: "loss", date: "2026-12-02" });
  });
  it("a day that reached both, neither yet, and a mid-session entry day read at its close only", () => {
    expect(firstTouch("long", { date: "2026-12-01", price: 100 }, [b("2026-12-01", 100, 111, 89, 100)])).toEqual({ hit: "both", date: "2026-12-01" });
    expect(firstTouch("long", { date: "2026-12-01", price: 100 }, bars.slice(0, 1))).toEqual({ hit: null, date: null });
    // Entered at 95 mid-session on a day whose high was 111: the day counts only at its close (102: +7.4%).
    expect(firstTouch("long", { date: "2026-12-01", price: 95 }, [b("2026-12-01", 100, 111, 94, 102)])).toEqual({ hit: null, date: null });
  });
});
