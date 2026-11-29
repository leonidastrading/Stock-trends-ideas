/**
 * Import trade ideas from the daily stream file (its machine-readable block).
 * Each idea is researched like an "I noticed something" observation: logged
 * as human-originated, with the term prefixed "stream host:" or
 * "stream agent:" so the Scoring page can score the stream host's calls and
 * the file agent's own calls separately.
 */
import { z } from "zod";
import { KINDS, type Kind } from "@/config/scout";
import { researchCandidate, type ResearchDeps, type ResearchOutcome } from "./research";
import { mergeSameStock } from "./dedupe";
import { normalizeTicker } from "./tickers";

export const importItemSchema = z.object({
  observation: z.string().trim().min(5).max(2000),
  term: z.string().trim().min(2).max(80),
  kind: z.enum(KINDS).catch("event"),
  tickers: z.array(z.string()).max(8).default([]),
  direction: z.enum(["long", "short"]).optional(),
  catalyst_date: z.string().optional(),
  /** host / agent: the daily stream file; bot: a document from the GitHub inbox; you: text pasted into "I noticed something"; site: a new article on a website you asked the scout to follow. */
  source: z.enum(["host", "agent", "bot", "you", "site"]).catch("host"),
  confirmed: z.string().optional(),
  stream_time: z.string().optional(),
  /** Optional extras from outside bots (see the Inbox tab's format). */
  company: z.string().max(120).optional(),
  invalidation: z.string().max(400).optional(),
  horizon_days: z.number().int().min(1).max(180).optional().catch(undefined),
  sources: z.array(z.string().max(300)).max(10).optional().catch(undefined),
  /** Where the idea itself came from, for scoring by source: who made or reported it, on what kind of platform, the link and when. */
  author: z.string().trim().max(120).optional().catch(undefined),
  source_type: z.string().trim().toLowerCase().max(30).optional().catch(undefined),
  source_url: z.string().trim().max(300).optional().catch(undefined),
  published_at: z.string().trim().max(40).optional().catch(undefined),
});
export type ImportItem = z.infer<typeof importItemSchema>;

/** Accepts the JSON block as pasted, including PDF line wraps and ```json fences. */
export function parseImport(text: string): { items: ImportItem[]; errors: string[] } {
  // A whole JSON file: { "ideas": [...] } (the Inbox format) or a bare array.
  try {
    const whole = JSON.parse(text.replace(/^\uFEFF/, ""));
    const arr = Array.isArray(whole) ? whole : Array.isArray(whole?.ideas) ? whole.ideas : null;
    if (arr) return validateItems(arr);
  } catch {
    /* not a whole JSON file: look for the block inside prose */
  }
  const body = text.replace(/```(?:json)?/g, "").replace(/[\r\n]+/g, " ").trim();
  // The block is an array of objects: start at a "[" followed by "{" (not "[context unclear]" in the prose).
  const starts = [...body.matchAll(/\[\s*\{/g)].map((m) => m.index!);
  const end = body.lastIndexOf("]");
  if (!starts.length || end < starts[0]) return { items: [], errors: ["no JSON array found"] };
  let raw: unknown;
  let lastErr = "";
  for (const start of starts) {
    try {
      raw = JSON.parse(body.slice(start, end + 1));
      break;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  if (raw === undefined) return { items: [], errors: [`not valid JSON: ${lastErr}`] };
  if (!Array.isArray(raw)) return { items: [], errors: ["expected a JSON array"] };
  return validateItems(raw);
}

function validateItems(raw: unknown[]): { items: ImportItem[]; errors: string[] } {
  const items: ImportItem[] = [];
  const errors: string[] = [];
  raw.forEach((x, i) => {
    const r = importItemSchema.safeParse(x);
    if (r.success) items.push(r.data);
    else errors.push(`item ${i + 1}: ${r.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ")}`);
  });
  return { items, errors };
}

export const importTerm = (it: ImportItem) => (it.source === "you" ? it.term : it.source === "bot" ? `inbox: ${it.term}` : it.source === "site" ? `site: ${it.term}` : `stream ${it.source}: ${it.term}`).slice(0, 80);

