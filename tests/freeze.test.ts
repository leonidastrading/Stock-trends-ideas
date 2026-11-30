import { describe, expect, it } from "vitest";
import { FREEZE } from "../config/freeze";
import { versionHash, versionSpec } from "../lib/scout/version";

describe("frozen rules", () => {
  it("the code that shapes a card has not changed since the freeze", () => {
    const now = versionHash(versionSpec("(model from Settings)", "(effort from Settings)"));
    // If this fails, a change touched the prompt, schema, gates, sources or rules. That ends the freeze: either undo
    // it, or start a new freeze on purpose (update FREEZE.codeHash and FREEZE.from together, and say why).
    expect(now, `the rules are frozen since ${FREEZE.from}`).toBe(FREEZE.codeHash);
  });
});
