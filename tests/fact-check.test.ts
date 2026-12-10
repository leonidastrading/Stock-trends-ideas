import { describe, expect, it } from "vitest";
import { buildRethinkPrompt, factCheckNote, isSerious, FACT_CHECK_KINDS, FACT_CHECK_SCHEMA, parseFactCheck, RETHINK_TEXT } from "../lib/scout/fact-check";

describe("fact check", () => {
  const err = { quote: "Vadim checked the price in StockQuote daily data", kind: "wrong_source", problem: "The bot's Discord file checked it, not Vadim.", facts_say: "From the inbox document discord-dumbmoney-general-chat-grok-discord" };
  it("reads the checker's list and refuses other kinds", () => {
    expect(parseFactCheck(JSON.stringify({ errors: [err] }))[0].kind).toBe("wrong_source");
    expect(parseFactCheck(JSON.stringify({ errors: [] }))).toEqual([]);
    expect(() => parseFactCheck(JSON.stringify({ errors: [{ ...err, kind: "bad_trade" }] }))).toThrow(/validation/);
    expect(FACT_CHECK_SCHEMA.properties.errors.items.properties.kind.enum).toEqual(Object.keys(FACT_CHECK_KINDS));
  });
  it("gives the scout its prompt, its draft and the numbered points", () => {
    const t = buildRethinkPrompt("FACTS", "{\"title\":\"x\"}", [err as never]);
    expect(t.startsWith("FACTS\n\nYOUR DRAFT CARD:\n{\"title\":\"x\"}")).toBe(true);
    expect(t).toContain(RETHINK_TEXT);
    expect(t).toContain('1. [wrong_source] "Vadim checked the price in StockQuote daily data": The bot\'s Discord file checked it, not Vadim.');
  });
  it("says in the gate notes what happened", () => {
    expect(factCheckNote("Gemini", "gemini-4-carbon", [], null)).toBe("fact check (Gemini gemini-4-carbon): no factual errors found");
    expect(factCheckNote("Gemini", "gemini-4-carbon", [err as never], true)).toBe("fact check (Gemini gemini-4-carbon): 1 point (wrong source); the scout checked each one and rewrote the card");
    expect(factCheckNote("Gemini", "gemini-4-carbon", [{ ...err, kind: "unsupported" } as never], false)).toContain("none serious");
    expect(isSerious("unsupported")).toBe(false);
    expect(isSerious("wrong_number")).toBe(true);
  });
});
