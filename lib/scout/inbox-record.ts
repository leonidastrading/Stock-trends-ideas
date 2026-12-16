/**
 * Track record of documents received: each GitHub inbox file, and each import
 * pasted on the page or posted to /api/cron/import, with what the scout did:
 * how the ideas were read, how many, and each idea's outcome (card and status,
 * or why it was rejected).
 */
export interface InboxFileRow { path: string; readAt: string; result: Record<string, unknown> | null }
export interface ImportRun { id: number; startedAt: string; finishedAt: string | null; status: string; detail: unknown; error: string | null }
export interface IdeaOutcome { term: string; outcome: string; cardId?: number; reason?: string }

export interface RecordRow {
  receivedAt: string;
  how: "github" | "pasted or posted";
  file: string | null;
  label: string;
  read: string;
  /** Set when ideas of the file did not fit the Inbox format: how many, why, and what the reader did instead. */
  format?: string | null;
  ideas: number | null;
  error: string | null;
  researchedAt: string | null;
  researchStatus: string | null;
  outcomes: IdeaOutcome[];
}

export const labelOf = (path: string) => (path.split("/").pop() ?? path).replace(/\.[^.]+$/, "").slice(0, 40);

/** Pure: join inbox files with the import runs they started (by label, the run starting after the file was read). */
/** Pure: each idea's latest result across a file's runs (an idea sent again, or handed on, shows what came of it last). */
export function latestPerIdea(runs: ImportRun[]): IdeaOutcome[] {
  const by = new Map<string, IdeaOutcome>();
  for (const x of [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    for (const r of (x.detail as { results?: IdeaOutcome[] } | null)?.results ?? []) {
      const k = String(r.term ?? "").toLowerCase();
      by.delete(k); // the later result, in its own place in the order
      by.set(k, r);
    }
  }
  return [...by.values()];
}

export function trackRecord(files: InboxFileRow[], runs: ImportRun[]): RecordRow[] {
  const used = new Set<number>();
  const rows: RecordRow[] = [];
  for (const f of files) {
    const label = labelOf(f.path);
    const r = f.result ?? {};
    if (typeof r.via === "string" && r.via.startsWith("twin of ")) continue; // the PDF whose text twin was read
    const first = runs
      .filter((x) => !used.has(x.id) && (x.detail as { label?: string } | null)?.label === label && Date.parse(x.startedAt) >= Date.parse(f.readAt) - 60_000)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))[0];
    // A file with many ideas is researched over several runs (12 ideas each): all of them are this file's.
    const fileOf = (x: ImportRun) => (x.detail as { file?: { path?: string; sha?: string | null } } | null)?.file;
    const mine = first ? [first, ...runs.filter((x) => x !== first && !used.has(x.id) && fileOf(x)?.path === f.path && fileOf(first)?.path === f.path && (fileOf(x)?.sha ?? null) === (fileOf(first)?.sha ?? null))] : [];
    for (const x of mine) used.add(x.id);
    const open = mine.find((x) => !x.finishedAt);
    const run = first ? { finishedAt: open ? null : mine.map((x) => x.finishedAt!).sort().pop()!, status: open ? open.status : mine.find((x) => x.status !== "ok")?.status ?? first.status, results: latestPerIdea(mine) } : null;
    rows.push({
      receivedAt: f.readAt, how: "github", file: f.path, label,
      read: r.error ? "could not be read" : r.via === "block" ? "JSON ideas read directly" : r.via === "model" ? "ideas extracted by the model from the text" : String(r.via ?? "—"),
      format: typeof r.format === "string" ? r.format : null,
      ideas: typeof r.ideas === "number" ? r.ideas : null, error: typeof r.error === "string" ? r.error : null,
      researchedAt: run?.finishedAt ?? null, researchStatus: run ? run.status : r.ideas ? "queued" : null,
      outcomes: run?.results ?? [],
    });
  }
  for (const run of runs.filter((x) => !used.has(x.id))) {
    const d = (run.detail ?? {}) as { label?: string; results?: IdeaOutcome[] };
    rows.push({ receivedAt: run.startedAt, how: "pasted or posted", file: null, label: d.label ?? "—", read: "JSON ideas read directly", ideas: d.results?.length ?? null, error: run.error, researchedAt: run.finishedAt, researchStatus: run.status, outcomes: d.results ?? [] });
  }
  return rows.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}
