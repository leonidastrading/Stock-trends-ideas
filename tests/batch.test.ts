import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { query, setQuerierForTests } from "@/lib/db";
import { begin, done, hold, pendingCost, sendHeld, type BatchApi } from "@/lib/scout/batch";
import { fundReason, isCommodityFund, isFund } from "@/lib/scout/funds";
import { modelFor, REVIEW_MODEL } from "@/config/scout";

const message = (text: string, stop = "end_turn") => ({ id: "msg", model: REVIEW_MODEL, stop_reason: stop, content: [{ type: "text", text }], usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }) as never;

describe("half-price batches for the reviews (PGlite)", () => {
  let pg: PGlite;
  beforeAll(() => {
    pg = new PGlite();
    setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
  });
  afterAll(() => setQuerierForTests(null));

  const sentTo: Array<{ custom_id: string; model: string; user: unknown }> = [];
  let ended = false;
  let answers: Awaited<ReturnType<BatchApi["results"]>> = [];
  const api: BatchApi = {
    create: async (requests) => { sentTo.push(...requests.map((r) => ({ custom_id: r.custom_id, model: r.params.model, user: r.params.messages[0].content }))); return `batch_${sentTo.length}`; },
    ended: async () => ended,
    results: async () => answers,
  };

  it("a request is put aside once, sent on the cheaper review model, and nothing is written until the answer is back", async () => {
    await hold("loss_review", "7", { model: "claude-opus-5-5", effort: "medium", user: "prompt for card 7" }, { cardId: 7 });
    await hold("loss_review", "7", { model: "claude-opus-5-5", effort: "medium", user: "prompt for card 7 again" }, { cardId: 7 });
    expect(await sendHeld("loss_review", api)).toBe(1);
    expect(sentTo).toHaveLength(1);
    expect(sentTo[0]).toMatchObject({ model: REVIEW_MODEL, user: "prompt for card 7" });
    expect(await sendHeld("loss_review", api)).toBe(0);
    const got = await begin("loss_review", api, "2026-12-11");
    expect(got.ready).toEqual([]);
    expect([...got.out]).toEqual(["7"]);
    // What is still out counts toward the day's budget before its answer is back.
    expect(await pendingCost(["loss_review"])).toBeGreaterThan(0);
    expect(await query(`SELECT 1 FROM llm_calls`)).toHaveLength(0);
  });

  it("the answer comes back at half price, is logged once, and is handed out until the job says it is done", async () => {
    ended = true;
    answers = [{ custom_id: sentTo[0].custom_id, message: message('{"ok":true}') }];
    const got = await begin<{ cardId: number }>("loss_review", api, "2026-12-11");
    expect(got.ready).toHaveLength(1);
    expect(got.ready[0]).toMatchObject({ key: "7", payload: { cardId: 7 }, userText: "prompt for card 7", reply: { text: '{"ok":true}', modelServed: REVIEW_MODEL, costUsd: 0.0035 } });
    // 1,000 in and 500 out on the review model is $0.007 at the plain price.
    const logged = await query(`SELECT model, purpose, cost_usd, ok FROM llm_calls`);
    expect(logged).toEqual([{ model: REVIEW_MODEL, purpose: "loss_review", cost_usd: 0.0035, ok: true }]);
    expect((await begin("loss_review", api, "2026-12-11")).ready).toHaveLength(1);
    expect(await query(`SELECT 1 FROM llm_calls`)).toHaveLength(1);
    await done(got.ready[0].id);
    const after = await begin("loss_review", api, "2026-12-11");
    expect(after.ready).toEqual([]);
    expect(after.out.size).toBe(0);
    expect(await pendingCost(["loss_review"])).toBe(0);
  });

  it("a request that failed, was cut off, or got no result is reported and can be asked again", async () => {
    for (const k of ["8", "9", "10"]) await hold("missed_review", k, { model: "claude-opus-5-5", effort: "medium", user: `prompt ${k}` }, { cardId: Number(k) });
    expect(await sendHeld("missed_review", api)).toBe(3);
    const ids = sentTo.slice(-3).map((s) => s.custom_id);
    // The missed-move reviews stay on the scout's own model.
    expect(sentTo.at(-1)!.model).toBe(modelFor("missed_review", "claude-opus-5-5"));
    answers = [{ custom_id: ids[0], error: "batch request expired" }, { custom_id: ids[1], message: message("{", "max_tokens") }];
    const got = await begin("missed_review", api, "2026-12-11");
    expect(got.ready).toEqual([]);
    expect(got.failed.map((f) => f.key).sort()).toEqual(["10", "8", "9"]);
    expect(got.out.size).toBe(0);
    // The cut-off reply was still charged, at half price, and is logged as a failed call.
    expect(await query(`SELECT ok FROM llm_calls WHERE purpose = 'missed_review'`)).toEqual([{ ok: false }]);
    await hold("missed_review", "8", { model: "claude-opus-5-5", effort: "medium", user: "prompt 8" }, { cardId: 8 });
    expect(await sendHeld("missed_review", api)).toBe(1);
  });
});

