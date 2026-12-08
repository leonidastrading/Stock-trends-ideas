import { describe, expect, it } from "vitest";
import { considered } from "@/lib/scout/top-news";

const pick = { at: "2026-11-29T15:00:00.000Z", symbols: ["ACME", "SPY"] };
const card = (o: object) => ({ id: 1, createdAt: "2026-11-29T16:00:00.000Z", status: "promoted", primaryTicker: "ACME", tickers: ["ACME"], ...o });
const cand = (o: object) => ({ createdAt: "2026-11-29T16:00:00.000Z", tickersHint: ["ACME"], outcome: "rejected", reason: "late: priced in", cardId: null, ...o });

describe("has the scout already considered a top story", () => {
  it("finds a card on the story's own stock from shortly before the headline on", () => {
    expect(considered(pick, [card({})], [])).toEqual({ kind: "card", cardId: 1, status: "promoted" });
    expect(considered(pick, [card({ createdAt: "2026-11-29T04:00:00.000Z" })], [])).toEqual({ kind: "card", cardId: 1, status: "promoted" });
    expect(considered(pick, [card({ createdAt: "2026-11-28T20:00:00.000Z" })], [])).toBeNull();
    expect(considered(pick, [card({ primaryTicker: "OTHER", tickers: ["OTHER", "ACME"] })], [])).toMatchObject({ kind: "card" });
  });

  it("finds research that made no card, but not one turned away by the budget", () => {
    expect(considered(pick, [], [cand({})])).toEqual({ kind: "read", reason: "late: priced in", at: "2026-11-29T16:00:00.000Z" });
    expect(considered(pick, [], [cand({ reason: "waiting: daily LLM cap reached ($5.00 of $5); queued" })])).toBeNull();
  });

  it("ignores index funds and stories with no stock of their own", () => {
    expect(considered({ at: pick.at, symbols: ["SPY"] }, [card({ primaryTicker: "SPY", tickers: ["SPY"] })], [])).toBeNull();
    expect(considered({ at: pick.at, symbols: [] }, [card({})], [])).toBeNull();
  });
});

describe("the scout researches new top stories by itself", () => {
  const pick = (over: Partial<import("@/lib/scout/top-news").TopPick>) => ({ id: "a", at: "2026-12-05T16:01:00Z", headline: "Freedom Holding rejects SEC fraud charges", url: "https://example.com/a", source: "fiscal.ai", symbols: ["FRHC"], why: "Stock fell 25%.", kind: "news" as never, ...over });
  it("sends a story on a stock of its own, with its tickers and link", async () => {
    const { autoResearch } = await import("@/lib/scout/top-news");
    const [it1, ...rest] = autoResearch([pick({}), pick({ id: "b", headline: "Stocks slip", symbols: ["SPY"] }), pick({ id: "c", headline: "Chip makers rally", symbols: ["NVDA", "AMD", "MU", "INTC"] })], [], []);
    expect(rest).toEqual([]);
    expect(it1).toMatchObject({ tickers: ["FRHC"], source: "site", kind: "event", source_url: "https://example.com/a" });
    expect(it1.observation).toContain("Freedom Holding rejects SEC fraud charges");
  });
  it("skips a story the scout already has a card on, or read and passed", async () => {
    const { autoResearch } = await import("@/lib/scout/top-news");
    expect(autoResearch([pick({})], [{ id: 784, createdAt: "2026-12-05T23:02:00Z", status: "rejected", primaryTicker: "FRHC" }], [])).toEqual([]);
    expect(autoResearch([pick({})], [], [{ createdAt: "2026-12-05T17:00:00Z", tickersHint: ["FRHC"], outcome: "rejected", reason: "no evidence", cardId: null }])).toEqual([]);
  });
});

describe("the same story from another outlet", () => {
  it("counts a Reuters copy with no ticker as read when the scout read the tagged copy", async () => {
    const { considered } = await import("@/lib/scout/top-news");
    const read = [{ createdAt: "2026-12-07T14:35:00Z", tickersHint: ["VZ"], outcome: "rejected", reason: "duplicate: card #497 already calls short VZ", cardId: null, term: "site: Verizon to Acquire Fidium for $6.5 Billion" }];
    const p = { at: "2026-12-07T18:45:00Z", symbols: [], headline: "Verizon to acquire fiber-optic broadband operator Fidium in $6.5 billion deal" };
    expect(considered(p, [], read)).toMatchObject({ kind: "read" });
    expect(considered({ ...p, headline: "Something else entirely happened today" }, [], read)).toBeNull();
    expect(considered({ ...p, headline: "Other news", related: ["VZ"] }, [], read)).toMatchObject({ kind: "read" });
  });
});

describe("Top news is its own source", () => {
  it("counts the scout's Top news research apart from your websites", async () => {
    const { playerOf, playerTerm } = await import("@/lib/scout/scoreboard");
    const top = { term: "site: FTC and U.S. States File Lawsuit to Block Cintas Acquisition", observation: "Top news (Reuters) ... (From Top news; an idea the scout read in a new article on a website Vadim follows)" };
    expect(playerOf("scout", playerTerm(top))).toBe("scout_topnews");
    expect(playerOf("scout", playerTerm({ term: "site: A new article", observation: "(From Semianalysis; an idea ...)" }))).toBe("scout_sites");
    expect(playerOf("human", playerTerm({ term: "Top news (fiscal.ai), 2026-12-08: RKT", observation: "Top news ..." }))).toBe("you");
  });
});
