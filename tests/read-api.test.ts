import { describe, expect, it } from "vitest";
import { isReadApiRequest, readSqlProblem } from "@/lib/scout/read-api";

describe("read-only query API", () => {
  it("lets a single SELECT through and nothing else", () => {
    expect(readSqlProblem("SELECT id, status FROM cards WHERE id = $1;")).toBeNull();
    expect(readSqlProblem("WITH t AS (SELECT 1) SELECT * FROM t")).toBeNull();
    expect(readSqlProblem("UPDATE cards SET status = 'x'")).toMatch(/only SELECT/);
    expect(readSqlProblem("SELECT 1; DELETE FROM cards")).toMatch(/one statement/);
    expect(readSqlProblem("")).toMatch(/send/);
    expect(readSqlProblem(undefined)).toMatch(/send/);
  });

  it("never reads the tables that hold sign-in material, or the system catalogs", () => {
    expect(readSqlProblem("SELECT * FROM settings")).toMatch(/not readable/);
    expect(readSqlProblem("select value from Dashboard_Cache where key = 'schwab'")).toMatch(/not readable/);
    expect(readSqlProblem("SELECT query_to_xml('select 1', true, true, '')")).toMatch(/not readable/);
    expect(readSqlProblem("SELECT * FROM pg_stat_activity")).toMatch(/not readable/);
  });

  it("is the only path the login proxy lets through for it", () => {
    expect(isReadApiRequest("/api/read", "POST")).toBe(true);
    expect(isReadApiRequest("/api/read", "GET")).toBe(false);
    expect(isReadApiRequest("/api/read/x", "POST")).toBe(false);
  });
});
