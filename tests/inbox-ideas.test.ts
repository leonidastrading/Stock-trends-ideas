import { describe, expect, it } from "vitest";
import { ageBucket, DIMENSIONS, fate, funnel, toIdeaRec, type IdeaRec } from "@/lib/scout/inbox-report";
import { authorKey, domainOf, fileMetaFromText, ideaRows, normalType, splitObservation, typeOfDomain } from "@/lib/scout/inbox-ideas";
import { mergeSameStock, mergeWithPlan } from "@/lib/scout/dedupe";
import type { ImportItem } from "@/lib/scout/importer";
import type { IdeaResult } from "@/lib/scout/scoring";

const item = (o: Partial<ImportItem>): ImportItem => ({ observation: "Something changed at the company", term: "An idea", kind: "event", tickers: [], source: "bot", ...o });
const meta = { path: "inbox/2026-11-20-alpha.json", sha: "s1", repo: "me/bot", bytes: 900, via: "block" as const, readAt: "2026-11-20T15:00:00.000Z", kind: "inbox" as const };
const bot = (p: string) => p.split("/").pop()!.replace(/^\d{4}-\d{2}-\d{2}-/, "").replace(/\.\w+$/, "");

describe("inbox ideas, one row each", () => {
  it("keeps every idea in file order, with where it came from and the merge the import applies", () => {
    const items = [
      item({ term: "Chip ban", tickers: ["NVDA"], direction: "short", author: "@SomeAnalyst", source_type: "Twitter", source_url: "https://x.com/someanalyst/status/1", published_at: "2026-11-19", sources: ["https://www.reuters.com/a", "https://sec.gov/x"] }),
      item({ term: "Chip ban 2", tickers: ["NVDA"], direction: "short", observation: "More at https://youtu.be/abc ." }),
      item({ term: "Coffee", tickers: ["SBUX"] }),
    ];
    const text = JSON.stringify({ bot: "alpha-v2", generated_at: "2026-11-20T13:00:00Z", ideas: [] });
    const rows = ideaRows(items, meta, text, bot);
    expect(rows.map((r) => [r.ideaNo, r.mergedInto, r.importTerm])).toEqual([[1, null, "inbox: Chip ban"], [2, 1, "inbox: Chip ban"], [3, null, "inbox: Coffee"]]);
    expect(rows[0]).toMatchObject({ bot: "alpha", botDeclared: "alpha-v2", generatedAt: "2026-11-20T13:00:00Z", fileName: "2026-11-20-alpha.json", fileExt: "json", author: "@SomeAnalyst", authorKey: "someanalyst", sourceType: "x", publishedAt: "2026-11-19", recorded: "at read" });
    expect(rows[0].sourceDomains).toEqual(["reuters.com", "sec.gov", "x.com"]);
    expect(rows[0].sourceTypes).toEqual(["x", "news", "filing"]);
    expect(rows[1]).toMatchObject({ sourceType: "youtube", sourceDomains: ["youtu.be"] });
    expect(rows[2]).toMatchObject({ sourceType: null, sourceTypes: [], author: null });
  });

  it("merges exactly as the import does", () => {
    const items = [item({ term: "A", tickers: ["X"], direction: "long" }), item({ term: "B", tickers: ["Y"] }), item({ term: "C", tickers: ["X"] }), item({ term: "D", tickers: [] })];
    const { merged, into } = mergeWithPlan(items);
    expect(into).toEqual([0, 1, 0, 3]);
    expect(merged.map((m) => m.term)).toEqual(mergeSameStock(items).map((m) => m.term));
  });

  it("reads links, platforms, declared types, authors and file headers", () => {
    expect(domainOf("https://www.youtube.com/watch?v=1")).toBe("youtube.com");
    expect(domainOf("not a link")).toBeNull();
    expect(typeOfDomain("old.reddit.com")).toBe("reddit");
    expect(typeOfDomain("www.sec.gov")).toBe("filing");
    expect(typeOfDomain("fda.gov")).toBe("government");
    expect(typeOfDomain("example.org")).toBeNull();
    expect([normalType("YouTube"), normalType("tweet"), normalType("8-K"), normalType("press"), normalType("weird"), normalType("")]).toEqual(["youtube", "x", "filing", "press_release", "other", null]);
    expect(authorKey("  @Meet  Kevin ")).toBe("meet kevin");
    expect(fileMetaFromText("not json")).toEqual({ bot: null, generatedAt: null });
    expect(splitObservation('Widgets up 20%. (From the inbox document "a"; an idea from the bot; sources: https://a.com/1, https://b.com/2.)')).toEqual({ text: "Widgets up 20%.", sources: ["https://a.com/1", "https://b.com/2"] });
  });
});

describe("inbox results", () => {
  const rec = (o: Partial<IdeaRec>): IdeaRec => toIdeaRec({ id: 1, file_path: "inbox/f.json", file_sha: "s", file_name: "f.json", file_ext: "json", bot: "alpha", read_at: "2026-11-20T15:00:00Z", via: "block", idea_no: 1, merged_into: null, term: "t", recorded: "at read", ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), v])) });
  const res = (cardId: number, excess: number, closed = true) => ({ cardId, excess, closed, ret: excess, spyRet: 0, sectorRet: null, excessSector: null, exitDate: closed ? "2026-11-25" : null }) as unknown as IdeaResult;

  it("runs each group through the funnel and counts a merged card once", () => {
    const ideas = [
      rec({ id: 1, author: "A", authorKey: "a", cardId: 10, cardStatus: "promoted" }),
      rec({ id: 2, author: "A", authorKey: "a", ideaNo: 2, mergedInto: 1, cardId: 10, cardStatus: "promoted" }),
      rec({ id: 3, author: "B", authorKey: "b", ideaNo: 3, lastOutcome: "rejected", lastReason: "no ticker" }),
      rec({ id: 4, author: null, ideaNo: 4, cardId: 11, cardStatus: "late" }),
      rec({ id: 5, author: null, ideaNo: 5, lastOutcome: "capped" }),
    ];
    const results = new Map([[10, res(10, 0.05)], [11, res(11, -0.02, false)]]);
    const rows = funnel(ideas, results, DIMENSIONS.find((d) => d.id === "author")!.keys);
    const a = rows.find((r) => r.key === "a")!, none = rows.find((r) => r.key === "not given")!;
    expect(a).toMatchObject({ ideas: 2, merged: 1, researched: 1, cards: 1, promoted: 1, closed: 1, wins: 1, banked: 50 });
    expect(none).toMatchObject({ ideas: 2, cards: 1, late: 1, queued: 1, tracked: 1, closed: 0, inPlay: -20 });
    expect(rows.find((r) => r.key === "b")).toMatchObject({ rejected: 1, researched: 1, cards: 0 });
    expect(ideas.map(fate)).toEqual(["card", "merged", "rejected", "card", "queued"]);
  });

  it("buckets how old the source was when the file arrived", () => {
    expect(ageBucket(rec({ publishedAt: "2026-11-20", readAt: "2026-11-20T15:00:00Z" }))).toBe("under a day old");
    expect(ageBucket(rec({ publishedAt: "2026-11-15" }))).toBe("3-7 days old");
    expect(ageBucket(rec({}))).toBe("publication date not given");
  });
});
