import { describe, expect, it } from "vitest";
import { isScenario } from "@/lib/scout/scenario";

describe("a what-if question", () => {
  it("is told apart from a lead with facts", () => {
    expect(isScenario("if usa starts a war with cuba what stocks are going to be affected to the upside")).toBe(true);
    expect(isScenario("What if the Fed cuts 50 bps in January?")).toBe(true);
    expect(isScenario("which companies benefit from a weaker dollar")).toBe(true);
    expect(isScenario("Nike's China sales fell 17% last quarter and the stock is flat")).toBe(false);
  });
});
