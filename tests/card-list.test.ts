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
});
