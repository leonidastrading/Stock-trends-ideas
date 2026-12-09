import { describe, expect, it, vi } from "vitest";
import { markGroups, markIdea, markKind, sideOf } from "@/lib/scout/idea-marks";
import { brokenNote, buildOpinionPrompt, opinionBeforeCard, opinionProvider, parseOpinion, pickModel } from "@/lib/scout/second-opinion";
import { costPct, honestViews } from "@/lib/scout/honest-views";
import { parseThesisCheck } from "@/lib/scout/thesis-check";
import type { Round } from "@/lib/scout/scoreboard";

const bar = (symbol: string, date: string, o: number, c: number) => ({ symbol, date, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1000 });

describe("turned-away ideas", () => {
  it("groups the reasons and leaves out what was not a decision", () => {
    expect(markKind("card", "promoted")).toBe("card");
    expect(markKind("rejected", "duplicate: card #755 (2026-12-05) already calls long NDAQ for the same player")).toBe("repeat");
    expect(markKind("rejected", "no evidence: the scout's sources found nothing")).toBe("no_evidence");
    expect(markKind("rejected", "short under $5: XYZ at $3.10")).toBe("short_under_5");
    expect(markKind("rejected", "story desk skipped: Stale recap")).toBe("story_skipped");
    expect(markKind("rejected", "waiting: daily LLM cap reached")).toBeNull();
    expect(markKind("error", "model call failed")).toBeNull();
  });
  it("reads the side from the reason", () => {
    expect(sideOf("duplicate: card #548 already calls long USO for the same player")).toBe("long");
    expect(sideOf("duplicate: card #767 already calls short SMCI")).toBe("short");
    expect(sideOf("short under $5: XYZ at $3.10")).toBe("short");
    expect(sideOf("no evidence: nothing found")).toBeNull();
  });
  it("measures against SPY at 10 days and not before the day has passed", () => {
    const sym = [bar("X", "2026-11-02", 10, 10), bar("X", "2026-11-12", 11, 11), bar("X", "2026-11-20", 12, 12)];
    const spy = [bar("SPY", "2026-11-02", 100, 100), bar("SPY", "2026-11-12", 101, 101), bar("SPY", "2026-11-20", 102, 102)];
    const m = markIdea("long", { date: "2026-11-02", price: 10 }, sym, spy)!;
    expect(m.ex[10]).toBe(9); // +10% against SPY +1%
    expect(m.ex[30]).toBeNull();
    expect(m.maxGainPct).toBe(20);
    const s = markIdea("short", { date: "2026-11-02", price: 10 }, sym, spy)!;
    expect(s.ex[10]).toBe(-9); // -10% for the short, SPY +1% helps it by 1 point
    const g = markGroups([{ kind: "repeat", sideKnown: false, ex: { 10: 2, 30: null, 60: null, 90: null } }, { kind: "repeat", sideKnown: true, ex: { 10: -1, 30: null, 60: null, 90: null } }]);
    expect(g[0]).toMatchObject({ kind: "repeat", ideas: 2, sideUnknown: 1 });
    expect(g[0].at[10]).toMatchObject({ n: 2, avg: 0.5, ahead: 0.5 });
  });
});

describe("second opinion", () => {
  it("prefers another company's AI and picks its strongest general model", () => {
    expect(opinionProvider({ OPENAI_API_KEY: "k" } as unknown as NodeJS.ProcessEnv).id).toBe("openai");
    expect(opinionProvider({ GEMINI_API_KEY: "k", XAI_API_KEY: "k" } as unknown as NodeJS.ProcessEnv).id).toBe("gemini");
    expect(opinionProvider({} as unknown as NodeJS.ProcessEnv).id).toBe("claude");
    expect(pickModel("openai", ["gpt-6-luna", "gpt-6.1-sol", "gpt-6.1-mini", "gpt-5.6-sol", "gpt-realtime-6", "text-embedding-3"])).toBe("gpt-6.1-sol");
    expect(pickModel("gemini", ["models/gemini-3.6-flash", "models/gemini-3.6-pro", "models/gemini-3.6-flash-lite", "models/embedding-001"])).toBe("gemini-3.6-pro");
    expect(pickModel("gemini", ["models/gemini-3.5-transcribe", "models/gemini-3.4-pro"])).toBe("gemini-3.4-pro");
  });
  it("parses a reply and shows the call before the facts", () => {
    const o = parseOpinion('```json\n{"verdict":"broken","confidence":31.6,"strongest_objection":"Already priced.","objections":["a","b"],"missing_check":"The short interest."}\n```');
    expect(o).toMatchObject({ verdict: "broken", confidence: 32 });
    const p = buildOpinionPrompt({ id: 9, createdAt: "2026-12-07T15:00:00Z", direction: "long", primaryTicker: "ABC", status: "promoted", timeLimitDays: 30, prompt: "FACTS HERE", card: { title: "T", observation: "O", why_not_priced: "W", catalyst: { what: "C", date: "2026-12-20" }, invalidation: "I", confidence: 62, unknowns: [], must_go_right: ["one", "two"], evidence: [], tickers: [{ symbol: "ABC", company: "Abc Inc" }] } });
    expect(p.indexOf("THE CALL")).toBeLessThan(p.indexOf("FACTS HERE"));
    expect(p).toContain("must go right: one; two");
  });
});

