/**
 * Half-price model calls for work nobody is waiting on (Vadim, 11 Dec 2026: "speed is not important to me"): the loss
 * reviews, the missed-move reviews and the lessons. A job puts its request aside here (hold), the requests go to
 * Anthropic's batch endpoint together (sendHeld), and a later run of the same job picks the answers up (begin) and
 * finishes the work exactly as it would have with a direct call. The model, the prompt, the effort and the reply are
 * the same as a direct call's; only the price (half) and the wait (usually under an hour, at most a day) differ.
 */
import Anthropic from "@anthropic-ai/sdk";
import { modelFor } from "@/config/scout";
import { query as q } from "../db";
import { readReply, requestFor, type Effort, type ModelReply, type Purpose } from "./llm";

/** The three calls the batch endpoint needs, so tests can stand in for it. */
export interface BatchApi {
  create(requests: Array<{ custom_id: string; params: ReturnType<typeof requestFor> }>): Promise<string>;
  ended(batchId: string): Promise<boolean>;
  results(batchId: string): Promise<Array<{ custom_id: string; message?: Anthropic.Beta.BetaMessage; error?: string }>>;
}

export const anthropicBatch: BatchApi = {
  async create(requests) { return (await new Anthropic().beta.messages.batches.create({ requests })).id; },
  async ended(batchId) { return (await new Anthropic().beta.messages.batches.retrieve(batchId)).processing_status === "ended"; },
  async results(batchId) {
    const out: Array<{ custom_id: string; message?: Anthropic.Beta.BetaMessage; error?: string }> = [];
    for await (const r of await new Anthropic().beta.messages.batches.results(batchId)) {
      out.push(r.result.type === "succeeded" ? { custom_id: r.custom_id, message: r.result.message } : { custom_id: r.custom_id, error: r.result.type === "errored" ? `batch request failed: ${JSON.stringify(r.result.error).slice(0, 300)}` : `batch request ${r.result.type}` });
    }
    return out;
  },
};

/** A batch reply costs half a direct call's. */
export const BATCH_PRICE = 0.5;
/** What one request still out is taken to cost, for the day's budget, until the purpose has answers of its own to average. */
const GUESS_USD = 0.03;

export interface Ready<P> { id: number; key: string; payload: P; userText: string; reply: ModelReply }

