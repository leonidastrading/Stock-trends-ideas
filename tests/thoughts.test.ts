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
