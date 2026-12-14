import { describe, expect, it } from "vitest";
import { chatJson, opinionProvider } from "@/lib/scout/second-opinion";
import { FACT_CHECK_THINKING, checkFacts } from "@/lib/scout/fact-check";
import { sampleCard } from "./card.test";

const env = { GEMINI_API_KEY: "k", SECOND_OPINION_MODEL: "gemini-test" } as unknown as NodeJS.ProcessEnv;
const ok = () => new Response(JSON.stringify({ model: "gemini-test", choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1400 } }), { status: 200 });
const ask = { system: "s", schema: { type: "object" }, name: "fact_check", thinking: FACT_CHECK_THINKING };

describe("the fact check's thinking level", () => {
  it("is low, and is sent with the request", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const f = (async (_u: unknown, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return ok(); }) as typeof fetch;
    const r = await chatJson(opinionProvider(env), env, "card", f, ask);
    expect(FACT_CHECK_THINKING).toBe("low");
    expect(bodies).toHaveLength(1);
    expect(bodies[0].reasoning_effort).toBe("low");
    // Thinking is billed as output: 100 of reply and 300 of thinking, at $4 in and $20 out per million.
    expect(r.usage).toMatchObject({ input_tokens: 1000, output_tokens: 400, thinking_tokens: 300 });
    expect(r.costUsd).toBe(0.012);
  });
  it("is dropped, and the check still made, when the model refuses the setting", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const f = (async (_u: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)); bodies.push(b);
      return b.reasoning_effort ? new Response(JSON.stringify({ error: { message: "Invalid value for reasoning_effort" } }), { status: 400 }) : ok();
    }) as typeof fetch;
    const r = await chatJson(opinionProvider(env), env, "card", f, ask);
    expect(bodies.map((b) => b.reasoning_effort)).toEqual(["low", undefined]);
    expect(r.text).toBe("{}");
  });
  it("is not sent for a request that names none", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const f = (async (_u: unknown, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return ok(); }) as typeof fetch;
    await chatJson(opinionProvider(env), env, "card", f);
    expect("reasoning_effort" in bodies[0]).toBe(false);
  });
});

describe("a fact check that fails (13 Dec 2026)", () => {
  it("is reported as failed, so the card is held back, when the checker errors (Gemini's 402: prepaid credits used up)", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { setQuerierForTests } = await import("@/lib/db");
    const pg = new PGlite();
    setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
    try {
      const f = (async () => new Response(JSON.stringify({ error: { message: "Your prepaid credits are used up" } }), { status: 402 })) as unknown as typeof fetch;
      const got = await checkFacts(sampleCard(), "prompt", { now: new Date("2026-12-13T23:00:00Z"), env, fetchImpl: f }, 100, 60_000);
      expect(got).toMatchObject({ failed: true });
      expect("skipped" in got && got.skipped).toMatch(/^fact check failed/);
    } finally { setQuerierForTests(null); }
  });
});
