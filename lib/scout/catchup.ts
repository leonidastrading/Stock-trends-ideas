/**
 * Nothing the scout reads is dropped because the daily AI budget ran out. Anything turned away by the cap goes on
 * this queue (an idea to research, the rest of a rumor document, a whole job such as the trend desk's discovery read,
 * Dots or Themes) and is worked through as soon as there is budget again: at once when the daily cap is raised in
 * Settings, otherwise after the midnight ET reset. What you asked for runs first, then the rest oldest first, until
 * the queue is empty or the budget is used (then it waits again). Investigations stopped by the cap are re-run the
 * same way.
 *
 * One runner at a time, in a call of its own (/api/cron/catchup, 5 minutes, which starts the next call itself while
 * work waits and the budget lasts). `kickCatchUp` starts it from everywhere waiting work can become runnable: the
 * 5-minute schedule, Settings being saved, an upload with ideas in line.
 */
import { query as q } from "../db";
import type { MarketData } from "../alpaca";
import type { ResearchDeps, ResearchInput } from "./research";
import * as store from "./store";
import { toEt } from "../time";

/** A message saying the daily AI budget was reached (any of the wordings used across the scout). */
export const CAP_REASON = /daily (LLM|AI)( spending)? cap reached|credit balance is too low/i;

export type QueueKind = "research" | "rumor_doc" | "job";
export type QueueJob = "discovery" | "dots" | "themes" | "inbox_digest";

/** Research ideas run side by side when the queue is worked (each about a different stock), as an upload's are. */
export const RESEARCH_AT_ONCE = 3;

/** Put something on the queue unless the same thing is already waiting. Returns the id of the waiting item. */
export async function enqueue(kind: QueueKind, key: string, payload: unknown): Promise<number> {
  const k = key.slice(0, 300);
  const waiting = await q(`SELECT id FROM catchup_queue WHERE status = 'pending' AND kind = $1 AND key = $2 ORDER BY id LIMIT 1`, [kind, k]);
  if (waiting.length) return Number(waiting[0].id);
  return Number((await q(`INSERT INTO catchup_queue (kind, key, payload) VALUES ($1, $2, $3) RETURNING id`, [kind, k, JSON.stringify(payload)]))[0].id);
}

/** Pure: the queue key of a research idea (the same idea from the same desk waits once). */
export const researchKey = (input: Pick<ResearchInput, "origin" | "term" | "tickersHint">) => `${input.origin}:${input.term.toLowerCase()}:${input.tickersHint.join(",")}`;

/** A research input as stored (without the source probes, which are taken again when it runs). */
export function queuedResearch(input: ResearchInput): Omit<ResearchInput, "results"> {
  const { results: _drop, ...rest } = input;
  void _drop;
  return rest;
}

export interface QueueRow { id: number; createdAt: string; kind: QueueKind; key: string; payload: unknown; status: string; attempts: number; doneAt: string | null; result: string | null }

export async function queueRows(status: "pending" | "done" | "all" = "pending", limit = 200): Promise<QueueRow[]> {
  const rows = await q(`SELECT * FROM catchup_queue ${status === "all" ? "" : "WHERE status = $2"} ORDER BY id ${status === "pending" ? "ASC" : "DESC"} LIMIT $1`, status === "all" ? [limit] : [limit, status]);
  return rows.map((r) => ({ id: Number(r.id), createdAt: new Date(r.created_at as string).toISOString(), kind: r.kind as QueueKind, key: String(r.key), payload: r.payload, status: String(r.status), attempts: Number(r.attempts ?? 0), doneAt: r.done_at ? new Date(r.done_at as string).toISOString() : null, result: (r.result as string) ?? null }));
}

const finish = (id: number, result: string) => q(`UPDATE catchup_queue SET status = 'done', done_at = now(), result = $2, attempts = attempts + 1 WHERE id = $1`, [id, result.slice(0, 500)]);
const tried = (id: number, result: string) => q(`UPDATE catchup_queue SET attempts = attempts + 1, result = $2 WHERE id = $1`, [id, result.slice(0, 500)]);

/** Run one queued job; returns its report line. */
async function runJob(job: QueueJob, deps: ResearchDeps & { data: MarketData | null }): Promise<string> {
  if (job === "discovery") return import("./scan").then(({ discoveryCatchUp }) => discoveryCatchUp(deps));
  if (job === "dots") return import("./dots").then(({ runDots }) => runDots(deps));
  if (job === "themes") return import("./themes").then(({ runThemes }) => runThemes(deps));
  return import("./inbox-digest").then(({ refreshInboxDigest }) => refreshInboxDigest(deps));
}

type QueuedResearch = ResearchInput & { requestId?: number };

