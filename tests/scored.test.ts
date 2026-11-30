import { describe, expect, it } from "vitest";
import { notScoredBecause } from "../lib/scout/scored";

const ok = { status: "promoted", hasTrack: true, entered: true, excluded: false, priceUnverified: false, repeatOf: null };
describe("one rule for what is scored", () => {
  it("scores an entered, verified first call", () => expect(notScoredBecause(ok)).toBeNull());
  it("says why everything else is not scored", () => {
    expect(notScoredBecause({ ...ok, status: "not_promoted", hasTrack: false })).toMatch(/shadow entry only/);
    expect(notScoredBecause({ ...ok, entered: false })).toBe("not entered yet");
    expect(notScoredBecause({ ...ok, excluded: true })).toMatch(/wrong security/);
    expect(notScoredBecause({ ...ok, priceUnverified: true })).toBe("price unverified");
    expect(notScoredBecause({ ...ok, repeatOf: 12 })).toMatch(/repeat of card #12/);
  });
});
