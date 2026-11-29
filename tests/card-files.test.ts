import { describe, expect, it } from "vitest";
import { botOf, fileUrl, linksFromLog, matchPending, uploadName } from "@/lib/scout/card-files";
import { importResearchInput, provenanceOf, type ImportItem } from "@/lib/scout/importer";
import { sourceFile } from "@/lib/scout/import-route";

const item = (o: Partial<ImportItem> = {}): ImportItem => ({ observation: "Widget demand doubles at ACME", term: "Widget demand", kind: "event", tickers: ["ACME"], source: "bot", ...o });

describe("card source files", () => {
  it("keeps the exact inbox file with each imported idea, outside the prompt", () => {
    const input = importResearchInput(item(), "2026-11-20-alpha", { kind: "inbox", repo: "me/bot", path: "inbox/2026-11-20-alpha.json", sha: "abc123" });
    expect(input.provenance).toEqual({ kind: "inbox", path: "inbox/2026-11-20-alpha.json", sha: "abc123", repo: "me/bot", label: "2026-11-20-alpha", term: "inbox: Widget demand" });
    expect(input.observation).not.toContain("abc123");
  });

  it("names the kind of source when there is no file", () => {
    expect(provenanceOf(item({ source: "you" }), "pasted 2026-11-20").kind).toBe("pasted");
    expect(provenanceOf(item({ source: "you" }), "uploaded report.pdf 2026-11-20").kind).toBe("upload");
    expect(provenanceOf(item({ source: "site" }), "Some blog").kind).toBe("site");
    expect(provenanceOf(item({ source: "host" }), "2026-11-20").kind).toBe("stream");
  });

  it("reads the file the inbox posts to the import, and ignores anything else", () => {
    expect(sourceFile({ repo: "me/bot", path: "inbox/a.json", sha: "abc" })).toEqual({ kind: "inbox", repo: "me/bot", path: "inbox/a.json", sha: "abc" });
    expect(sourceFile({ sha: "abc" })).toBeNull();
    expect(sourceFile("inbox/a.json")).toBeNull();
    expect(sourceFile(undefined)).toBeNull();
  });

  it("links older cards to their file from the import log, by label and time", () => {
    const files = [
      { path: "inbox/2026-11-20-alpha.json", sha: "s1", readAt: "2026-11-20T14:00:00.000Z", result: { via: "block", ideas: 2 } },
      { path: "inbox/2026-11-21-beta.pdf", sha: "s2", readAt: "2026-11-21T14:00:00.000Z", result: { via: "twin of 2026-11-21-beta.json" } },
      { path: "inbox/2026-11-21-beta.json", sha: "s3", readAt: "2026-11-21T14:00:00.000Z", result: { via: "model", ideas: 1 } },
      { path: "inbox/2026-11-22-gamma.json", sha: "s4", readAt: "2026-11-22T14:00:00.000Z", result: { error: "bad file" } },
    ];
    const runs = [
      { id: 1, startedAt: "2026-11-20T14:00:30.000Z", detail: { label: "2026-11-20-alpha", results: [{ term: "inbox: A", outcome: "card: promoted", cardId: 10 }, { term: "inbox: B", outcome: "capped" }] } },
      { id: 2, startedAt: "2026-11-21T14:01:00.000Z", detail: { label: "2026-11-21-beta", results: [{ term: "inbox: C", outcome: "rejected" }] } },
      { id: 3, startedAt: "2026-11-23T10:00:00.000Z", detail: { label: "uploaded report.pdf 2026-11-23", results: [{ term: "Chips", outcome: "card: late", cardId: 30 }] } },
      { id: 4, startedAt: "2026-11-24T10:00:00.000Z", detail: { label: "2026-11-24-alpha", file: { path: "inbox/2026-11-24-alpha.json", sha: "s9" }, results: [{ term: "inbox: D", outcome: "card: promoted", cardId: 40 }] } },
    ];
    const { links, pending } = linksFromLog(files, runs);
    expect(links).toEqual([
      { kind: "inbox", path: "inbox/2026-11-24-alpha.json", sha: "s9", label: "2026-11-24-alpha", cardId: 40, term: "inbox: D" },
      { kind: "inbox", path: "inbox/2026-11-20-alpha.json", sha: "s1", label: "2026-11-20-alpha", cardId: 10, term: "inbox: A" },
      { kind: "upload", path: "report.pdf", sha: null, label: "uploaded report.pdf 2026-11-23", cardId: 30, term: "Chips" },
    ]);
    expect(pending).toEqual([{ kind: "inbox", path: "inbox/2026-11-20-alpha.json", sha: "s1", label: "2026-11-20-alpha", term: "inbox: B", after: "2026-11-20T14:00:30.000Z" }]);
  });

  it("matches a queued idea to the first card logged later under its term, within the window", () => {
    const pending = [{ kind: "inbox" as const, path: "inbox/a.json", sha: "s1", label: "a", term: "inbox: B", after: "2026-11-20T14:00:00.000Z" }];
    const cards = [
      { term: "inbox: b", cardId: 5, createdAt: "2026-11-19T00:00:00.000Z" },
      { term: "inbox: b", cardId: 12, createdAt: "2026-11-21T06:00:00.000Z" },
      { term: "inbox: b", cardId: 13, createdAt: "2026-11-22T06:00:00.000Z" },
    ];
    expect(matchPending(pending, cards, new Set()).map((l) => l.cardId)).toEqual([12]);
    expect(matchPending(pending, cards, new Set([12])).map((l) => l.cardId)).toEqual([13]);
    expect(matchPending(pending, [{ term: "inbox: b", cardId: 14, createdAt: "2026-12-30T00:00:00.000Z" }], new Set())).toEqual([]);
  });

  it("reads the bot from the file name and links to the exact version", () => {
    expect(botOf("inbox/2026-11-20-alpha-bot.json")).toBe("alpha-bot");
    expect(botOf("inbox/2026-11-20T09-30-news_digest.md")).toBe("news_digest");
    expect(botOf("inbox/weekly notes.txt")).toBe("weekly notes");
    expect(uploadName("uploaded My report.pdf 2026-11-23")).toBe("My report.pdf");
    expect(fileUrl({ kind: "inbox", filePath: "inbox/a b.json", repo: null, fileSha: "s1" })).toBe("/inbox/doc?path=inbox%2Fa%20b.json&sha=s1");
    expect(fileUrl({ kind: "upload", filePath: "x.pdf", repo: null, fileSha: null })).toBeNull();
  });
});
