import { neon } from "@neondatabase/serverless";
import { NextResponse } from "next/server";
import { bearerOk } from "@/lib/scout/card-api";
import { readSqlProblem } from "@/lib/scout/read-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Read-only: one SELECT against the scout's database, for coding sessions that need to look at cards, tracks or runs.
 * Only "Authorization: Bearer <SCOUT_READ_TOKEN>" is accepted. The query runs in a read-only transaction with a
 * time limit, so nothing can be changed through it.
 */
export async function POST(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.SCOUT_READ_TOKEN)) return json({ error: "unauthorized" }, 401);
  const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  if (!url) return json({ error: "database not connected" }, 503);
  const body = (await request.json().catch(() => null)) as { sql?: unknown; params?: unknown } | null;
  const problem = readSqlProblem(body?.sql);
  if (problem) return json({ error: problem }, 400);
  const params = Array.isArray(body?.params) ? body.params : [];
  try {
    const sql = neon(url);
    const [, rows] = await sql.transaction([sql.query("SET LOCAL statement_timeout = '20s'"), sql.query(String(body!.sql).trim().replace(/;\s*$/, ""), params)], { readOnly: true });
    return json({ rows: rows as unknown[], count: (rows as unknown[]).length });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message.slice(0, 500) : "query failed" }, 400);
  }
}
