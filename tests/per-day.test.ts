import { describe, expect, it } from "vitest";
import { perDay } from "@/lib/scout/per-day";

describe("ideas per day", () => {
  it("counts each day in the range, empty days included, and ignores days outside it", () => {
    expect(perDay(["2026-12-02", "2026-12-04", "2026-12-04", "2026-11-20"], "2026-12-01", "2026-12-04")).toEqual([
      { date: "2026-12-01", n: 0 }, { date: "2026-12-02", n: 1 }, { date: "2026-12-03", n: 0 }, { date: "2026-12-04", n: 2 },
    ]);
    expect(perDay([], "2026-12-04", "2026-12-04")).toEqual([{ date: "2026-12-04", n: 0 }]);
  });
});
