/**
 * The model's thinking (the summary the API returns) and its reply, kept for research you asked for and for the
 * reading of a document you uploaded, so the Research tab can show how the scout got to its card or its "no".
 * Only calls made inside a trace are kept; the scout's own scans are not.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { query as q } from "../db";

export interface Trace { request?: number; doc?: string }
const trace = new AsyncLocalStorage<Trace>();

/** Run `fn` inside a trace; fields not given are kept from the trace it runs in. */
export const withTrace = <T>(t: Trace, fn: () => Promise<T>): Promise<T> => trace.run({ ...trace.getStore(), ...t }, fn);
export const currentTrace = (): Trace | undefined => trace.getStore();

/** Keep one call's thinking and reply. Never throws. */
export async function keepThought(purpose: string, model: string, thinking: string, reply: string): Promise<void> {
  const t = trace.getStore();
  if (!t || (!t.request && !t.doc)) return;
  await q(`INSERT INTO model_thoughts (request_id, doc, purpose, model, thinking, reply) VALUES ($1, $2, $3, $4, $5, $6)`, [t.request ?? null, t.doc ?? null, purpose, model, thinking, reply])
    .catch((err) => console.error(`thinking not kept: ${err instanceof Error ? err.message : String(err)}`));
}

export interface Thought { id: number; at: string; requestId: number | null; purpose: string; model: string; thinking: string; reply: string }

/** A request's calls, and the reading of the document it came from (calls tied to the document but to no request). */
export async function thoughtsFor(requestId: number): Promise<{ doc: string | null; reading: Thought[]; research: Thought[] }> {
  const doc = ((await q(`SELECT doc FROM research_requests WHERE id = $1`, [requestId]))[0]?.doc as string | null) ?? null;
  const rows = await q(`SELECT * FROM model_thoughts WHERE request_id = $1 OR ($2::text IS NOT NULL AND doc = $2 AND request_id IS NULL) ORDER BY id`, [requestId, doc]);
  const all = rows.map((r) => ({ id: Number(r.id), at: new Date(r.at as string).toISOString(), requestId: r.request_id === null ? null : Number(r.request_id), purpose: String(r.purpose), model: String(r.model ?? ""), thinking: String(r.thinking ?? ""), reply: String(r.reply ?? "") }));
  return { doc, reading: all.filter((t) => t.requestId === null), research: all.filter((t) => t.requestId === requestId) };
}
