import { describe, expect, it } from "vitest";
import { applyGates, CARD_JSON_SCHEMA, catalystDate, NoEvidenceError, parseCard, rankScore, type Card, type MeasuredLateness } from "@/lib/scout/card";

export const sampleCard = (p: Partial<Card> = {}): Card => ({
  title: "Transformer backlog pulls forward grid capex",
  kind: "second_order",
  origin: "scout",
  observation: "EDGAR filings mentioning transformer shortages rose from 3/month to 11 in the last 30 days (as of 2026-11-10).",
  evidence: [
    { source: "edgar", metric: "filings_30d", value: "11", change_vs_12m: "+260%", as_of: "2026-11-10" },
    { source: "hacker_news", metric: "stories_7d", value: "9", change_vs_12m: "+120%", as_of: "2026-11-10" },
  ],
  tickers: [
    { symbol: "HUBB", why: "grid components", revenue_share_pct: 35, share_is_estimate: true, sector: "industrials" },
    { symbol: "ETN", why: "electrical segment", revenue_share_pct: 20, share_is_estimate: true, sector: "industrials" },
  ],
  why_not_priced: "Analysts model flat utility capex.",
  lateness: { news_stories_30d: 4, stock_move_30d_pct: 3, stock_move_90d_pct: 8, already_obvious: false },
  catalyst: { what: "Q4 results", date: "2027-01-28" },
  direction: "long",
  invalidation: "Backlog commentary turns down in the next 10-Q.",
  time_limit_days: 90,
  scores: { novelty: 7, materiality: 8, breadth_of_evidence: 6, lateness: 8 },
  confidence: 62,
  unknowns: ["exact order intake"],
  ...p,
});

describe("card parsing", () => {
  it("accepts a valid card and rejects bad JSON or schema", () => {
    expect(parseCard(JSON.stringify(sampleCard())).title).toMatch(/Transformer/);
    expect(() => parseCard("not json")).toThrow(/valid JSON/);
    expect(() => parseCard(JSON.stringify({ ...sampleCard(), tickers: [] }))).toThrow(/tickers/);
    expect(() => parseCard(JSON.stringify({ ...sampleCard(), time_limit_days: 400 }))).toThrow(/time_limit_days/);
  });
  it("uppercases symbols and reads the catalyst date", () => {
    const c = parseCard(JSON.stringify(sampleCard({ tickers: [{ symbol: "hubb", why: "x", revenue_share_pct: 50, share_is_estimate: false, sector: "industrials" }] })));
    expect(c.tickers[0].symbol).toBe("HUBB");
    expect(catalystDate(c)).toBe("2027-01-28");
    expect(catalystDate(sampleCard({ catalyst: { what: "x", date: "unknown" } }))).toBeNull();
    expect(rankScore(c)).toBe(56);
  });
});

