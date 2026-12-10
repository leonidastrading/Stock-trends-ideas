/**
 * Stops the same failing item from being sent to the model on every run. After a few failures in a row an item
 * rests and is tried again once a day. Failures that cost nothing and pass on their own (no credit, the daily
 * cap, a busy or unreachable API) are not counted.
 */
import { query as q } from "../db";

export const RETRY = { triesBeforeRest: 3, restHours: 24 };

const PASSES_ON_ITS_OWN = /credit balance|insufficient[_ ]credit|billing|daily (LLM|AI)|cap reached|overloaded|rate.?limit|\b429\b|\b5\d\d\b|time(d)? ?out|ECONN|fetch failed|network/i;

/** Pure: whether a failure counts toward resting the item. */
export const countsAsFailure = (message: string): boolean => !PASSES_ON_ITS_OWN.test(message);

/** The items of a job that are resting now (failed several times in a row, last time under a day ago). */
export async function resting(job: string): Promise<Set<string>> {
  const rows = await q(`SELECT key FROM model_retries WHERE job = $1 AND fails >= $2 AND last_at > now() - make_interval(hours => $3)`, [job, RETRY.triesBeforeRest, RETRY.restHours]).catch(() => []);
  return new Set(rows.map((r) => String(r.key)));
}

const JOB_LABEL: Record<string, string> = { loss_review: "loss review of card", missed_review: "missed-move review of card", thesis_check: "thesis check of card", lessons: "lessons", catchup: "catch-up queue item" };

/** What is resting now, in words, for the page that shows the reviews. */
export async function restingNow(): Promise<string[]> {
  const rows = await q(`SELECT job, key, fails, last_error FROM model_retries WHERE fails >= $1 AND last_at > now() - make_interval(hours => $2) AND job <> 'catchup' ORDER BY last_at DESC`, [RETRY.triesBeforeRest, RETRY.restHours]).catch(() => []);
  return rows.map((r) => `${JOB_LABEL[String(r.job)] ?? r.job}${r.job === "lessons" ? "" : ` #${r.key}`}: failed ${r.fails} times (${String(r.last_error ?? "").slice(0, 120)})`);
}

/** Record a failure; returns how many in a row the item has now (0 when this kind is not counted). */
export async function noteFailure(job: string, key: string, message: string): Promise<number> {
  if (!countsAsFailure(message)) return 0;
  const rows = await q(`INSERT INTO model_retries (job, key, fails, last_error) VALUES ($1, $2, 1, $3)
    ON CONFLICT (job, key) DO UPDATE SET fails = model_retries.fails + 1, last_at = now(), last_error = EXCLUDED.last_error RETURNING fails`, [job, key, message.slice(0, 300)]).catch(() => []);
  return Number(rows[0]?.fails ?? 0);
}

/** The item worked: forget its failures. */
export const noteSuccess = (job: string, key: string): Promise<unknown> => q(`DELETE FROM model_retries WHERE job = $1 AND key = $2`, [job, key]).catch(() => undefined);
