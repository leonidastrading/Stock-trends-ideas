import { describe, expect, it } from "vitest";
import { currentTrace, keepThought, withTrace } from "@/lib/scout/thoughts";

describe("thinking trace", () => {
  it("keeps the document while a request is added inside it", async () => {
    expect(currentTrace()).toBeUndefined();
    const t = await withTrace({ doc: "abc" }, () => withTrace({ request: 7 }, async () => currentTrace()));
    expect(t).toEqual({ doc: "abc", request: 7 });
  });
  it("keeps nothing outside a trace (the scout's own scans)", async () => {
    await expect(keepThought("research", "m", "t", "r")).resolves.toBeUndefined();
  });
});

describe("text sent to the model", () => {
  it("replaces half of an emoji left by a length cut, and leaves whole ones alone", async () => {
    const { wellFormed } = await import("@/lib/scout/llm");
    expect(wellFormed("0 🔒 docket".slice(0, 3))).toBe("0 �");
    expect(wellFormed("0 🔒 docket")).toBe("0 🔒 docket");
    expect(() => JSON.parse(JSON.stringify(wellFormed("\uDC00x")))).not.toThrow();
  });
});