/** Put one request aside for the next batch (the model kept is the one the purpose really runs on). The payload is whatever the job needs to finish the work when the answer is back. */
export async function hold(purpose: Purpose, key: string, args: { model: string; effort: Effort; user: string }, payload: unknown): Promise<void> {
  await q(`INSERT INTO llm_batch_items (purpose, key, model, effort, user_text, payload) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [purpose, key, modelFor(purpose, args.model), args.effort, args.user, JSON.stringify(payload ?? null)]);
}

/** Send every request put aside for this purpose as one batch. Returns how many went. */
export async function sendHeld(purpose: Purpose, api: BatchApi): Promise<number> {
  const rows = await q(`SELECT id, model, effort, user_text FROM llm_batch_items WHERE purpose = $1 AND state = 'queued' ORDER BY id`, [purpose]);
  if (!rows.length) return 0;
  const batchId = await api.create(rows.map((r) => ({ custom_id: String(r.id), params: requestFor({ model: r.model, effort: r.effort as Effort, user: r.user_text, purpose }) })));
  await q(`UPDATE llm_batch_items SET state = 'sent', batch_id = $2, sent_at = now() WHERE id = ANY($1::bigint[])`, [rows.map((r) => Number(r.id)), batchId]);
  return rows.length;
}

/**
 * The start of a job's run: read the answers of any batch that has ended (each is logged in the AI spend at half
 * price), then say what is ready to finish, which keys are still out, and which requests failed.
 */
export async function begin<P>(purpose: Purpose, api: BatchApi, etDate: string): Promise<{ ready: Array<Ready<P>>; out: Set<string>; failed: Array<{ key: string; error: string }> }> {
  const store = await import("./store");
  const failed: Array<{ key: string; error: string }> = [];
  for (const b of await q(`SELECT DISTINCT batch_id FROM llm_batch_items WHERE purpose = $1 AND state = 'sent'`, [purpose])) {
    const batchId = String(b.batch_id);
    if (!(await api.ended(batchId))) continue;
    const items = new Map((await q(`SELECT id, key, model FROM llm_batch_items WHERE batch_id = $1 AND state = 'sent'`, [batchId])).map((r) => [String(r.id), r]));
    const fail = async (id: string, error: string) => {
      await q(`UPDATE llm_batch_items SET state = 'failed', error = $2, ended_at = now() WHERE id = $1`, [Number(id), error.slice(0, 500)]);
      failed.push({ key: String(items.get(id)?.key), error });
      items.delete(id);
    };
    for (const r of await api.results(batchId)) {
      const it = items.get(r.custom_id);
      if (!it) continue;
      if (!r.message) { await fail(r.custom_id, r.error ?? "no reply"); continue; }
      try {
        const reply = await readReply(r.message, String(it.model), purpose, BATCH_PRICE);
        await q(`UPDATE llm_batch_items SET state = 'ready', reply_text = $2, model_served = $3, usage = $4, cost_usd = $5, stop_reason = $6, ended_at = now() WHERE id = $1`, [Number(it.id), reply.text, reply.modelServed, JSON.stringify(reply.usage), reply.costUsd, reply.stopReason]);
        await store.logLlmCall({ etDate, model: String(it.model), purpose, usage: { ...reply.usage, batch: true }, costUsd: reply.costUsd, ok: true });
        items.delete(r.custom_id);
      } catch (e) {
        await fail(r.custom_id, e instanceof Error ? e.message : String(e));
      }
    }
    // A request the ended batch says nothing about is not left waiting for ever.
    for (const id of [...items.keys()]) await fail(id, "the batch ended without a result for this request");
  }
  const rows = await q(`SELECT id, key, state, payload, user_text, reply_text, model_served, usage, cost_usd, stop_reason FROM llm_batch_items WHERE purpose = $1 AND state IN ('queued', 'sent', 'ready') ORDER BY id`, [purpose]);
  const ready = rows.filter((r) => r.state === "ready").map((r) => ({ id: Number(r.id), key: String(r.key), payload: r.payload as P, userText: String(r.user_text), reply: { text: String(r.reply_text ?? ""), stopReason: r.stop_reason ?? null, modelServed: String(r.model_served ?? ""), usage: r.usage, costUsd: r.cost_usd === null ? null : Number(r.cost_usd) } as ModelReply }));
  return { ready, out: new Set(rows.filter((r) => r.state !== "ready").map((r) => String(r.key))), failed };
}

/** The work for this answer is finished (or cannot be): it is not handed out again. */
export async function done(id: number, error?: string): Promise<void> {
  await q(`UPDATE llm_batch_items SET state = $2, error = coalesce($3, error) WHERE id = $1`, [id, error ? "failed" : "used", error?.slice(0, 500) ?? null]);
}

/** What the requests still out are taken to cost: the day's budgets count them before their answers are back. */
export async function pendingCost(purposes: readonly Purpose[]): Promise<number> {
  const r = await q(`SELECT coalesce(sum(coalesce(a.avg, $2)), 0) AS c FROM llm_batch_items i
    LEFT JOIN (SELECT purpose, avg(cost_usd) AS avg FROM llm_batch_items WHERE cost_usd IS NOT NULL GROUP BY purpose) a ON a.purpose = i.purpose
    WHERE i.purpose = ANY($1::text[]) AND i.state IN ('queued', 'sent')`, [purposes as string[], GUESS_USD]);
  return Number(r[0]?.c ?? 0);
}