/** Pure: research you asked for yourself (a "Research it" button, the Research tab, an uploaded document). */
export const isYours = (item: Pick<QueueRow, "kind" | "payload">) =>
  item.kind === "research" && ((item.payload as QueuedResearch).origin === "human" || !!(item.payload as QueuedResearch).requestId);

/** Pure: the order the queue is worked in: what you asked for first, then everything else, oldest first within each. */
export function workOrder<T extends Pick<QueueRow, "id" | "kind" | "payload">>(pending: T[]): T[] {
  return [...pending].sort((a, b) => Number(isYours(b)) - Number(isYours(a)) || a.id - b.id);
}

/**
 * Pure: the items to run together next, from a list already in working order. Up to `n` research ideas, each about
 * different stocks (two ideas on one stock side by side could both pass the one-card-per-stock check). An idea with
 * no ticker, a rumor document or a job runs alone.
 */
export function nextBatch<T extends Pick<QueueRow, "kind" | "payload">>(ordered: T[], n = RESEARCH_AT_ONCE): T[] {
  const first = ordered[0];
  if (!first) return [];
  const tickers = (x: T) => (x.kind === "research" ? ((x.payload as QueuedResearch).tickersHint ?? []).map((t) => t.toUpperCase()) : []);
  if (!tickers(first).length) return [first];
  const batch = [first], taken = new Set(tickers(first));
  for (const x of ordered.slice(1)) {
    if (batch.length >= n) break;
    const t = tickers(x);
    if (!t.length || t.some((y) => taken.has(y))) continue;
    batch.push(x);
    t.forEach((y) => taken.add(y));
  }
  return batch;
}

type Ran = "done" | "capped" | "failed";

/** Run one queue item. "capped": the budget turned it away again, it stays waiting. "failed": it threw, it is tried again on the next pass. */
async function runItem(item: QueueRow, deps: ResearchDeps & { data: MarketData | null }, deadline: number): Promise<Ran> {
  const label = `${item.kind} #${item.id} (${item.key.slice(0, 120)})`;
  try {
    if (item.kind === "research") {
      const { researchCandidate } = await import("./research");
      const { finishRequest, finishQueued } = await import("./research-requests");
      // `requestId`: an idea from a document uploaded on the Research tab, in line from the start.
      const { requestId, ...input } = item.payload as QueuedResearch;
      const { withTrace } = await import("./thoughts");
      const r = await withTrace({ request: requestId, doc: input.provenance?.kind === "upload" ? input.provenance.sha ?? undefined : undefined }, () => researchCandidate({ ...input, queued: true }, deps));
      if (r.outcome === "capped") { await tried(item.id, r.reason); return "capped"; }
      const result = r.outcome === "card" ? { outcome: "card", cardId: r.card.id, status: r.card.status } : { outcome: r.outcome, reason: r.reason };
      // Its line on the Research tab gets the result: the upload's own line, and any request that was waiting on this item.
      if (requestId) await finishRequest(requestId, result).catch(() => undefined);
      await finishQueued(item.id, input.term, result).catch((err) => console.error(`catch-up: could not update the request for ${label}: ${err instanceof Error ? err.message : String(err)}`));
      await finish(item.id, r.outcome === "card" ? `card #${r.card.id}: ${r.card.status}` : `${r.outcome}: ${r.reason}`);
      console.log(`catch-up: ${label} → ${r.outcome === "card" ? `card #${r.card.id} (${r.card.status})` : `${r.outcome}: ${r.reason}`}`.slice(0, 600));
    } else if (item.kind === "rumor_doc") {
      const p = item.payload as { text: string; source: string };
      const { readRumorDoc } = await import("./rumors");
      const r = await readRumorDoc(p.text, p.source, deps, null, { queued: true });
      if (r.error && CAP_REASON.test(r.error) && r.rumors === 0) { await tried(item.id, r.error); return "capped"; }
      await finish(item.id, `${r.rumors} rumors${r.error ? ` (${r.error})` : ""}`);
      console.log(`catch-up: ${label} → ${r.rumors} rumors${r.error ? ` (${r.error})` : ""}`.slice(0, 600));
    } else {
      // A queued job's own research respects this pass's deadline (what does not fit is queued again as single ideas).
      const res = await runJob((item.payload as { job: QueueJob }).job, { ...deps, startBy: deadline });
      if (CAP_REASON.test(res)) { await tried(item.id, res); return "capped"; }
      await finish(item.id, res);
      console.log(`catch-up: ${label} → ${res}`.slice(0, 600));
    }
    return "done";
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`catch-up: ${label} failed (try ${item.attempts + 1}): ${msg}`);
    // The same item failing again and again is not sent to the model forever: after a few failures in a row it is closed, with the reason.
    const { noteFailure, RETRY } = await import("./retry-guard");
    if ((await noteFailure("catchup", String(item.id), msg)) >= RETRY.triesBeforeRest) {
      const gaveUp = `gave up after ${RETRY.triesBeforeRest} failed tries: ${msg.slice(0, 300)}`;
      await finish(item.id, gaveUp).catch(() => undefined);
      await import("./research-requests").then(({ finishQueued }) => finishQueued(item.id, String((item.payload as { term?: string } | null)?.term ?? item.key), { error: gaveUp })).catch(() => undefined);
      return "failed";
    }
    await tried(item.id, msg).catch(() => undefined);
    await import("./research-requests").then(({ noteQueued }) => noteQueued(item.id, `waiting: the last try failed (${msg.slice(0, 300)}); tried again on the next pass`)).catch(() => undefined);
    return "failed";
  }
}

