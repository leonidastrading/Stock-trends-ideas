import { describe, expect, it, vi } from "vitest";

// One idea never finishes (HANG); the others take 10 ms each.
vi.mock("@/lib/scout/research", () => ({
  researchCandidate: (input: { term: string }) => input.term.includes("HANG") ? new Promise(() => undefined) : new Promise((r) => setTimeout(() => r({ outcome: "rejected", reason: "test" }), 10)),
}));

describe("an import call's time limits", () => {
  it("records what is done at the give-up time, marks the stuck idea cut off and leaves unstarted ideas to hand on", async () => {
    const { runImport, importItemSchema } = await import("@/lib/scout/importer");
    const item = (t: string, tk: string) => importItemSchema.parse({ observation: `${t} obs`, term: t, kind: "event", tickers: [tk], source: "you" });
    const items = [item("HANG aa", "AAA"), item("bb", "BBB"), item("cc", "CCC"), item("dd", "DDD"), item("ee", "EEE")];
    const left: typeof items = [];
    const t0 = Date.now();
    const out = await runImport(items, {} as never, "x", 2, undefined, null, { stopStarting: t0 + 25, giveUp: t0 + 120, left });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(out.find((r) => r.term === "HANG aa")?.outcome).toBe("error");
    expect(out.find((r) => r.term === "HANG aa")?.reason).toMatch(/cut off/);
    expect(out.filter((r) => r.outcome === "rejected").length + left.length).toBe(4);
    expect(left.length).toBeGreaterThan(0);
  });
});

describe("a big file's batches", () => {
  it("are cut into pieces of twelve, all sent from the first call", async () => {
    const { chunks } = await import("@/lib/scout/import-route");
    expect(chunks(Array.from({ length: 30 }, (_, i) => i), 12).map((c) => c.length)).toEqual([12, 12, 6]);
    expect(chunks([], 12)).toEqual([]);
  });
});

describe("the Inbox track record", () => {
  it("shows each idea's latest result when it was sent again", async () => {
    const { latestPerIdea } = await import("@/lib/scout/inbox-record");
    const run = (id: number, startedAt: string, results: Array<{ term: string; outcome: string; reason?: string }>) => ({ id, startedAt, finishedAt: startedAt, status: "ok", detail: { results } }) as never;
    const got = latestPerIdea([
      run(2, "2026-12-16T11:00:00Z", [{ term: "inbox: A", outcome: "rejected", reason: "duplicate" }]),
      run(1, "2026-12-16T04:41:00Z", [{ term: "inbox: A", outcome: "error", reason: "not started" }, { term: "inbox: B", outcome: "card: promoted" }]),
    ]);
    expect(got.map((r) => [r.term, r.outcome])).toEqual([["inbox: B", "card: promoted"], ["inbox: A", "rejected"]]);
  });
});
