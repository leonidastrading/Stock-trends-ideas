import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { query, schemaHash, setQuerierForTests } from "@/lib/db";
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