describe("no cards on funds", () => {
  it("knows a fund by its listed name", () => {
    for (const n of ["SPDR S&P 500 ETF Trust", "Invesco QQQ Trust, Series 1", "United States Oil Fund, LP", "iShares Silver Trust", "Direxion Daily Semiconductor Bull 3X Shares", "Grayscale Bitcoin Mini Trust", "Sprott Physical Gold Trust", "ProShares Ultra VIX Short-Term Futures ETF", "Invesco CurrencyShares Japanese Yen Trust", "MicroSectors FANG+ Index 3X Leveraged ETN", "Nuveen Municipal Value Fund, Inc.", "VanEck Semiconductor ETF", "BTCU leveraged bitcoin exchange-traded fund"]) expect(isFund(n), n).toBe(true);
  });
  it("leaves companies alone, the ones with Trust, Gold or an issuer's name in theirs too", () => {
    for (const n of ["NVIDIA Corporation Common Stock", "Starwood Property Trust, Inc.", "Blackstone Digital Infrastructure Trust Inc.", "Northern Trust Corporation", "Invesco Ltd.", "WisdomTree, Inc.", "Royal Gold, Inc.", "Gold Fields Limited", "MV Oil Trust", "Permian Basin Royalty Trust", "Strategy Inc", "Fundamental Global Inc.", "SPX Technologies, Inc.", "Coinbase Global, Inc.", null, ""]) expect(isFund(n), String(n)).toBe(false);
  });
  it("a fund that holds a commodity itself gets cards; the companies around it, leveraged versions and crypto do not", async () => {
    for (const n of ["United States Oil Fund, LP", "United States Brent Oil Fund, LP", "United States Natural Gas Fund, LP", "SPDR Gold Shares", "SPDR Gold MiniShares Trust", "iShares Gold Trust", "iShares Silver Trust", "abrdn Platinum ETF Trust", "abrdn Physical Gold Shares ETF", "Sprott Physical Gold Trust", "Teucrium Wheat Fund", "Invesco DB Agriculture Fund", "United States Copper Index Fund", "iShares S&P GSCI Commodity-Indexed Trust"]) expect(isCommodityFund(n), n).toBe(true);
    for (const n of ["VanEck Gold Miners ETF", "Global X Silver Miners ETF", "SPDR S&P Oil & Gas Exploration & Production ETF", "VanEck Oil Services ETF", "ProShares Ultra Bloomberg Crude Oil", "ProShares UltraShort Bloomberg Crude Oil", "MicroSectors Gold 3X Leveraged ETN", "Direxion Daily Gold Miners Index Bull 2X Shares", "YieldMax Gold Miners Option Income Strategy ETF", "iShares Bitcoin Trust ETF", "Grayscale Bitcoin Mini Trust", "SPDR S&P 500 ETF Trust", "Energy Select Sector SPDR Fund", "iShares MSCI South Korea ETF", "Royal Gold, Inc.", "MV Oil Trust", null]) expect(isCommodityFund(n), String(n)).toBe(false);
    // The rule itself (no stock list in tests, so the name the card gives is what is read).
    expect(await fundReason("USO", "United States Oil Fund, LP")).toBeNull();
    expect(await fundReason("GLD", "SPDR Gold Shares")).toBeNull();
    expect(await fundReason("GDX", "VanEck Gold Miners ETF")).toMatch(/^a fund, not a company: GDX is VanEck Gold Miners ETF; no cards on index, sector/);
    expect(await fundReason("IBIT", "iShares Bitcoin Trust ETF")).toMatch(/^a fund, not a company/);
    expect(await fundReason("NVDA", "NVIDIA Corporation")).toBeNull();
  });
});
