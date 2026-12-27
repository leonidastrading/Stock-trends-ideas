/**
 * Research you asked for: every "Research it" button (News, Filings, Pharma, Court, Dots, Themes, Rumors,
 * Investigate) and the Research tab's own form. Each request is logged when it starts and updated when it ends,
 * so the Research tab lists them all with their result, and the menu's red badge counts the ones finished since
 * you last looked. The cards themselves are written and scored exactly as before.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { query as q } from "../db";
import type { Candidate } from "./store";

export interface ResearchRequest {
  id: number; createdAt: string; finishedAt: string | null; term: string; tickers: string[]; fromLabel: string | null; fromUrl: string | null;
  /**
   * "queued": waiting on the catch-up queue: a long document's later ideas, researched one after another, or research
   * the day's AI budget (or a run's time limit) turned away, which runs as soon as there is budget again. `reason`
   * says which while it waits.
   */
  status: "queued" | "running" | "card" | "rejected" | "error"; cardId: number | null; cardStatus: string | null; reason: string | null;
  /** The scout's thinking was kept for this request or for the document it came from (lib/scout/thoughts.ts). */
  thinking?: boolean;
}

export type ResearchResult = { cardId?: number; status?: string; outcome: string; reason?: string };

/** Running longer than this, a request is shown as not finished (the server's time limit is 5 minutes). */
export const STALE_MIN = 8;

const toReq = (r: Record<string, unknown>): ResearchRequest => ({
  id: Number(r.id), createdAt: new Date(r.created_at as string).toISOString(), finishedAt: r.finished_at ? new Date(r.finished_at as string).toISOString() : null,
  term: String(r.term ?? ""), tickers: (r.tickers as string[]) ?? [], fromLabel: (r.from_label as string) ?? null, fromUrl: (r.from_url as string) ?? null,
  status: r.status as ResearchRequest["status"], cardId: r.card_id === null || r.card_id === undefined ? null : Number(r.card_id), cardStatus: (r.card_status as string) ?? null, reason: (r.reason as string) ?? null,
  thinking: !!r.thinking,
});

