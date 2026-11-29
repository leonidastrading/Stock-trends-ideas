/**
 * Which exact file each imported card came from. New cards record it when they are logged (research.ts); cards logged
 * before that are linked here from the import log: each inbox file read (path + git sha) is matched to the import run
 * it started (same label, run starting after the file was read), and each idea's card id is taken from that run. An
 * idea that waited in the catch-up queue has no card id in the run, so it is matched to the first card later logged
 * under the same research term. Links are written once (card_sources is append-only) and never overwrite one made at
 * creation.
 */
import { labelOf } from "./inbox-record";

export interface LogFile { path: string; sha: string; readAt: string; result: Record<string, unknown> | null }
export interface LogRun { id: number; startedAt: string; detail: unknown }
export interface Link { cardId: number; kind: "inbox" | "upload"; path: string; sha: string | null; label: string; term: string }
export interface Pending { term: string; kind: "inbox" | "upload"; path: string; sha: string | null; label: string; after: string }

interface RunDetail { label?: string; file?: { path?: string; sha?: string | null }; results?: Array<{ term?: string; outcome?: string; cardId?: number }> }

/** How long after its run a queued idea may still turn into a card and be linked to the file. */
export const QUEUE_DAYS = 14;

/** Pure: an upload's label ("uploaded report.pdf 2026-11-20") back to the document's name. */
export const uploadName = (label: string) => label.replace(/^uploaded /, "").replace(/ \d{4}-\d{2}-\d{2}$/, "").trim();

/** Pure: links from the import log, and the queued ideas still to be matched to a later card. */
export function linksFromLog(files: LogFile[], runs: LogRun[]): { links: Link[]; pending: Pending[] } {
  const used = new Set<number>();
  const links: Link[] = [], pending: Pending[] = [];
  const take = (run: LogRun, src: Omit<Link, "cardId" | "term">) => {
    used.add(run.id);
    for (const r of (run.detail as RunDetail | null)?.results ?? []) {
      if (!r.term) continue;
      if (typeof r.cardId === "number") links.push({ ...src, cardId: r.cardId, term: r.term });
      else if (/capped|queued|waiting/i.test(`${r.outcome ?? ""}`)) pending.push({ ...src, term: r.term, after: run.startedAt });
    }
  };
  const sorted = runs.slice().sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id - b.id);
  // Runs that name their file (from now on) need no guessing.
  for (const run of sorted) {
    const d = (run.detail ?? {}) as RunDetail;
    if (d.file?.path) take(run, { kind: "inbox", path: d.file.path, sha: d.file.sha ?? null, label: d.label ?? labelOf(d.file.path) });
  }
  for (const f of files.slice().sort((a, b) => a.readAt.localeCompare(b.readAt))) {
    const r = f.result ?? {};
    if (r.error || (typeof r.via === "string" && r.via.startsWith("twin of ")) || !r.ideas) continue;
    const label = labelOf(f.path);
    const run = sorted.find((x) => !used.has(x.id) && ((x.detail ?? {}) as RunDetail).label === label && Date.parse(x.startedAt) >= Date.parse(f.readAt) - 60_000);
    if (run) take(run, { kind: "inbox", path: f.path, sha: f.sha, label });
  }
  // Documents uploaded on the Research tab: the label carries the document's name.
  for (const run of sorted) {
    const label = ((run.detail ?? {}) as RunDetail).label ?? "";
    if (!used.has(run.id) && /^uploaded /.test(label)) take(run, { kind: "upload", path: uploadName(label), sha: null, label });
  }
  return { links, pending };
}

/** Pure: queued ideas matched to the first card logged under the same term after their run (and within QUEUE_DAYS). */
export function matchPending(pending: Pending[], cards: Array<{ term: string; cardId: number; createdAt: string }>, taken: Set<number>): Link[] {
  const out: Link[] = [];
  for (const p of pending) {
    const start = Date.parse(p.after), end = start + QUEUE_DAYS * 86400_000;
    const hit = cards
      .filter((c) => c.term === p.term.toLowerCase() && !taken.has(c.cardId) && Date.parse(c.createdAt) >= start && Date.parse(c.createdAt) <= end)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!hit) continue;
    taken.add(hit.cardId);
    out.push({ cardId: hit.cardId, kind: p.kind, path: p.path, sha: p.sha, label: p.label, term: p.term });
  }
  return out;
}

/** Link every imported card the log can account for; returns a line for the job log. */
export async function backfillCardFiles(): Promise<string> {
  const store = await import("./store");
  const [files, runs, have] = await Promise.all([store.inboxAll(), store.runsByAction("import", 5000), store.allCardFiles()]);
  const repo = process.env.GITHUB_INBOX_REPO?.trim() || null;
  const { links, pending } = linksFromLog(files, runs);
  const taken = new Set([...have.map((h) => h.cardId), ...links.map((l) => l.cardId)]);
  const queued = matchPending(pending, await store.cardsByTerms([...new Set(pending.map((p) => p.term))]), taken);
  const known = new Set(have.map((h) => h.cardId));
  let added = 0;
  for (const l of [...links, ...queued]) {
    if (known.has(l.cardId)) continue;
    known.add(l.cardId);
    await store.addCardFile({ cardId: l.cardId, kind: l.kind, filePath: l.path, fileSha: l.sha, repo: l.kind === "inbox" ? repo : null, label: l.label, ideaTerm: l.term, matched: "from the import log" });
    added++;
  }
  return `${added} card(s) linked to their source file (${have.length} already linked; ${pending.length - queued.length} queued idea(s) not matched)`;
}

/** Pure: the bot's name from an inbox file name in the Inbox format (inbox/2026-11-20-<bot>.json), else the file name. */
export function botOf(path: string): string {
  const name = (path.split("/").pop() ?? path).replace(/\.[^.]+$/, "");
  const m = /^\d{4}-\d{2}-\d{2}(?:[-_T ]\d{2}[-:]?\d{2}(?:[-:]?\d{2})?)?[-_ ]+(.+)$/.exec(name);
  return (m ? m[1] : name).trim() || name;
}

/** A link to the file: the stored copy on the Inbox tab, or the document itself in the repo. */
export function fileUrl(f: { kind: string; filePath: string | null; repo: string | null; fileSha: string | null }): string | null {
  if (!f.filePath) return null;
  if (f.kind === "inbox") return `/inbox/doc?path=${encodeURIComponent(f.filePath)}${f.fileSha ? `&sha=${encodeURIComponent(f.fileSha)}` : ""}`;
  return null;
}
