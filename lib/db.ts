/** Postgres access (Neon serverless driver). Tests swap in PGlite. */

import { createHash } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { schemaStatements } from "./schema";

export type Row = Record<string, any>;

export interface Querier {
  query(text: string, params?: unknown[]): Promise<Row[]>;
}

let cached: Querier | null = null;
let schemaReady: Promise<void> | null = null;

export function db(): Querier {
  if (!cached) {
    const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const sql = neon(url);
    cached = { query: (text, params = []) => sql.query(text, params) as Promise<Row[]> };
  }
  return cached;
}

export function setQuerierForTests(q: Querier | null): void {
  cached = q;
  schemaReady = null;
}

export function hasDatabase(): boolean {
  return cached !== null || !!(process.env.DATABASE_URL ?? process.env.POSTGRES_URL);
}

/** Pure: a fingerprint of the schema, so a start can tell in one query that it is already in place. */
export const schemaHash = (statements: string[]): string => createHash("sha256").update(statements.join("\n;\n")).digest("hex").slice(0, 32);

function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const statements = schemaStatements();
      const hash = schemaHash(statements);
      // Already applied by an earlier start: one query, not every statement. (No such table yet, or any error: apply it all, as before.)
      if (await db().query(`SELECT 1 FROM schema_applied WHERE hash = $1`, [hash]).then((r) => r.length > 0, () => false)) return;
      for (const st of statements) await db().query(st);
      await db().query(`CREATE TABLE IF NOT EXISTS schema_applied (hash text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
      await db().query(`INSERT INTO schema_applied (hash) VALUES ($1) ON CONFLICT DO NOTHING`, [hash]);
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

/** Run a query after making sure the schema exists. */
export const query = async (text: string, params: unknown[] = []): Promise<Row[]> => {
  await ensureSchema();
  return db().query(text, params);
};
