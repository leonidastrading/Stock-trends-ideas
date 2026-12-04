import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setQuerierForTests } from "@/lib/db";
import type { CallModel } from "@/lib/scout/llm";
import * as store from "@/lib/scout/store";
import { catchUpState, drainQueue, enqueue, isYours, nextBatch, queueRows, researchKey, workOrder } from "@/lib/scout/catchup";
import { listRequests, settleCappedRequests, startRequest, tracked } from "@/lib/scout/research-requests";
import { OUT_OF_TIME, researchCandidate } from "@/lib/scout/research";

const emptyRss: typeof fetch = async () => new Response("<rss></rss>", { status: 200 });

describe("nothing is skipped when the daily AI budget runs out (PGlite)", () => {
  let pg: PGlite;
  beforeAll(() => {
    pg = new PGlite();
    setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
  });
  afterAll(() => setQuerierForTests(null));

  const day1 = new Date("2026-11-19T20:00:00Z"); // 3 PM ET
  const day2 = new Date("2026-11-20T13:00:00Z"); // 8 AM ET, after the reset

  it("an idea the cap turns away is queued, and does not count as tried", async () => {
    const settings = await store.loadSettings();
    await store.logLlmCall({ etDate: "2026-11-19", model: settings.model, purpose: "research", usage: { input_tokens: 1, output_tokens: 1 }, costUsd: settings.dailyCapUsd + 1, ok: true });
    const never: CallModel = async () => { throw new Error("the model must not be called over the cap"); };
    const r = await researchCandidate({ origin: "scout", term: "insider: ACME CEO buys", kindHint: "event", tickersHint: ["ACME"], observation: null }, { sources: [], callModel: never, now: day1, env: {} as NodeJS.ProcessEnv, fetchImpl: emptyRss, data: null } as never);
    expect(r.outcome).toBe("capped");
    expect(r.outcome !== "card" && r.reason).toMatch(/^waiting: daily LLM cap reached .*queued, researched as soon as there is budget again \(a higher daily cap in Settings, or the midnight ET reset\)/);
    const waiting = await queueRows("pending");
    expect(waiting.map((w) => [w.kind, (w.payload as { term: string }).term])).toEqual([["research", "insider: ACME CEO buys"]]);
    // Asking again the same day does not queue it twice, and the cooldown does not treat it as done.
    await researchCandidate({ origin: "scout", term: "insider: ACME CEO buys", kindHint: "event", tickersHint: ["ACME"], observation: null }, { sources: [], callModel: never, now: day1, env: {} as NodeJS.ProcessEnv, fetchImpl: emptyRss, data: null } as never);
    expect(await queueRows("pending")).toHaveLength(1);
    expect([...(await store.recentTerms(30))]).not.toContain("insider: acme ceo buys");
  });

  it("an idea a run has no time left for is queued the same way", async () => {
    const before = (await queueRows("pending")).length;
    const never: CallModel = async () => { throw new Error("the model must not be called when the run is out of time"); };
    const r = await researchCandidate({ origin: "scout", term: "story: LATE CORP late", kindHint: "event", tickersHint: ["LATE"], observation: null }, { sources: [], callModel: never, now: day2, env: {} as NodeJS.ProcessEnv, fetchImpl: emptyRss, data: null, startBy: Date.now() - 1 } as never);
    expect(r.outcome).toBe("capped");
    expect(r.outcome !== "card" && r.reason).toBe(OUT_OF_TIME);
    const waiting = await queueRows("pending");
    expect(waiting).toHaveLength(before + 1);
    expect((waiting.at(-1)!.payload as { term: string }).term).toBe("story: LATE CORP late");
  });

  it("after the reset the queue is worked through, oldest first; while still capped it waits", async () => {
    await pg.query(`DELETE FROM catchup_queue`);
    await enqueue("rumor_doc", "dump-1", { text: "Posters claim ACME will lose its biggest customer next week, according to a supplier thread.", source: "dump.zip" });
    let calls = 0;
    const model: CallModel = async ({ purpose }) => {
      calls++;
      if (purpose === "rumor_check") return { text: JSON.stringify({ results: [] }), stopReason: "end_turn", modelServed: "m", usage: { input_tokens: 1, output_tokens: 1 }, costUsd: 0 };
      return { text: JSON.stringify({ rumors: [{ claim: "Posters claim ACME will lose its biggest customer", tickers: ["ACME"], direction: "short", category: "corporate", specificity: 3, timeframe: "next week", confirm: "an 8-K", source: "", quote: "" }] }), stopReason: "end_turn", modelServed: "m", usage: { input_tokens: 1, output_tokens: 1 }, costUsd: 0.01 };
    };
    const deps = { sources: [], callModel: model, env: {} as NodeJS.ProcessEnv, fetchImpl: emptyRss, data: null };
    // Still the capped day: nothing runs, nothing is lost.
    expect(await drainQueue({ ...deps, now: day1 } as never)).toMatch(/^0 caught up; 1 wait for budget/);
    expect(calls).toBe(0);
    // The next morning: it is read.
    const res = await drainQueue({ ...deps, now: day2 } as never);
    expect(res).toMatch(/^1 caught up/);
    expect(await queueRows("pending")).toHaveLength(0);
    expect((await queueRows("done"))[0].result).toBe("1 rumors");
  });

  it("research you asked for stays open while it waits for budget, and gets its result when the queue runs it", async () => {
    await pg.query(`DELETE FROM catchup_queue`);
    const day3 = new Date("2026-11-23T20:00:00Z"), day4 = new Date("2026-11-24T14:00:00Z");
    const settings = await store.loadSettings();
    await store.logLlmCall({ etDate: "2026-11-23", model: settings.model, purpose: "research", usage: { input_tokens: 1, output_tokens: 1 }, costUsd: settings.dailyCapUsd + 1, ok: true });
    const never: CallModel = async () => { throw new Error("the model must not be called over the cap"); };
    const input = { origin: "human" as const, term: "goog googl, I think will lead ai revolution", kindHint: null, tickersHint: [], observation: "goog googl, I think will lead ai revolution" };
    const base = { sources: [], env: {} as NodeJS.ProcessEnv, fetchImpl: emptyRss, data: null };
    const out = await tracked({ term: input.term, from: { label: "Research tab", url: "/research" } }, async () => {
      const r = await researchCandidate(input, { ...base, callModel: never, now: day3 } as never);
      return { outcome: r.outcome, reason: r.outcome === "card" ? undefined : r.reason };
    });
    expect(out.outcome).toBe("capped");
    const [item] = await queueRows("pending");
    expect(item.key).toBe(researchKey(input));
    // Not closed as failed: waiting, tied to the queue item, with the reason.
    let row = (await listRequests()).find((r) => r.term === input.term)!;
    expect([row.status, row.finishedAt]).toEqual(["queued", null]);
    expect(row.reason).toMatch(/daily LLM cap reached .*as soon as there is budget again/);
    // A request closed as "capped: ..." before rows were tied to the queue is matched by its words.
    const oldId = await startRequest({ term: input.term });
    await pg.query(`UPDATE research_requests SET status = 'error', reason = 'capped: waiting: daily LLM cap reached ($10.01 of $10); queued', finished_at = now() WHERE id = $1`, [oldId]);
    expect(await catchUpState(day3)).toEqual({ waiting: 1, room: false });
    // The cap is raised the same evening: there is room at once, no waiting for midnight.
    await store.saveSettings({ ...settings, dailyCapUsd: settings.dailyCapUsd + 50 });
    expect(await catchUpState(day3)).toEqual({ waiting: 1, room: true });
    await store.saveSettings(settings);
    // The queue runs it (here the next day, with a model that answers nonsense, so no card): both rows get that result.
    const nonsense: CallModel = async () => ({ text: "not a card", stopReason: "end_turn", modelServed: "m", usage: { input_tokens: 1, output_tokens: 1 }, costUsd: 0 });
    expect(await drainQueue({ ...base, callModel: nonsense, now: day4 } as never)).toMatch(/^1 caught up/);
    const rows = (await listRequests()).filter((r) => r.term === input.term);
    expect(rows).toHaveLength(2);
    for (row of rows) {
      expect(row.status).not.toBe("queued");
      expect(row.finishedAt).not.toBeNull();
      expect(row.reason ?? "").not.toMatch(/^capped/);
    }
    expect(await queueRows("pending")).toHaveLength(0);
  });

  it("a request closed as capped whose idea the queue already researched gets that result", async () => {
    const mk = async (term: string, result: string) => {
      const id = await startRequest({ term });
      await pg.query(`UPDATE research_requests SET status = 'error', reason = 'capped: waiting: daily LLM cap reached ($10.01 of $10); queued', finished_at = created_at WHERE id = $1`, [id]);
      await pg.query(`INSERT INTO catchup_queue (kind, key, payload, status, done_at, result) VALUES ('research', $1, $2, 'done', now() + interval '8 minutes', $3)`, [`human:${term}:`, JSON.stringify({ origin: "human", term, tickersHint: [] }), result]);
      return id;
    };
    const a = await mk("old idea with a card", "card #77: promoted"), b = await mk("old idea without one", "rejected: too late: the move is over");
    expect(await settleCappedRequests()).toBe(2);
    const byId = new Map((await listRequests()).map((r) => [r.id, r]));
    expect([byId.get(a)!.status, byId.get(a)!.cardId, byId.get(a)!.cardStatus, byId.get(a)!.reason]).toEqual(["card", 77, "promoted", null]);
    expect([byId.get(b)!.status, byId.get(b)!.cardId, byId.get(b)!.reason]).toEqual(["rejected", null, "rejected: too late: the move is over"]);
    expect(await settleCappedRequests()).toBe(0);
  });

  it("the queue is worked with what you asked for first, a few different stocks side by side", () => {
    const row = (id: number, kind: "research" | "rumor_doc" | "job", payload: unknown) => ({ id, kind, payload });
    const items = [
      row(1, "research", { origin: "scout", term: "a", tickersHint: ["AAA"] }),
      row(2, "job", { job: "dots" }),
      row(3, "research", { origin: "scout", term: "a again", tickersHint: ["aaa", "BBB"] }),
      row(4, "research", { origin: "scout", term: "c", tickersHint: ["CCC"] }),
      row(5, "research", { origin: "human", term: "no ticker", tickersHint: [] }),
      row(6, "research", { origin: "scout", term: "uploaded", tickersHint: ["DDD"], requestId: 9 }),
      row(7, "research", { origin: "scout", term: "e", tickersHint: ["EEE"] }),
    ];
    expect(items.map(isYours)).toEqual([false, false, false, false, true, true, false]);
    const ordered = workOrder(items);
    expect(ordered.map((x) => x.id)).toEqual([5, 6, 1, 2, 3, 4, 7]);
    // An idea with no ticker runs alone; then three different stocks together (the second idea on AAA waits a round); a job runs alone.
    expect(nextBatch(ordered).map((x) => x.id)).toEqual([5]);
    expect(nextBatch(ordered.slice(1)).map((x) => x.id)).toEqual([6, 1, 4]);
    expect(nextBatch([items[1], items[2]]).map((x) => x.id)).toEqual([2]);
    expect(nextBatch([])).toEqual([]);
  });
});
