import { describe, expect, it } from "vitest";
import { IMPORT_BATCH, splitBatch } from "@/lib/scout/import-route";
import { itemOfRow } from "@/lib/scout/inbox-ideas";
import { trackRecord } from "@/lib/scout/inbox-record";
import type { ImportItem } from "@/lib/scout/importer";

const idea = (i: number, ticker = `T${i}`): ImportItem => ({ term: `Idea number ${i}`, observation: `Company ${i} said on 2026-12-01 that orders doubled.`, kind: "event", tickers: [ticker], source: "bot" });

describe("a file with more ideas than one call researches", () => {
  it("nothing is cut: the first 12 run here and every other idea is handed on", () => {
    const { mine, rest } = splitBatch(Array.from({ length: 40 }, (_, i) => idea(i + 1)));
    expect(mine).toHaveLength(IMPORT_BATCH);
    expect(rest).toHaveLength(28);
    expect([...mine, ...rest].map((x) => x.term)).toEqual(Array.from({ length: 40 }, (_, i) => `Idea number ${i + 1}`));
    // The call that takes the rest splits again, down to nothing.
    expect(splitBatch(rest).rest).toHaveLength(16);
    expect(splitBatch(Array.from({ length: 12 }, (_, i) => idea(i + 1))).rest).toEqual([]);
  });

  it("two angles on one stock are merged before the split, so they never land in different calls", () => {
    const items = [idea(1, "NVDA"), ...Array.from({ length: 12 }, (_, i) => idea(i + 2)), idea(99, "NVDA")];
    const { mine, rest } = splitBatch(items);
    expect(mine.length + rest.length).toBe(13);
    expect(mine[0].observation).toMatch(/Also in the same document \(Idea number 99\)/);
  });

  it("the Inbox tab adds up every run of the file", () => {
    const file = { path: "inbox/2026-12-04-youtube.json", sha: "abc" };
    const run = (id: number, at: string, done: string | null, n: number) => ({ id, startedAt: at, finishedAt: done, status: done ? "ok" : "running", error: null, detail: { label: "2026-12-04-youtube", file, results: Array.from({ length: n }, (_, i) => ({ term: `inbox: ${id}-${i}`, outcome: "rejected" })) } });
    const files = [{ path: file.path, readAt: "2026-12-04T15:20:00Z", result: { via: "block", ideas: 40 } }];
    const done = trackRecord(files, [run(1, "2026-12-04T15:20:05Z", "2026-12-04T15:24:00Z", 12), run(2, "2026-12-04T15:20:06Z", "2026-12-04T15:25:00Z", 12), run(3, "2026-12-04T15:20:07Z", "2026-12-04T15:23:00Z", 16)]);
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ ideas: 40, researchStatus: "ok", researchedAt: "2026-12-04T15:25:00Z" });
    expect(done[0].outcomes).toHaveLength(40);
    // While one run is still going the file is not shown as done.
    const going = trackRecord(files, [run(1, "2026-12-04T15:20:05Z", "2026-12-04T15:24:00Z", 12), run(2, "2026-12-04T15:20:06Z", null, 0)]);
    expect(going[0]).toMatchObject({ researchStatus: "running", researchedAt: null });
  });

  it("a stored idea goes back to research as it was read", () => {
    const it = itemOfRow({ term: "Coinbase retail slump", observation: "Robinhood said volume fell 48%.", kind: "second_order", tickers: ["COIN"], direction: "short", author: "Meet Kevin", source_url: "https://youtu.be/x", sources: [], horizon_days: null, company: null });
    expect(it).toMatchObject({ term: "Coinbase retail slump", tickers: ["COIN"], direction: "short", source: "bot", author: "Meet Kevin" });
    expect(itemOfRow({ term: "x", observation: "" })).toBeNull();
  });
});