export async function startRequest(m: { term: string; tickers?: string[]; from?: { label: string; url?: string | null } | null }, status: "running" | "queued" = "running"): Promise<number> {
  const doc = (await import("./thoughts")).currentTrace()?.doc ?? null;
  const r = await q(`INSERT INTO research_requests (term, tickers, from_label, from_url, status, doc) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [m.term.slice(0, 200), (m.tickers ?? []).slice(0, 8), m.from?.label?.slice(0, 60) ?? null, m.from?.url?.slice(0, 400) ?? null, status, doc]);
  return Number(r[0].id);
}

/** Pure: what a research result means for the request. */
export function requestOutcome(r: ResearchResult | { error: string }): { status: ResearchRequest["status"]; cardId: number | null; cardStatus: string | null; reason: string | null } {
  if ("error" in r) return { status: "error", cardId: null, cardStatus: null, reason: r.error.slice(0, 500) };
  if (r.cardId) return { status: "card", cardId: r.cardId, cardStatus: r.status ?? null, reason: null };
  return { status: r.outcome === "rejected" || r.outcome === "answered in Chat" ? "rejected" : "error", cardId: null, cardStatus: null, reason: `${r.outcome}${r.reason ? `: ${r.reason}` : ""}`.slice(0, 500) };
}

export async function finishRequest(id: number, r: ResearchResult | { error: string }): Promise<void> {
  const o = requestOutcome(r);
  await q(`UPDATE research_requests SET status = $2, card_id = $3, card_status = $4, reason = $5, finished_at = now() WHERE id = $1`, [id, o.status, o.cardId, o.cardStatus, o.reason]);
}

/** The request whose research is running in this call (set by `tracked`), so research that has to wait can say so on its row. */
const current = new AsyncLocalStorage<{ id: number; held: boolean }>();

/**
 * The research running for a request has to wait (the day's AI budget is used, or the run is out of time) and is on
 * the catch-up queue as item `queueId`. The request stays open, shown as waiting with the reason, and gets the
 * result when the queue runs it (`finishQueued`). Nothing happens outside a request (the scout's own scans).
 */
export async function holdForQueue(queueId: number, reason: string): Promise<void> {
  const ctx = current.getStore();
  if (!ctx) return;
  await q(`UPDATE research_requests SET status = 'queued', queue_id = $2, reason = $3, finished_at = NULL WHERE id = $1`, [ctx.id, queueId, reason.slice(0, 500)]);
  ctx.held = true;
}

/**
 * The catch-up queue ran item `queueId`: every request waiting on it gets the result. Requests logged before rows
 * were tied to the queue (closed as "capped: ...") are matched by their words instead. Returns how many rows it finished.
 */
export async function finishQueued(queueId: number, term: string, r: ResearchResult | { error: string }): Promise<number> {
  const o = requestOutcome(r);
  const rows = await q(
    `UPDATE research_requests SET status = $3, card_id = $4, card_status = $5, reason = $6, finished_at = now()
     WHERE (queue_id = $1 AND status = 'queued') OR (queue_id IS NULL AND status = 'error' AND reason LIKE 'capped:%' AND term = $2) RETURNING id`,
    [queueId, term.slice(0, 200), o.status, o.cardId, o.cardStatus, o.reason]);
  return rows.length;
}

/**
 * Requests closed as "capped: ..." before rows were tied to the queue, whose idea the queue has since researched:
 * each gets that result (a card, or why there is none) and the time it was done. Run when the Research tab is
 * opened; it finds nothing once the old rows are settled.
 */
export async function settleCappedRequests(): Promise<number> {
  const rows = await q(
    `UPDATE research_requests r SET
       status = CASE WHEN c.result LIKE 'card #%' THEN 'card' WHEN c.result LIKE 'rejected:%' THEN 'rejected' ELSE 'error' END,
       card_id = substring(c.result from '^card #([0-9]+)')::integer, card_status = substring(c.result from '^card #[0-9]+: (.*)$'),
       reason = CASE WHEN c.result LIKE 'card #%' THEN NULL ELSE c.result END, finished_at = c.done_at, queue_id = c.id
     FROM catchup_queue c
     WHERE r.queue_id IS NULL AND r.status = 'error' AND r.reason LIKE 'capped:%'
       AND c.kind = 'research' AND c.status = 'done' AND left(c.payload->>'term', 200) = r.term
       AND c.done_at > r.created_at AND c.created_at <= r.created_at + interval '10 minutes'
     RETURNING r.id`);
  return rows.length;
}

/** The queue tried item `queueId` and it failed: the requests waiting on it say so, and keep waiting for the next try. */
export async function noteQueued(queueId: number, note: string): Promise<void> {
  await q(`UPDATE research_requests SET reason = $2 WHERE queue_id = $1 AND status = 'queued'`, [queueId, note.slice(0, 500)]);
}

/**
 * Run one research request, logged before and after. Logging never stops the research. Research that could not run
 * now and went on the catch-up queue leaves the request open (see `holdForQueue`).
 */
export async function tracked<T extends ResearchResult>(m: { term: string; tickers?: string[]; from?: { label: string; url?: string | null } | null }, run: () => Promise<T>): Promise<T> {
  const id = await startRequest(m).catch(() => null);
  if (!id) return run();
  const ctx = { id, held: false };
  try {
    const { withTrace } = await import("./thoughts");
    const out = await current.run(ctx, () => withTrace({ request: id }, run));
    if (!ctx.held) await finishRequest(id, out).catch(() => undefined);
    return out;
  } catch (err) {
    if (!ctx.held) await finishRequest(id, { error: err instanceof Error ? err.message : String(err) }).catch(() => undefined);
    throw err;
  }
}

/** Pure: a request still "running" long after the server's time limit did not finish. */
export const isStale = (r: ResearchRequest, now = new Date()) => r.status === "running" && now.getTime() - Date.parse(r.createdAt) > STALE_MIN * 60_000;

export async function listRequests(limit = 200): Promise<ResearchRequest[]> {
  return (await q(`SELECT r.*, EXISTS (SELECT 1 FROM model_thoughts t WHERE t.request_id = r.id OR (r.doc IS NOT NULL AND t.doc = r.doc)) AS thinking FROM research_requests r ORDER BY r.id DESC LIMIT $1`, [limit])).map(toReq);
}

/**
 * Pure: research you asked for before requests were logged, from the scout's own record of what it researched.
 * Only your requests (a "Research it" button, the Home search or I noticed something: they carry where they came
 * from); your bots' inbox documents and the scout's own scans are not listed. Only from before `before`, so nothing
 * shows twice. Ids are negative so they never clash with logged requests.
 */
export function fromCandidates(cands: Candidate[], before: string): ResearchRequest[] {
  return cands
    .filter((c) => c.origin === "human" && c.sourceLabel && c.createdAt < before)
    .map((c) => ({
      id: -c.id, createdAt: c.createdAt, finishedAt: c.createdAt, term: c.term, tickers: c.tickersHint, fromLabel: c.sourceLabel ?? null, fromUrl: c.sourceUrl ?? null,
      status: c.outcome === "card" ? "card" : c.outcome === "rejected" ? "rejected" : "error", cardId: c.cardId, cardStatus: null, reason: c.outcome === "card" ? null : c.reason,
    }));
}