export function importObservation(it: ImportItem, label: string): string {
  const who = it.source === "host" ? "the stream host's idea" : it.source === "bot" ? "an idea from Vadim's research bot" : it.source === "you" ? "an idea in text Vadim pasted in" : it.source === "site" ? "an idea the scout read in a new article on a website Vadim follows" : "the file agent's own idea";
  const bits = [
    it.observation,
    it.source === "bot" ? ` (From the inbox document "${label}"; ${who}` : it.source === "you" ? ` (From ${who}` : it.source === "site" ? ` (From ${label}; ${who}` : ` (From the ${label} daily stream file; ${who}`,
    it.direction ? `; proposed direction: ${it.direction}` : "",
    it.catalyst_date ? `; catalyst date: ${it.catalyst_date}` : "",
    it.confirmed ? `; facts confirmed: ${it.confirmed}` : "",
    it.stream_time ? `; stream time ${it.stream_time}` : "",
    it.company ? `; company named: ${it.company}` : "",
    it.horizon_days ? `; expected horizon ${it.horizon_days} days` : "",
    it.invalidation ? `; would be proven wrong by: ${it.invalidation}` : "",
    it.sources?.length ? `; sources: ${it.sources.join(", ")}` : "",
    ".)",
  ];
  return bits.join("").slice(0, 2000);
}

/** The exact file a batch of ideas came from, when there is one: an inbox file (repo, path, git blob sha) or an uploaded document's name. */
export interface SourceFile { kind?: FileProvenance["kind"]; repo?: string | null; path: string; sha?: string | null }

/** Kept with the card (never shown to the model), so results can be scored by the file and bot that sent the idea. */
export interface FileProvenance { kind: "inbox" | "upload" | "pasted" | "site" | "stream"; path: string | null; sha: string | null; repo: string | null; label: string; term: string }

/** Pure: where an import item came from, with the file when the caller knows it. */
export function provenanceOf(it: ImportItem, label: string, file?: SourceFile | null): FileProvenance {
  const kind: FileProvenance["kind"] = file?.kind ?? (it.source === "bot" ? "inbox" : it.source === "site" ? "site" : it.source === "you" ? (/^uploaded /.test(label) ? "upload" : "pasted") : "stream");
  return { kind, path: file?.path ?? null, sha: file?.sha ?? null, repo: file?.repo ?? null, label, term: importTerm(it) };
}

/** One import item as the research step takes it (the same for an item researched now and one that waits in the queue). */
export function importResearchInput(it: ImportItem, label: string, file?: SourceFile | null) {
  const tickers = it.tickers.map(normalizeTicker).filter((t): t is string => !!t).slice(0, 5);
  return { origin: (it.source === "site" ? "scout" : "human") as "scout" | "human", term: importTerm(it), kindHint: it.kind as Kind, tickersHint: tickers, observation: importObservation(it, label), provenance: provenanceOf(it, label, file) };
}

export interface ImportResult { term: string; outcome: string; cardId?: number; reason?: string }

/** Research the items, a few at a time. */
export async function runImport(all: ImportItem[], deps: ResearchDeps, label: string, concurrency = 3, from?: { label: string; url?: string | null }, file?: SourceFile | null): Promise<ImportResult[]> {
  // Two angles on the same stock and direction from one document are one call, researched once.
  const items = mergeSameStock(all);
  const out: ImportResult[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const it = items[next++];
      const input = importResearchInput(it, label, file), tickers = input.tickersHint;
      let r: ResearchOutcome;
      try {
        const go = () => researchCandidate(input, deps);
        if (from) {
          // Asked for on the Research tab (an uploaded document): each idea is listed there with its result.
          const { tracked } = await import("./research-requests");
          let got: ResearchOutcome | undefined;
          await tracked({ term: importTerm(it), tickers, from }, async () => { got = await go(); return got.outcome === "card" ? { outcome: "card", cardId: got.card.id, status: got.card.status } : { outcome: got.outcome, reason: got.reason }; });
          r = got!;
        } else r = await go();
      } catch (err) {
        out.push({ term: importTerm(it), outcome: "error", reason: err instanceof Error ? err.message : String(err) });
        continue;
      }
      out.push(r.outcome === "card" ? { term: importTerm(it), outcome: `card: ${r.card.status}`, cardId: r.card.id } : { term: importTerm(it), outcome: r.outcome, reason: r.reason });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}
