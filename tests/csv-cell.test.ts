import { describe, expect, it } from "vitest";
import { csvCell } from "../app/api/export/route";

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
});
