import { describe, expect, it } from "vitest";
import { GROUPS, zipName } from "@/lib/downloads";

describe("the downloads zip", () => {
  it("names each file by its group and label, uniquely, with the right extension", () => {
    const taken = new Set<string>();
    expect(zipName("Cards", "Every card (CSV)", "/api/export", taken)).toBe("cards/every-card.csv");
    expect(zipName("Cards", "Every card, full text (JSON Lines)", "/api/export?format=jsonl", taken)).toBe("cards/every-card-full-text.jsonl");
    expect(zipName("Cards", "Every card (CSV)", "/api/export", taken)).toBe("cards/every-card-2.csv");
    const all = new Set<string>();
    const names = GROUPS.flatMap((g) => g.items.map(([href, label]) => zipName(g.title, label, href, all)));
    expect(new Set(names).size).toBe(names.length);
  });
});
