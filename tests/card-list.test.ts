import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setQuerierForTests } from "@/lib/db";
import { playerTerm } from "@/lib/scout/scoreboard";
import * as store from "@/lib/scout/store";
import { sampleCard } from "./card.test";

let pg: PGlite;
beforeAll(() => {
  pg = new PGlite();
  setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
});
afterAll(() => setQuerierForTests(null));

describe("the Ideas list's light rows", () => {
  it("carry what the filters and sorts read, without the card's text; the full card is read by id", async () => {
    const v = await store.ensureVersion("h", "m", "high", {});
    const card = await store.insertCard({ versionId: v.id, origin: "human", card: sampleCard(), model: "m", modelServed: null, prompt: "p", replyText: "r", usage: null, costUsd: null, status: "promoted", gateNotes: ["a note"], catalystDate: null, rankScore: 56 });
    await store.addCandidate({ versionId: v.id, origin: "human", term: "site: A headline", kindHint: null, tickersHint: [], observation: "Text (From Top news; 9 AM)", trigger: null, outcome: "card", reason: null, cardId: card.id });
    await store.addCandidate({ versionId: v.id, origin: "human", term: "other", kindHint: null, tickersHint: [], observation: "rejected, no card", trigger: null, outcome: "rejected", reason: "x", cardId: null });

    const [lite] = await store.cardListSince(7);
    expect(lite).toMatchObject({ id: card.id, title: card.title, status: "promoted", direction: card.direction, primaryTicker: card.primaryTicker, rankScore: 56, gateNotes: ["a note"] });
    expect(lite.card).toEqual({ confidence: card.card.confidence, scores: card.card.scores });

    // Only candidates that became a card, with just the mark that tells a Top news idea apart.
    const terms = await store.cardTermsSince(7);
    expect(terms).toEqual([{ cardId: card.id, term: "site: A headline", observation: "(From Top news;" }]);
    expect(playerTerm(terms[0])).toBe("topnews: A headline");

    expect((await store.cardsWithIds([card.id]))[0].card.thesis).toBe(card.card.thesis);
  });

  it("the News page's light reads: each card's stocks, and the research tries without their text", async () => {
    const [c] = await store.cardTickersSince(7);
    expect(c).toMatchObject({ direction: "long", primaryTicker: "HUBB", gateNotes: ["a note"] });
    expect(c.tickers).toEqual(sampleCard().tickers.map((t) => t.symbol));
    const tries = await store.candidateBriefsSince(7);
    expect(tries.map((t) => [t.term, t.outcome, t.cardId === null])).toEqual(expect.arrayContaining([["site: A headline", "card", false], ["other", "rejected", true]]));
    expect(Object.keys(tries[0]).sort()).toEqual(["cardId", "createdAt", "outcome", "reason", "term", "tickersHint"]);
  });

  it("top news with a fresh AI pick never builds the feed", async () => {
    const { topNews } = await import("@/lib/scout/top-news");
    const now = new Date();
    await store.cachePut("topnews", { at: now.toISOString(), by: "ai", picks: [{ id: "a", at: now.toISOString(), headline: "Fed holds rates", url: "", source: "Reuters", symbols: [], why: "x", kind: "news" }] });
    const top = await topNews(() => { throw new Error("the feed was built"); }, now);
    expect(top.by).toBe("ai");
    expect(top.picks.map((p) => p.headline)).toEqual(["Fed holds rates"]);
  });

  it("Home's dated catalysts: open tracks only, from today through 21 days, in date order", async () => {
    const v = await store.ensureVersion("h", "m", "high", {});
    const add = async (catalystDate: string | null, open: boolean) => {
      const c = await store.insertCard({ versionId: v.id, origin: "human", card: sampleCard(), model: "m", modelServed: null, prompt: "p", replyText: "r", usage: null, costUsd: null, status: "promoted", gateNotes: [], catalystDate, rankScore: 1 });
      await store.insertTrack({ cardId: c.id, symbol: "HUBB", sectorEtf: "XLI", direction: "long", cardDate: "2026-12-01", deadlineDate: "2027-01-30" });
      if (!open) await pg.query(`UPDATE tracks SET exit_date = '2026-12-10' WHERE card_id = $1`, [c.id]);
      return c.id;
    };
    const later = await add("2026-12-20", true), first = await add("2026-12-13", true);
    await add("2026-12-15", false); await add("2027-01-04", true); await add("2026-12-12", true); await add(null, true);
    const got = await store.upcomingOnOpenTracks("2026-12-13");
    expect(got.map((u) => [u.cardId, u.date])).toEqual([[first, "2026-12-13"], [later, "2026-12-20"]]);
    expect(got[0]).toMatchObject({ ticker: "HUBB", direction: "long", what: sampleCard().catalyst.what, title: sampleCard().title });
  });
});

describe("the Ideas page's Thesis words filter", () => {
  it("finds cards whose title or thesis has any of the words, as whole words, any case", async () => {
    const v = await store.ensureVersion("h", "m", "high", {});
    const add = async (title: string, thesis: string) => (await store.insertCard({ versionId: v.id, origin: "human", card: sampleCard({ title, thesis }), model: "m", modelServed: null, prompt: "p", replyText: "r", usage: null, costUsd: null, status: "promoted", gateNotes: [], catalystDate: null, rankScore: 1 })).id;
    const ceo = await add("Founder steps down", "The new ceo's first call: a $2 billion buyback.");
    const cfo = await add("CFO buys 10,000 shares", "Insider buying after the drop.");
    const none = await add("Ceos Corp wins contract", "A large order (no officer change).");
    const ids = await store.cardIdsWithWords(7, "CEO");
    expect(ids.has(ceo)).toBe(true);
    expect(ids.has(none)).toBe(false);
    expect(await store.cardIdsWithWords(7, "ceo, cfo")).toEqual(new Set([ceo, cfo]));
    expect(await store.cardIdsWithWords(7, "billion  buyback")).toEqual(new Set([ceo]));
    expect(await store.cardIdsWithWords(7, "(no")).toEqual(new Set([none]));
  });
});