describe("second opinion as a gate", () => {
  it("is a gate only with another company's AI, and says why a card was stopped", async () => {
    const card = { id: 0, createdAt: "2026-12-07T15:00:00Z", direction: "short", primaryTicker: "GME", status: "promoted", timeLimitDays: 30, prompt: "", card: { title: "T", observation: "O", why_not_priced: "W", catalyst: { what: "C", date: "2026-12-08" }, invalidation: "I", confidence: 45, unknowns: [], evidence: [], tickers: [{ symbol: "GME" }] } };
    const r = await opinionBeforeCard(card, { callModel: async () => { throw new Error("not called"); }, now: new Date(), env: {} as unknown as NodeJS.ProcessEnv }, "m", 10, 60_000);
    expect(r).toEqual({ skipped: "" });
    const g = { provider: { id: "gemini" as const, label: "Gemini" }, model: "gemini-3.6-pro", opinion: { verdict: "broken" as const, confidence: 30, strongest_objection: "The sales drop was already public.", objections: [], missing_check: "" } };
    expect(brokenNote(g, false)).toBe("not promoted, fully because of Gemini: it called the card broken (gemini-3.6-pro); it passed every other check: The sales drop was already public.");
    expect(brokenNote(g, true)).toMatch(/^not promoted, partly because of Gemini: .*other checks held it back too/);
  });
});

describe("second opinion model fallback", () => {
  it("skips a listed model the provider refuses and uses the next best", async () => {
    const asked: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "models/gemini-4-argon" }, { id: "models/gemini-4-carbon" }, { id: "models/gemini-4-hydrogen" }, { id: "models/gemini-3.6-pro" }] }));
      const model = JSON.parse(String(init!.body)).model;
      asked.push(model);
      if (model === "gemini-4-argon") return new Response("no longer available to new users", { status: 404 });
      if (model === "gemini-4-carbon") return new Response("You exceeded your current quota, please check your plan and billing details", { status: 429 });
      if (model === "gemini-4-hydrogen") return new Response("This model is currently experiencing high demand", { status: 503 });
      return new Response(JSON.stringify({ model, choices: [{ message: { content: JSON.stringify({ verdict: "weak", confidence: 48, strongest_objection: "A rumor.", objections: [], missing_check: "x" }) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    }) as unknown as typeof fetch;
    const { getOpinion, BUSY } = await import("@/lib/scout/second-opinion");
    BUSY.waitMs = 0;
    const store = await import("@/lib/scout/store");
    const spy = vi.spyOn(store, "logLlmCall").mockResolvedValue(undefined);
    const card = { id: 1, createdAt: "2026-12-07T15:00:00Z", direction: "long", primaryTicker: "CCI", status: "promoted", timeLimitDays: 75, prompt: "", card: { title: "T", observation: "O", why_not_priced: "W", catalyst: { what: "C", date: "unknown" }, invalidation: "I", confidence: 51, unknowns: [], evidence: [], tickers: [{ symbol: "CCI" }] } };
    const r = await getOpinion(card, { callModel: async () => { throw new Error("no"); }, now: new Date(), env: { GEMINI_API_KEY: "k" } as unknown as NodeJS.ProcessEnv, fetchImpl: f }, "m");
    expect(asked.filter((m, i) => asked.indexOf(m) === i)).toEqual(["gemini-4-argon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-3.6-pro"]);
    expect(r.opinion.verdict).toBe("weak");
    spy.mockRestore();
  });
});

describe("plain checks", () => {
  it("estimates costs from the spread and the borrow", () => {
    expect(costPct({ direction: "long", entryDate: "2026-11-01", exitDate: "2026-12-01" }, { entryBid: 9.9, entryAsk: 10.1 }, "2026-12-07")).toBe(2.1);
    expect(costPct({ direction: "short", entryDate: "2026-11-01", exitDate: "2027-11-01" }, { borrow: "hard" }, "2027-12-01")).toBe(10.2);
  });
  it("drops the five best calls and splits by the market", () => {
    const r = (id: number, points: number, spyRet: number, direction: "long" | "short" = "long") => ({ cardId: id, points, spyRet, direction, entryDate: "2026-11-01", exitDate: "2026-11-20", closed: true, win: points > 0 }) as unknown as Round;
    const rounds = [r(1, 500, 0.02), r(2, 400, 0.02), r(3, 300, -0.01), r(4, 200, 0.01), r(5, 100, 0.01), r(6, -50, -0.02, "short"), r(7, -60, 0.03)];
    const v = honestViews(rounds, () => undefined, "2026-12-07");
    expect(v.find((x) => x.key === "Without the 5 best calls")?.calls).toBe(2);
    expect(v.find((x) => x.key === "Shorts")?.calls).toBe(1);
    expect(v.find((x) => x.key === "The market fell over the call")?.calls).toBe(2);
    expect(v.find((x) => x.key === "All calls after estimated costs")!.avg!).toBeLessThan(v.find((x) => x.key === "All calls")!.avg!);
  });
});

describe("thesis check", () => {
  it("parses a verdict", () => {
    expect(parseThesisCheck(JSON.stringify({ catalyst_happened: "yes", invalidation_met: "no", verdict: "right", paragraph: "The contract was signed on 12 Jan as the card expected.", evidence: [] })).verdict).toBe("right");
  });
});
