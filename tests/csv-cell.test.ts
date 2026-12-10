import { describe, expect, it } from "vitest";
import { csvCell, jsonLine } from "../app/api/export/route";

describe("csvCell", () => {
  it("keeps negative numbers as numbers", () => {
    expect(csvCell(-57)).toBe("-57");
    expect(csvCell(0.1234)).toBe("0.1234");
    expect(csvCell(Number.NaN)).toBe("");
  });
  it("still guards text that could run as a formula", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-57")).toBe("'-57");
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell(null)).toBe("");
  });

  it("a JSON line holds every column by name, empty cells as null, and the card in full", () => {
    const line = jsonLine(["card_id", "title", "exit_price", "scored"], [7, "A, \"quoted\" title", "", false], { thesis: "line one\nline two" });
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({ card_id: 7, title: 'A, "quoted" title', exit_price: null, scored: false, card: { thesis: "line one\nline two" } });
  });
});
