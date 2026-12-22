import { describe, expect, it } from "vitest";
import { botOf, fileUrl, linksFromLog, matchPending, uploadName } from "@/lib/scout/card-files";
import { importResearchInput, provenanceOf, type ImportItem } from "@/lib/scout/importer";
import { sourceFile } from "@/lib/scout/import-route";

const item = (o: Partial<ImportItem> = {}): ImportItem => ({ observation: "Widget demand doubles at ACME", term: "Widget demand", kind: "event", tickers: ["ACME"], source: "bot", ...o });

describe("card source files", () => {
  it("keeps the exact inbox file with each imported idea, outside the prompt", () => {
    const input = importResearchInput(item(), "2026-11-20-alpha", { kind: "inbox", repo: "me/bot", path: "inbox/2026-11-20-alpha.json", sha: "abc123" });
    expect(input.provenance).toEqual({ kind: "inbox", path: "inbox/2026-11-20-alpha.json", sha: "abc123", repo: "me/bot", label: "2026-11-20-alpha", term: "inbox: Widget demand", origin: null });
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

describe("a card's source from its own record", () => {
  const files = [
    { path: "inbox/2026-11-20-alpha.json", sha: "old", readAt: "2026-11-19T10:00:00.000Z", result: { via: "block", ideas: 1 } },
    { path: "inbox/2026-11-20-alpha.json", sha: "new", readAt: "2026-11-20T10:00:00.000Z", result: { via: "block", ideas: 1 } },
    { path: "inbox/2026-11-20-alpha.json", sha: "later", readAt: "2026-11-25T10:00:00.000Z", result: { via: "block", ideas: 1 } },
  ];
  const card = (o: object) => ({ cardId: 1, origin: "human" as const, createdAt: "2026-11-20T12:00:00.000Z", term: null, observation: null, sourceLabel: null, ...o });

  it("finds an inbox card's file by the name in its observation, the version read before the card", async () => {
    const { sourceFromRecord } = await import("@/lib/scout/card-files");
    const r = sourceFromRecord(card({ term: "inbox: Widgets", observation: 'Widgets. (From the inbox document "2026-11-20-alpha"; an idea from the bot.)' }), files, "me/bot");
    expect(r).toMatchObject({ kind: "inbox", filePath: "inbox/2026-11-20-alpha.json", fileSha: "new", repo: "me/bot", label: "2026-11-20-alpha", matched: "from the card's own record" });
    expect(sourceFromRecord(card({ term: "inbox: Widgets", observation: "no name here" }), files, "me/bot")).toMatchObject({ kind: "inbox", filePath: null });
  });

  it("names the desk, the stream file, a website, a paste or a note", async () => {
    const { sourceFromRecord } = await import("@/lib/scout/card-files");
    expect(sourceFromRecord(card({ origin: "scout", term: "story: chip ban" }), [], null)).toMatchObject({ kind: "scout", label: "Scout · story desk (News scan)" });
    expect(sourceFromRecord(card({ term: "stream host: GPU", observation: "x (From the 2026-11-20 daily stream file; the stream host's idea.)" }), [], null)).toMatchObject({ kind: "stream", label: "Stream file · host (2026-11-20)" });
    expect(sourceFromRecord(card({ origin: "scout", term: "site: new plant", observation: "x (From Acme Blog; an idea the scout read.)" }), [], null)).toMatchObject({ kind: "site", label: "Acme Blog" });
    expect(sourceFromRecord(card({ term: "GPU", observation: "x (From an idea in text Vadim pasted in.)" }), [], null).kind).toBe("pasted");
    expect(sourceFromRecord(card({ term: "GPU", observation: "I saw lines at the store", sourceLabel: "Your note" }), [], null).kind).toBe("note");
    expect(sourceFromRecord(card({ term: "GPU", sourceLabel: "Dots" }), [], null)).toMatchObject({ kind: "note", label: "sent to research from Dots" });
  });
});

describe("job waits", () => {
  it("leave two minutes of slack so an hourly job is not skipped by a check a few seconds early", async () => {
    const { slackMin } = await import("@/lib/scout/jobs");
    expect([slackMin(60), slackMin(10), slackMin(5), slackMin(4)]).toEqual([58, 8, 5, 4]);
  });
});

describe("bot aliases", () => {
  it("Josh Answers' files group as one source whatever they are named", () => {
    expect(botOf("inbox/2026-11-28-youtube.json")).toBe("youtube-tradingfraternity");
    expect(botOf("inbox/2026-11-30-youtube-stockmarket.json")).toBe("youtube-tradingfraternity");
    expect(botOf("inbox/2026-12-01-youtube-tradingfraternity.json")).toBe("youtube-tradingfraternity");
    expect(botOf("inbox/2026-11-28-youtube-meetkevin.json")).toBe("youtube-meetkevin");
  });
});