const pendingCount = async () => Number((await q(`SELECT count(*) AS n FROM catchup_queue WHERE status = 'pending'`))[0].n);
const stoppedCount = async () => Number((await q(`SELECT count(*) AS n FROM investigations WHERE status = 'error' AND error ~* 'daily (llm|ai)( spending)? cap reached'`).catch(() => [{ n: 0 }]))[0].n);

/**
 * Work through the queue while the day's budget lasts and before the deadline (no new item starts after it): what
 * you asked for first, then oldest first. Stops at the first item the cap turns away again (it stays waiting).
 */
export async function drainQueue(deps: ResearchDeps & { data: MarketData | null }, deadline = Date.now() + 200_000): Promise<string> {
  const settings = await store.loadSettings();
  if (!settings.enabled) return "scout is switched off";
  const today = toEt(deps.now).date;
  const capped = async () => (await store.spendOn(today)).cost >= settings.dailyCapUsd;
  // Investigations the cap stopped are run again first (you started them).
  const stopped = await q(`SELECT id FROM investigations WHERE status = 'error' AND error ~* 'daily (llm|ai)( spending)? cap reached' ORDER BY id`).catch(() => []);
  let done = 0;
  for (const r of stopped) {
    if (Date.now() > deadline || (await capped())) return `${done} caught up; budget used or out of time, the rest wait`;
    await q(`UPDATE investigations SET status = 'running', error = NULL WHERE id = $1`, [r.id]);
    const { runInvestigation } = await import("./investigate");
    await runInvestigation(Number(r.id), deps).catch(() => undefined);
    done++;
  }
  let left = workOrder(await queueRows("pending", 500));
  while (left.length && Date.now() <= deadline) {
    if (await capped()) return `${done} caught up; ${left.length} wait for budget (a higher daily cap in Settings, or the midnight ET reset)`;
    const batch = nextBatch(left);
    left = left.filter((x) => !batch.includes(x));
    const ran = await Promise.all(batch.map((item) => runItem(item, deps, deadline)));
    done += ran.filter((r) => r === "done").length;
    if (ran.includes("capped")) break;
  }
  const waiting = await pendingCount();
  return `${done} caught up${waiting ? `; ${waiting} still waiting` : ""}`;
}

/** Work the queue (one runner at a time); a no-op when nothing is waiting. */
export async function catchUp(budgetMs: number): Promise<string> {
  if (!(await pendingCount()) && !(await stoppedCount())) return "nothing waiting";
  if (!(await store.tryLock("lock:catchup", Math.ceil(budgetMs / 60_000) + 2))) return "another catch-up is running";
  try {
    const { defaultDeps } = await import("./engine");
    return await drainQueue(defaultDeps(), Date.now() + budgetMs);
  } finally {
    await store.unlock("lock:catchup").catch(() => undefined);
  }
}

/** What is waiting, and whether today's budget has room for it. */
export async function catchUpState(now = new Date()): Promise<{ waiting: number; room: boolean }> {
  const waiting = (await pendingCount()) + (await stoppedCount());
  if (!waiting) return { waiting, room: false };
  const settings = await store.loadSettings();
  return { waiting, room: settings.enabled && (await store.spendOn(toEt(now).date)).cost < settings.dailyCapUsd };
}

/**
 * Start working the queue now, in a call of its own, when something waits and the budget has room. Returns how
 * many items were waiting when it started (0: nothing started). At most one start a minute; the runner's own lock
 * keeps it to one at a time.
 */
export async function kickCatchUp(origin: string, now = new Date()): Promise<number> {
  const { waiting, room } = await catchUpState(now);
  if (!waiting || !room) return 0;
  const { startJob } = await import("./jobs");
  return (await startJob(origin, "/api/cron/catchup", "lock:catchup:kick", 1)) ? waiting : 0;
}
