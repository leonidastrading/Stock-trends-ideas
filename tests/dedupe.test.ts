import { describe, expect, it } from "vitest";
import { conflictCards, duplicateOf, duplicateReason, existingCalls, mergeSameStock, repeatCards } from "@/lib/scout/dedupe";
import { importItemSchema } from "@/lib/scout/importer";
import type { Candidate, StoredCard, Track } from "@/lib/scout/store";

const card = (id: number, symbol: string, direction: "long" | "short", origin: "scout" | "human" = "human") => ({ id, createdAt: "2026-11-14T23:42:00Z", primaryTicker: symbol, direction, origin } as unknown as StoredCard);
const cand = (cardId: number, term: string) => ({ cardId, term } as unknown as Candidate);

describe("one card per stock and direction per player", () => {
  const existing = existingCalls(
    [card(1, "PRE", "long"), card(2, "AAON", "short", "scout"), card(3, "SATS", "long"), card(4, "NVDA", "long", "scout")],
    [cand(1, "Prenetics IM8 Q3 beat"), cand(2, "AAON data-center slowdown"), cand(3, "inbox: SATS spectrum"), cand(4, "story: NVDA CEO exit")],
    [{ cardId: 3, excluded: "followed the wrong security" } as unknown as Track],
  );

  it("the second PRE idea from the same paste is a repeat; another player's call is not", () => {
    expect(duplicateOf(existing, { origin: "human", term: "Prenetics cheap on EV/sales", symbol: "PRE", direction: "long" })?.cardId).toBe(1);
    expect(duplicateOf(existing, { origin: "human", term: "Prenetics cheap on EV/sales", symbol: "pre" })?.cardId).toBe(1); // before research: any direction
    expect(duplicateOf(existing, { origin: "human", term: "Prenetics fade", symbol: "PRE", direction: "short" })).toBeNull(); // the opposite call is a new call
    expect(duplicateOf(existing, { origin: "human", term: "inbox: Prenetics", symbol: "PRE", direction: "long" })?.cardId).toBe(1); // a bot does not card a stock Vadim already has a card on
    expect(duplicateOf(existing, { origin: "scout", term: "AAON backlog", symbol: "AAON", direction: "short" })?.cardId).toBe(2);
  });

  it("an excluded card does not block; the story desk may card a new stage, but not repeat a side within days", () => {
    expect(duplicateOf(existing, { origin: "human", term: "inbox: SATS again", symbol: "SATS", direction: "long" })).toBeNull();
    const next = new Date("2026-11-15T11:00:00Z"); // the morning after card 4 (story desk, long NVDA)
    // A new stage is a new card.
    expect(duplicateOf(existing, { origin: "scout", term: "story: NVDA (stage 3) → NVDA", symbol: "NVDA", direction: "long", now: next })).toBeNull();
    // The same story read again, or only building, on the same side: the same bet twice.
    expect(duplicateOf(existing, { origin: "scout", term: "story: NVDA → NVDA", symbol: "NVDA", direction: "long", now: next })?.cardId).toBe(4);
    expect(duplicateOf(existing, { origin: "scout", term: "story: NVDA (building) → NVDA", symbol: "NVDA", direction: "long", now: next })?.cardId).toBe(4);
    // The other side, a week later, or before the side is known: not a repeat.
    expect(duplicateOf(existing, { origin: "scout", term: "story: NVDA → NVDA", symbol: "NVDA", direction: "short", now: next })).toBeNull();
    expect(duplicateOf(existing, { origin: "scout", term: "story: NVDA → NVDA", symbol: "NVDA", direction: "long", now: new Date("2026-11-22T11:00:00Z") })).toBeNull();
    expect(duplicateOf(existing, { origin: "scout", term: "story: NVDA → NVDA", symbol: "NVDA", now: next })).toBeNull();
    expect(duplicateOf(existing, { origin: "human", term: "no ticker", symbol: undefined })).toBeNull();
  });

  it("no desk or bot cards a stock that anyone already has a card on (FRHC: #784, #791 and #798 in 13 hours)", () => {
    const frhc = existingCalls([{ id: 784, createdAt: "2026-12-05T23:02:00Z", primaryTicker: "FRHC", direction: "short", origin: "human" } as unknown as StoredCard], [cand(784, "Top news (fiscal.ai): Freedom Holding rejects SEC fraud allegations")], []);
    // A bot's file four hours later, side not known before research: no second card.
    expect(duplicateOf(frhc, { origin: "human", term: "inbox: SEC sues Freedom Holding", symbol: "FRHC" })?.cardId).toBe(784);
    // The story desk the next morning, same side: no third card. The other side, or a new stage, is still a new card.
    expect(duplicateOf(frhc, { origin: "scout", term: "story: FRHC → FRHC", symbol: "FRHC", direction: "short", now: new Date("2026-12-06T12:00:00Z") })?.cardId).toBe(784);
    expect(duplicateOf(frhc, { origin: "scout", term: "story: FRHC → FRHC", symbol: "FRHC", direction: "long", now: new Date("2026-12-06T12:00:00Z") })).toBeNull();
    expect(duplicateOf(frhc, { origin: "scout", term: "story: FRHC (stage 3) → FRHC", symbol: "FRHC", direction: "short", now: new Date("2026-12-06T12:00:00Z") })).toBeNull();
    // The scout's Top news and websites desks too.
    expect(duplicateOf(frhc, { origin: "scout", term: "site: Freedom Holding rejects SEC fraud allegations", symbol: "FRHC" })?.cardId).toBe(784);
    // Vadim's own request is checked against his own cards only; the options desk keeps its own limit.
    expect(duplicateOf(existing, { origin: "human", term: "AAON order book", symbol: "AAON" })).toBeNull();
    expect(duplicateOf(frhc, { origin: "scout", term: "options: FRHC put sweep", symbol: "FRHC", direction: "short" })).toBeNull();
    expect(duplicateReason(frhc[0], { origin: "human", term: "inbox: SEC sues Freedom Holding" })).toMatch(/^duplicate: card #784 \(2026-12-05\) already calls short FRHC \(.+\); no second card on a stock within 14 days, whoever brings it$/);
    expect(duplicateReason(frhc[0], { origin: "human", term: "Freedom again" })).toMatch(/for the same player$/);
  });

  it("merges ideas about the same stock and direction from one document", () => {
    const it = (term: string, tickers: string[], direction?: "long" | "short", catalyst_date?: string) => importItemSchema.parse({ observation: `${term} facts`, term, kind: "event", tickers, direction, catalyst_date, source: "you" });
    const merged = mergeSameStock([it("Prenetics Q3 beat", ["PRE"], "long"), it("Prenetics cheap, insiders buying", ["PRE", "XYZ"], "long", "2026-11-20"), it("AAON slowdown", ["AAON"], "short"), it("PRE no view", ["$pre"])]);
    expect(merged.map((m) => m.term)).toEqual(["Prenetics Q3 beat", "AAON slowdown"]);
    expect(merged[0]).toMatchObject({ tickers: ["PRE", "XYZ", "$pre"], direction: "long", catalyst_date: "2026-11-20" });
    expect(merged[0].observation).toBe("Prenetics Q3 beat facts Also in the same document (Prenetics cheap, insiders buying): Prenetics cheap, insiders buying facts Also in the same document (PRE no view): PRE no view facts");
    expect(mergeSameStock([it("PRE long", ["PRE"], "long"), it("PRE short", ["PRE"], "short")])).toHaveLength(2);
  });
});

describe("repeats logged before the duplicate check", () => {
  it("the later PRE card from the same inbox batch folds under the first and is scored once", async () => {
    const { repeatCards } = await import("@/lib/scout/dedupe");
    const c = (id: number, at: string, sym: string, dir: "long" | "short", origin: "scout" | "human" = "human") => ({ id, createdAt: at, origin, primaryTicker: sym, direction: dir });
    const terms = new Map([[150, "inbox: Prenetics Q3 beat"], [151, "inbox: AXON and APP"], [152, "inbox: PRE cheap EV/sales rerating"], [160, "Prenetics again"], [170, "inbox: PRE later"], [180, "story: PRE → PRE"], [181, "story: PRE stage 2 → PRE"]]);
    const r = repeatCards([
      c(152, "2026-11-14T23:42:10Z", "PRE", "long"), c(150, "2026-11-14T23:42:00Z", "PRE", "long"), c(151, "2026-11-14T23:42:05Z", "AXON", "long"),
      c(160, "2026-11-15T10:00:00Z", "PRE", "long"), // you, not your bot: still the same bet (13 Dec 2026: whoever made it)
      c(170, "2026-12-10T10:00:00Z", "PRE", "long"), // more than 14 days later: a new call
      c(180, "2026-11-15T10:00:00Z", "PRE", "long", "scout"), c(181, "2026-11-16T10:00:00Z", "PRE", "long", "scout"), // the story desk too
    ], terms);
    expect([...r.entries()]).toEqual([[152, 150], [160, 150], [180, 150], [181, 150]]);
  });
});

describe("repeats, whoever made the card (13 Dec 2026)", () => {
  const card = (id: number, at: string, t: string, d: "long" | "short", origin: "scout" | "human" = "human") => ({ id, createdAt: at, origin, primaryTicker: t, direction: d });
  it("a later card on the same side is a repeat while the first is held, from any desk; after it closes it is not", () => {
    const cards = [card(220, "2026-11-18T11:15:00Z", "RYTM", "long"), card(1067, "2026-12-13T23:01:00Z", "RYTM", "long", "scout"), card(300, "2026-11-01T10:00:00Z", "ABC", "long"), card(400, "2026-12-01T10:00:00Z", "ABC", "long", "scout")];
    const tracks = [{ cardId: 220, exitDate: null }, { cardId: 1067, exitDate: null }, { cardId: 300, exitDate: "2026-11-10" }, { cardId: 400, exitDate: null }];
    const r = repeatCards(cards, new Map(), tracks);
    expect(r.get(1067)).toBe(220);
    expect(r.has(400)).toBe(false);
    // Within the window, another desk's card on the same side is a repeat even without tracks.
    expect(repeatCards([card(363, "2026-11-24T03:15:00Z", "GPN", "long"), card(393, "2026-11-24T22:41:00Z", "GPN", "long", "scout")], new Map([[393, "story: BX → GPN"]])).get(393)).toBe(363);
  });
  it("a card opposite a position still held is a conflict", () => {
    const cards = [card(18, "2026-11-15T20:00:00Z", "TSLA", "short", "scout"), card(87, "2026-11-20T20:00:00Z", "TSLA", "long")];
    expect(conflictCards(cards, [{ cardId: 18, exitDate: "2026-12-03" }, { cardId: 87, exitDate: null }]).get(87)).toBe(18);
    expect(conflictCards(cards, [{ cardId: 18, exitDate: "2026-11-18" }, { cardId: 87, exitDate: null }]).has(87)).toBe(false);
  });
  it("an open call blocks a new card on the same side from any desk, and says it is held", () => {
    const existing = [{ cardId: 220, createdAt: "2026-11-18T11:15:00Z", symbol: "RYTM", direction: "long" as const, player: "inbox" as never, open: true }];
    const dup = duplicateOf(existing, { origin: "scout", term: "story: RYTM (stage 2) → RYTM", symbol: "RYTM", direction: "long" });
    expect(dup?.cardId).toBe(220);
    expect(duplicateReason(dup!, { origin: "scout", term: "story: RYTM (stage 2) → RYTM" })).toMatch(/already holds long RYTM on paper/);
    expect(duplicateOf(existing, { origin: "scout", term: "story: RYTM → RYTM", symbol: "RYTM", direction: "short" })).toBeNull();
  });
});

