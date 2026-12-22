import { describe, expect, it } from "vitest";
import { importItemSchema, originOf, outletOf, provenanceOf } from "@/lib/scout/importer";

describe("the original source of an idea", () => {
  it("is taken from the idea's own fields, the outlet from its link", () => {
    expect(outletOf("https://www.reuters.com/x", "news")).toBe("reuters.com");
    expect(outletOf(null, "youtube")).toBe("youtube");
    const it = importItemSchema.parse({ observation: "Insiders bought shares", term: "insider buys", tickers: ["ABC"], source: "you", author: "Jane Doe", source_url: "https://www.example.com/a", published_at: "2026-12-20", source_type: "news" });
    expect(originOf(it)).toEqual({ outlet: "example.com", author: "Jane Doe", url: "https://www.example.com/a", publishedAt: "2026-12-20" });
    expect(provenanceOf(it, "uploaded biotech.pdf 2026-12-21", { kind: "upload", path: "biotech.pdf", sha: "s", repo: null }).origin?.author).toBe("Jane Doe");
    expect(originOf(importItemSchema.parse({ observation: "Plain idea text", term: "plain", tickers: [], source: "you" }))).toBeNull();
  });
});