describe("gates", () => {
  const measured = { newsStories30d: 4, stockMove30dPct: 5, stockMove90dPct: 12 };
  it("promotes a material, early idea and replaces lateness with measured numbers", () => {
    const g = applyGates(sampleCard(), measured);
    expect(g.status).toBe("promoted");
    expect(g.card.lateness).toEqual({ news_stories_30d: 4, stock_move_30d_pct: 5, stock_move_90d_pct: 12, already_obvious: false });
    expect(g.notes.join()).toMatch(/model's estimate/);
  });
  it("no evidence, no card; items without a date are dropped", () => {
    expect(() => applyGates(sampleCard({ evidence: [] }), measured)).toThrow(NoEvidenceError);
    expect(() => applyGates(sampleCard({ evidence: [{ source: "x", metric: "m", value: "1", change_vs_12m: "", as_of: "yesterday" }] }), measured)).toThrow(NoEvidenceError);
    const g = applyGates(sampleCard({ evidence: [...sampleCard().evidence, { source: "", metric: "m", value: "1", change_vs_12m: "", as_of: "2026-01-01" }] }), measured);
    expect(g.card.evidence).toHaveLength(2);
    expect(g.notes[0]).toMatch(/dropped/);
  });
  it("materiality: under 10% or no estimate is logged but not promoted", () => {
    const t = sampleCard().tickers[0];
    expect(applyGates(sampleCard({ tickers: [{ ...t, revenue_share_pct: 4 }] }), measured).status).toBe("not_promoted");
    expect(applyGates(sampleCard({ tickers: [{ ...t, revenue_share_pct: null }] }), measured).status).toBe("not_promoted");
    expect(applyGates(sampleCard({ tickers: [{ ...t, revenue_share_pct: 10 }] }), measured).status).toBe("promoted");
  });
  it("lateness: measured 30-day move over 30% or over 20 mainstream stories marks the idea late", () => {
    expect(applyGates(sampleCard(), { ...measured, stockMove30dPct: 31 }).status).toBe("late");
    expect(applyGates(sampleCard(), { ...measured, newsStories30d: 21 }).status).toBe("late");
    expect(applyGates(sampleCard(), { ...measured, stockMove30dPct: 30 }).status).toBe("promoted");
    const g = applyGates(sampleCard({ lateness: { ...sampleCard().lateness, already_obvious: true } }), measured);
    expect(g.status).toBe("late");
    expect(g.notes.join()).toMatch(/model itself/);
  });
  it("materiality is checked before lateness; the model's own numbers are kept when nothing was measured", () => {
    const t = sampleCard().tickers[0];
    const g = applyGates(sampleCard({ tickers: [{ ...t, revenue_share_pct: 2 }] }), { ...measured, stockMove30dPct: 50 });
    expect(g.status).toBe("not_promoted");
    const u = applyGates(sampleCard(), { newsStories30d: null, stockMove30dPct: null, stockMove90dPct: null });
    expect(u.card.lateness.stock_move_30d_pct).toBe(3);
    expect(u.notes.join()).toMatch(/not measured/);
  });
});

describe("reply schema", () => {
  it("uses only keywords structured outputs accept", () => {
    const banned = /"(minItems|maxItems|minimum|maximum|pattern|minLength|maxLength|format)":/;
    expect(JSON.stringify(CARD_JSON_SCHEMA)).not.toMatch(banned);
  });
});

describe("whole-company story trades", () => {
  it("a missing revenue share means 100% for a story trade, so the card is tracked as late rather than dropped", () => {
    const t = sampleCard().tickers[0];
    const card = sampleCard({ kind: "event", direction: "short", tickers: [{ ...t, symbol: "NVDA", revenue_share_pct: null, sector: "technology" }] });
    const measured = { newsStories30d: 288, stockMove30dPct: -8, stockMove90dPct: 5 };
    expect(applyGates(card, measured).status).toBe("not_promoted");
    const g = applyGates(card, measured, { wholeCompany: true });
    expect(g.status).toBe("late");
    expect(g.card.tickers[0]).toMatchObject({ revenue_share_pct: 100, share_is_estimate: false });
    expect(g.notes.join()).toMatch(/whole-company/);
  });
});

describe("tickers without US prices", () => {
  it("a primary ticker the price feed knows nothing about is logged but not tracked", () => {
    const t = sampleCard().tickers[0];
    const card = sampleCard({ tickers: [{ ...t, symbol: "BESI" }] });
    const g = applyGates(card, { newsStories30d: 2, stockMove30dPct: null, stockMove90dPct: null, hasPrices: false });
    expect(g.status).toBe("not_promoted");
    expect(g.notes.join()).toMatch(/no US price data for BESI/);
    expect(applyGates(card, { newsStories30d: 2, stockMove30dPct: 1, stockMove90dPct: 2, hasPrices: true }).status).toBe("promoted");
  });
});

describe("short-squeeze gate", () => {
  const m = (o: Partial<MeasuredLateness>): MeasuredLateness => ({ newsStories30d: 3, stockMove30dPct: 2, stockMove90dPct: 5, hasPrices: true, lastClose: 40, stockMove5dPct: 1, ...o });
  it("a short on a cheap stock or right after a run-up is not promoted; a long is unaffected", () => {
    const short = sampleCard({ direction: "short" });
    expect(applyGates(short, m({})).status).toBe("promoted");
    const cheap = applyGates(short, m({ lastClose: 2.6 }));
    expect(cheap.status).toBe("not_promoted");
    expect(cheap.notes.join(" ")).toMatch(/no shorts under \$10: \$2\.60 is under \$10/);
    // From 14 Dec 2026 the floor is $10 (Vadim: "dont even make cards to short under $10").
    expect(applyGates(short, m({ lastClose: 7.5 })).status).toBe("not_promoted");
    expect(applyGates(short, m({ lastClose: 10 })).status).toBe("promoted");
    // The under-$5 note is added even when the card already failed another gate.
    const lateCheap = applyGates(short, m({ lastClose: 2.6, newsStories30d: 99 }));
    expect(lateCheap.notes.join(" ")).toMatch(/no shorts under \$10/);
    expect(applyGates(short, m({ stockMove5dPct: 26 })).notes.join(" ")).toMatch(/up 26\.0% in 5 days \(limit 25%\): squeeze risk/);
    expect(applyGates(short, m({ stockMove30dPct: 60 })).status).toBe("not_promoted");
    expect(applyGates(sampleCard({ direction: "long" }), m({ lastClose: 2.6, stockMove5dPct: 40 })).status).not.toBe("not_promoted");
  });
  it("a short on a takeover or merger story (the buyer, or a bid pop to fade) is not promoted; the long on the company being bought is", () => {
    const buyer = applyGates(sampleCard({ direction: "short", title: "CrowdStrike agrees to buy Zscaler with its own stock; buyer's shares may lag" }), m({}));
    expect(buyer.status).toBe("not_promoted");
    expect(buyer.notes.join(" ")).toMatch(/no shorts on a takeover or merger story/);
    expect(applyGates(sampleCard({ direction: "short", title: "Viking Therapeutics jumps 13% on unconfirmed AbbVie buyout chatter; likely to fade" }), m({})).status).toBe("not_promoted");
    expect(applyGates(sampleCard({ direction: "long", title: "CrowdStrike reportedly in talks to buy Zscaler; Zscaler could climb further" }), m({})).status).toBe("promoted");
    // Under $5 keeps its own note.
    expect(applyGates(sampleCard({ direction: "short", title: "Wendy's board rejects a buyout offer; rally may fade" }), m({ lastClose: 3 })).notes.join(" ")).toMatch(/no shorts under \$10/);
  });
  it("a long on the company being bought is not late for its 30-day jump or for the deal being obvious; other longs still are", () => {
    const deal = (o: Partial<MeasuredLateness>, obvious = false) => applyGates(sampleCard({ direction: "long", title: "AstraZeneca reportedly near $10.5 billion Rhythm buyout; Rhythm shares could rise", lateness: { ...sampleCard().lateness, already_obvious: obvious } }), m(o));
    const up = deal({ stockMove30dPct: 56 });
    expect(up.status).toBe("promoted");
    expect(up.notes.join(" ")).toMatch(/takeover target: the stock is up 56\.0% in 30 days, which is the deal news itself/);
    const obvious = deal({}, true);
    expect(obvious.status).toBe("promoted");
    expect(obvious.notes.join(" ")).toMatch(/takeover target: the model judged the deal already obvious/);
    expect(applyGates(sampleCard({ direction: "long" }), m({ stockMove30dPct: 56 })).status).toBe("late");
    // Heavy news still counts.
    expect(deal({ newsStories30d: 99 }).status).toBe("late");
  });
});

describe("no shorts under $5", async () => {
  const { isPennyShort } = await import("@/lib/scout/card");
  it("spots them by the gate note, or by today's price for older cards", () => {
    expect(isPennyShort({ direction: "short", gateNotes: ["no shorts under $5: $1.10 is under $5 (hard and costly to borrow, prone to squeezes)"] })).toBe(true);
    expect(isPennyShort({ direction: "short", gateNotes: ["short not promoted: $1.10 is under $5: often hard and costly to borrow"] })).toBe(true);
    expect(isPennyShort({ direction: "short", gateNotes: [] }, 1.1)).toBe(true);
    expect(isPennyShort({ direction: "short", gateNotes: [] }, 12)).toBe(false);
    expect(isPennyShort({ direction: "long", gateNotes: [] }, 1.1)).toBe(false);
  });
});

describe("news lateness: compared with the stock's own normal coverage", async () => {
  const { applyGates } = await import("@/lib/scout/card");
  const m = (o: Partial<MeasuredLateness>): MeasuredLateness => ({ newsStories30d: 3, stockMove30dPct: 2, stockMove90dPct: 5, hasPrices: true, lastClose: 248, stockMove5dPct: 1, ...o });
  it("a big company's usual flood of stories is not late; a jump above its normal is", () => {
    const normal = applyGates(sampleCard(), m({ newsStories30d: 60, newsBaseline30d: 55 }));
    expect(normal.status).toBe("promoted");
    expect(normal.notes.join(" ")).toMatch(/60 mainstream stories in 30 days, but that is normal for this stock \(about 55 a month\): not counted as late/);
    const spike = applyGates(sampleCard(), m({ newsStories30d: 60, newsBaseline30d: 12 }));
    expect(spike.status).toBe("late");
    expect(spike.notes.join(" ")).toMatch(/2x its usual 12 a month/);
    // No baseline measured: the old rule (over 20 is late).
    expect(applyGates(sampleCard(), m({ newsStories30d: 25 })).status).toBe("late");
  });
});

describe("a stock with no US price history", () => {
  it("gets no card when it is listed, and keeps its card when it is not listed yet", async () => {
    const { untrackable } = await import("@/lib/scout/research");
    expect(untrackable(false, ["no US price data for NTZ (foreign or unlisted symbol?): not tracked"])).toBe(true);
    expect(untrackable(false, ["NEWCO is not a listed symbol now; kept as named", "no US price data for NEWCO (foreign or unlisted symbol?): not tracked"])).toBe(false);
    expect(untrackable(true, [])).toBe(false);
    expect(untrackable(undefined, [])).toBe(false);
  });
});
