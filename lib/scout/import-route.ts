import { after, NextResponse } from "next/server";
import { hasDatabase } from "../db";
import { runImportJob } from "./engine";
import { parseImport, type ImportItem, type SourceFile } from "./importer";
import { mergeSameStock } from "./dedupe";

/** How many ideas one call researches (three at a time inside its five minutes). The rest go to a call of their own: none is cut. */
export const IMPORT_BATCH = 12;

/** Pure: this call's ideas and the ones to hand on, after the same-stock merge (so two angles on one stock never land in different calls). */
export function splitBatch(items: ImportItem[], size = IMPORT_BATCH): { mine: ImportItem[]; rest: ImportItem[] } {
  const all = mergeSameStock(items);
  return { mine: all.slice(0, size), rest: all.slice(size) };
}

/** Pure: a list in pieces of `size`. */
export const chunks = <T,>(xs: T[], size: number): T[][] => Array.from({ length: Math.ceil(xs.length / size) }, (_, i) => xs.slice(i * size, (i + 1) * size));

/** Pure: the file the ideas came from, as the inbox sends it ({ repo, path, sha }); anything else is ignored. */
export function sourceFile(v: unknown): SourceFile | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const str = (x: unknown, n: number) => (typeof x === "string" && x.trim() ? x.trim().slice(0, n) : null);
  const path = str(o.path, 300);
  if (!path) return null;
  return { kind: "inbox", repo: str(o.repo, 120), path, sha: str(o.sha, 64) };
}

/** Shared by /api/import (dashboard login) and /api/cron/import (cron secret). Replies at once; research runs after the response. */
export async function handleImport(request: Request): Promise<Response> {
  if (!hasDatabase()) return NextResponse.json({ ok: false, errors: ["database not connected"] }, { status: 503 });
  const body = (await request.json().catch(() => null)) as { text?: string; label?: string; file?: unknown; fanned?: boolean } | null;
  if (!body?.text) return NextResponse.json({ ok: false, errors: ["send { text: <the JSON block>, label: <file date> }"] }, { status: 422 });
  const { items, errors } = parseImport(body.text);
  if (!items.length) return NextResponse.json({ ok: false, errors: errors.length ? errors : ["no ideas found"] }, { status: 422 });
  const label = (body.label ?? "").trim().slice(0, 40) || new Date().toISOString().slice(0, 10);
  // A batch sent out by another call is researched whole here (it is at most one batch, plus any hand-on).
  const { mine, rest } = body.fanned ? { mine: mergeSameStock(items), rest: [] as ImportItem[] } : splitBatch(items);
  const env = process.env;
  const base = (env.DASHBOARD_URL?.trim() || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : new URL(request.url).origin)).replace(/\/$/, "");
  // Ideas for a call of their own. Every batch goes out from the first call (a chain of calls each starting the next
  // is cut off by the host after a few links: on 15 Dec the fourth link was refused and one call kept 97 ideas).
  const send = (left: ImportItem[]) => env.CRON_SECRET
    ? fetch(`${base}/api/cron/import`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.CRON_SECRET}` }, body: JSON.stringify({ text: JSON.stringify(left), label, fanned: true, ...(body.file ? { file: body.file } : {}) }) }).then((r) => r.ok, () => false)
    : Promise.resolve(false);
  const handOn = async (left: ImportItem[]) => (await Promise.all(chunks(left, IMPORT_BATCH).map(send))).every(Boolean);
  after(async () => {
    // A file with more ideas than one call can research: each further batch in a call of its own.
    let run = mine;
    if (rest.length) {
      const parts = chunks(rest, IMPORT_BATCH);
      const sent = await Promise.all(parts.map(send));
      const kept = parts.filter((_, i) => !sent[i]).flat();
      console.log(`import ${label}: ${mine.length} idea(s) here, ${rest.length - kept.length} sent out in ${sent.filter(Boolean).length} call(s)${kept.length ? `, ${kept.length} could not be sent, kept here` : ""}`);
      run = [...mine, ...kept];
    }
    try {
      await runImportJob(run, label, undefined, undefined, sourceFile(body.file), handOn);
    } catch (err) {
      console.error(`import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  return NextResponse.json({ ok: true, accepted: items.length, skipped: errors, note: "researching in the background; cards appear on Candidates in a few minutes" }, { status: 202 });
}
