import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { query, schemaHash, setQuerierForTests } from "@/lib/db";
import { sampleCard } from "./card.test";
import { countsAsFailure, noteFailure, noteSuccess, resting, RETRY } from "@/lib/scout/retry-guard";

describe("the same failing item is not sent to the model on every run", () => {
  let pg: PGlite;
  const seen: string[] = [];
  beforeAll(() => {
    pg = new PGlite();
    setQuerierForTests({ query: async (text, params) => { seen.push(text); return (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[]; } });
  });
  afterAll(() => setQuerierForTests(null));

  it("counts a cut-off, refused or unreadable reply, but not an empty balance, the cap or a busy API", () => {
    for (const m of ["reply truncated (max_tokens)", "model refused the request", "loss review reply is not valid JSON", "lessons reply failed validation: lessons: Required"]) expect(countsAsFailure(m)).toBe(true);
    for (const m of ["400 Your credit balance is too low to access the Anthropic API", "daily AI cap reached ($5.00 of $5)", "529 Overloaded", "429 rate_limit_error", "Request timed out", "fetch failed"]) expect(countsAsFailure(m)).toBe(false);
  });

  it("rests an item after three failures in a row, and forgets them when it works", async () => {
    expect(await noteFailure("loss_review", "7", "400 Your credit balance is too low")).toBe(0);
    expect(await resting("loss_review")).toEqual(new Set());
    for (let i = 1; i <= RETRY.triesBeforeRest; i++) expect(await noteFailure("loss_review", "7", "reply truncated (max_tokens)")).toBe(i);
    await noteFailure("loss_review", "8", "reply truncated (max_tokens)");
    expect(await resting("loss_review")).toEqual(new Set(["7"]));
    expect(await resting("missed_review")).toEqual(new Set());
    // A day later it is tried again.
    await query(`UPDATE model_retries SET last_at = now() - interval '25 hours' WHERE key = '7'`);
    expect(await resting("loss_review")).toEqual(new Set());
    await noteFailure("loss_review", "7", "reply truncated (max_tokens)");
    expect(await resting("loss_review")).toEqual(new Set(["7"]));
    await noteSuccess("loss_review", "7");
    expect(await resting("loss_review")).toEqual(new Set());
  });

  it("applies the schema once: a later start asks one question instead of sending every statement", async () => {
    expect(seen.filter((t) => t.startsWith("CREATE TABLE IF NOT EXISTS cards")).length).toBe(1);
    const before = seen.length;
    setQuerierForTests({ query: async (text, params) => { seen.push(text); return (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[]; } }); // a new start, same database
    await query("SELECT 1");
    expect(seen.slice(before)).toEqual(["SELECT 1 FROM schema_applied WHERE hash = $1", "SELECT 1"]);
    expect(schemaHash(["a", "b"])).not.toBe(schemaHash(["a", "c"]));
  });
});

describe("what the freeze of 10 Dec 2026 changed in the prices", () => {
  it("a skipped story is in the cooldown, and UNH does not match UNH2", async () => {
    const { seenRecently } = await import("@/lib/scout/stories");
    expect(seenRecently(new Set(["story: unh"]), "UNH")).toBe(true); // skipped by the desk: the term alone
    expect(seenRecently(new Set(["story: unh (stage 2)"]), "UNH")).toBe(true);
    expect(seenRecently(new Set(["story: unh2", "story: unh2 (building)"]), "UNH")).toBe(false);
    expect(seenRecently(new Set(), "UNH")).toBe(false);
  });

  it("the tracker's bars are the whole market's from the switch day, and the old feed before it", async () => {
    const { trackerBars } = await import("@/lib/scout/tracking");
    const { FULL_MARKET_FROM } = await import("@/lib/scout/version");
    const calls: Array<[string, string, string]> = [];
    const data = { getDailyBars: async (_s: readonly string[], from: string, to: string, o: { feed?: string } = {}) => { calls.push([from, to, o.feed ?? "iex"]); return []; } };
    await trackerBars(data, ["SPY"], "2026-12-08", "2026-12-12");
    expect(calls).toEqual([["2026-12-08", "2026-12-10", "iex"], [FULL_MARKET_FROM, "2026-12-12", "sip"]]);
    calls.length = 0;
    await trackerBars(data, ["SPY"], "2026-12-12", "2026-12-15");
    expect(calls).toEqual([["2026-12-12", "2026-12-15", "sip"]]);
    calls.length = 0;
    await trackerBars(data, ["SPY"], "2026-12-01", "2026-12-05");
    expect(calls).toEqual([["2026-12-01", "2026-12-05", "iex"]]);
  });

  it("sees a split when fresh bars differ from the stored ones by one ratio", async () => {
    const { splitSeen } = await import("@/lib/scout/tracking");
    const stored = [{ date: "2026-12-14", c: 200 }, { date: "2026-12-15", c: 202 }, { date: "2026-12-16", c: 204 }];
    expect(splitSeen(stored, [{ date: "2026-12-14", c: 100 }, { date: "2026-12-15", c: 101 }, { date: "2026-12-16", c: 102 }, { date: "2026-12-17", c: 103 }])).toBe(0.5);
    // A day already stored on the new prices does not hide it.
    expect(splitSeen([...stored.slice(0, 2), { date: "2026-12-16", c: 102 }], [{ date: "2026-12-14", c: 100 }, { date: "2026-12-15", c: 101 }, { date: "2026-12-16", c: 102 }])).toBe(0.5);
    // A small difference between two fetches, one odd day, or nothing stored: no split.
    expect(splitSeen(stored, [{ date: "2026-12-14", c: 199 }, { date: "2026-12-15", c: 203 }])).toBeNull();
    expect(splitSeen(stored, [{ date: "2026-12-14", c: 100 }, { date: "2026-12-15", c: 150 }])).toBeNull();
    expect(splitSeen(stored, [{ date: "2026-12-14", c: 100 }])).toBeNull();
    expect(splitSeen(undefined, [{ date: "2026-12-14", c: 100 }])).toBeNull();
  });

  it("an after-close report is public from 16:00 New York time, summer and winter", async () => {
    const { releaseCutoff } = await import("@/lib/scout/earnings");
    expect(releaseCutoff("2026-07-15", "after_close").toISOString()).toBe("2026-07-15T20:00:00.000Z");
    expect(releaseCutoff("2026-12-15", "after_close").toISOString()).toBe("2026-12-15T21:00:00.000Z");
    expect(releaseCutoff("2026-12-15", "before_open").toISOString()).toBe("2026-12-15T13:30:00.000Z");
  });
});

describe("a split in a sector fund (PGlite)", () => {
  let pg: PGlite;
  beforeAll(() => {
    pg = new PGlite();
    setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
  });
  afterAll(() => setQuerierForTests(null));

  it("puts the older stored days on today's prices and reads the recorded sector entry on them, without changing it", async () => {
    const store = await import("@/lib/scout/store");
    const { ingestBars } = await import("@/lib/scout/tracking");
    const v = await store.ensureVersion("h", "m", "high", {});
    const c = await store.insertCard({ versionId: v.id, origin: "scout", card: sampleCard(), model: "m", modelServed: null, prompt: "", replyText: "", usage: null, costUsd: null, status: "promoted", gateNotes: [], catalystDate: null, rankScore: 15 });
    await store.insertTrack({ cardId: c.id, symbol: "NVDA", sectorEtf: "XLK", direction: "long", cardDate: "2026-12-03", deadlineDate: "2027-01-15" });
    await store.setEntry(c.id, { entryDate: "2026-12-04", entryPrice: 50, spyEntry: 600, sectorEntry: 200 });
    const bar = (date: string, p: number) => ({ symbol: "XLK", date, o: p, h: p + 1, l: p - 1, c: p, v: 1000 });
    await store.upsertBars([bar("2026-12-04", 200), bar("2026-12-07", 202), bar("2026-12-08", 204), bar("2026-12-09", 206), bar("2026-12-10", 208)]);
    const fresh = [bar("2026-12-08", 102), bar("2026-12-09", 103), bar("2026-12-10", 104), bar("2026-12-11", 105)];
    const data = { getDailyBars: async (_s: readonly string[], from: string, to: string) => fresh.filter((b) => b.date >= from && b.date <= to) };
    const r = await ingestBars(data, ["XLK"], "2026-12-08", new Date("2026-12-11T22:30:00Z"));
    expect(r.written).toBe(4);
    expect(r.notes.join(" ")).toContain("XLK: 2-for-1 split");
    expect((await store.loadBars(["XLK"], "2026-12-01", "2026-12-31")).map((b) => b.c)).toEqual([100, 101, 102, 103, 104, 105]);
    expect((await store.getTrack(c.id))!.sectorEntry).toBe(100);
    expect((await query(`SELECT sector_entry, sector_split_factor FROM tracks WHERE card_id = $1`, [c.id])).map((x) => [Number(x.sector_entry), Number(x.sector_split_factor)])).toEqual([[200, 0.5]]);
    expect((await store.trackEvents()).filter((e) => e.kind === "split").length).toBe(1);
    // The same run again changes nothing.
    expect((await ingestBars(data, ["XLK"], "2026-12-08", new Date("2026-12-11T22:30:00Z"))).notes).toEqual([]);
    expect((await store.getTrack(c.id))!.sectorEntry).toBe(100);
  });
});
