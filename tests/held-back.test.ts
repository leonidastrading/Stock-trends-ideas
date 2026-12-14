import { describe, expect, it } from "vitest";
import { heldBackResult, heldBackStats } from "@/lib/scout/held-back";

const bars = [{ date: "2026-12-01", c: 100 }, { date: "2026-12-05", c: 90 }, { date: "2026-12-12", c: 80 }, { date: "2026-12-20", c: 70 }];

describe("held-back cards read as if taken", () => {
  it("a short closes at the last close on or before its time limit", () => {
    const r = heldBackResult({ entryDate: "2026-12-01", entryPrice: 100, direction: "short" }, 10, bars, "2026-12-30");
    expect(r).toMatchObject({ deadlineDate: "2026-12-11", exitDate: "2026-12-05", exitPrice: 90, closed: true });
    expect(r.ret).toBeCloseTo(0.1);
  });
  it("a running one reads the latest close, and none before the first bar", () => {
    const r = heldBackResult({ entryDate: "2026-12-01", entryPrice: 100, direction: "long" }, 60, bars, "2026-12-14");
    expect(r).toMatchObject({ exitDate: "2026-12-12", closed: false });
    expect(r.ret).toBeCloseTo(-0.2);
    expect(heldBackResult({ entryDate: "2026-12-21", entryPrice: 100, direction: "long" }, 30, bars, "2026-12-21").ret).toBeNull();
  });
  it("groups by player and side", () => {
    const a = heldBackResult({ entryDate: "2026-12-01", entryPrice: 100, direction: "short" }, 10, bars, "2026-12-30");
    const b = heldBackResult({ entryDate: "2026-12-01", entryPrice: 100, direction: "short" }, 60, bars, "2026-12-14");
    expect(heldBackStats([{ player: "Scout", direction: "short", r: a }, { player: "Scout", direction: "short", r: b }])).toEqual([{ player: "Scout", side: "short", calls: 2, closed: 1, meanClosed: expect.closeTo(0.1), shareRight: 1, meanOpen: expect.closeTo(0.2) }]);
  });
});
