import { describe, expect, it } from "vitest";
import { FREEZE } from "../config/freeze";
import { versionHash, versionSpec } from "../lib/scout/version";
import { freezeStands } from "../lib/scout/freeze";

describe("frozen rules", () => {
  it("the code that shapes a card has not changed since the freeze", () => {
    const now = versionHash(versionSpec("(model from Settings)", "(effort from Settings)"));
    // If this fails, a change touched the prompt, schema, gates, sources or rules. That ends the freeze: either undo
    // it, or start a new freeze on purpose (update FREEZE.codeHash and FREEZE.from together, and say why).
    expect(now, `the rules are frozen since ${FREEZE.from}`).toBe(FREEZE.codeHash);
  });

  it("a freeze recorded before a second freeze of the same day has ended", () => {
    expect(freezeStands("2026-12-01T15:00:00.000Z", "2026-12-01")).toBe(true);
    expect(freezeStands("2026-12-01T15:00:00.000Z", "2026-12-03")).toBe(false);
    expect(freezeStands("2026-12-03T17:05:00.000Z", "2026-12-03")).toBe(true);
    expect(freezeStands("2026-12-03T17:05:00.000Z", "2026-12-03", "2026-12-03T17:14:00Z")).toBe(false);
    expect(freezeStands("2026-12-03T17:30:00.000Z", "2026-12-03", "2026-12-03T17:14:00Z")).toBe(true);
  });
});
