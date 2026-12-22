import { describe, expect, it } from "vitest";
import { csvCell, jsonLine } from "../app/api/export/route";

describe("csvCell", () => {
  it("keeps negative numbers as numbers", () => {
    expect(csvCell(-57)).toBe("-57");
    expect(csvCell(0.1234)).toBe("0.1234");
    expect(csvCell(Number.NaN)).toBe("");
    // Numeric columns arrive from the database as text: still numbers, so a loss is not quoted into blank text.
    expect([csvCell("-5.3"), csvCell("12"), csvCell("-0.58"), csvCell("1e-7")]).toEqual(["-5.3", "12", "-0.58", "1e-7"]);
  });
  it("still guards text that could run as a formula", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-1+cmd|' /C calc'!A0")).toBe("'-1+cmd|' /C calc'!A0");
    expect(csvCell("+SUM(A1)")).toBe("'+SUM(A1)");
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell(null)).toBe("");
  });

  it("a JSON line holds every column by name, empty cells as null, and the card in full", () => {
    const line = jsonLine(["card_id", "title", "exit_price", "scored"], [7, "A, \"quoted\" title", "", false], { thesis: "line one\nline two" });
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({ card_id: 7, title: 'A, "quoted" title', exit_price: null, scored: false, card: { thesis: "line one\nline two" } });
  });
});
