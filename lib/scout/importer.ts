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

/** Why ideas of a file did not fit the format, in words a person can act on: reason → how many ideas. */
export type FormatProblems = Record<string, number>;

/** Pure: one zod issue as a plain reason. */
function problemOf(path: string, code: string): string {
  if (path === "confirmed") return '"confirmed" must be text (which facts, confirmed by whom), not true/false';
  if (path === "direction") return '"direction" must be exactly long or short (leave it out for no view)';
  if (path === "term") return code === "too_big" ? '"term" is over 80 characters' : '"term" is missing or too short';
  if (path === "observation") return code === "too_big" ? '"observation" is over 2,000 characters' : '"observation" is missing or too short';
  if (path.startsWith("tickers")) return '"tickers" must be a list of at most 8 symbols';
  if (path === "invalidation") return '"invalidation" must be text of at most 400 characters';
  if (path === "company") return '"company" must be text of at most 120 characters';
  return `"${path || "idea"}" is not in the format`;
}

/**
 * Pure: the sentence the Inbox tab shows for a file whose ideas did not all fit the format as written (null when all
 * did). `failed` could not be read at all; `repaired` had small slips and were read all the same.
 */
export function formatNote(problems: FormatProblems, failed: number, total: number, modelKept: number | null, repaired = 0): string | null {
  if (!failed && !repaired) return null;
  const why = Object.entries(problems).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} (${n})`).join("; ");
  if (modelKept !== null) return `none of the file's ${total} ideas could be read as written, so the model read the file as plain text instead and kept ${modelKept} (an extra AI call): ${why}`;
  const parts = [repaired ? `${repaired} of ${total} ideas had small format slips and were read all the same` : "", failed ? `${failed} of ${total} could not be read and were left out (each is listed in Inbox results)` : ""].filter(Boolean);
  return `${parts.join("; ")}: ${why}`;
}

/** Accepts the JSON block as pasted, including PDF line wraps and ```json fences. */
export function parseImport(text: string): { items: ImportItem[]; errors: string[]; problems?: FormatProblems; total?: number; leftOut?: LeftOut[]; repaired?: number } {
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

/** An idea that could not be read: what there was of it, and why it was left out. */
export interface LeftOut { item: ImportItem; why: string[] }

const LONG = /^(long|buy|bull(ish)?|up)\b/i, SHORT = /^(short|sell|bear(ish)?|down)\b/i;

/**
 * Pure: an idea as far as it can be read, small slips put right: text cut to its limit, "bullish"/"up for X" read as
 * long and "bearish"/"down ..." as short (anything else: no view), "confirmed": true/false turned into words (with the
 * bot's own label, such as "verified" or "rumor", when it gives one), a field of the wrong type left empty.
 */
export function looseItem(raw: unknown): ImportItem {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
  const term = text(o.term, 80) ?? "(idea with no term)";
  const dir = typeof o.direction === "string" ? o.direction.trim() : "";
  const label = text(o.label, 40);
  const confirmed = typeof o.confirmed === "boolean" ? `${o.confirmed ? "marked confirmed" : "marked not confirmed"} by the bot${label ? ` (its label: ${label})` : ""}` : text(o.confirmed, 400);
  return {
    term, observation: text(o.observation, 2000) ?? term, kind: (KINDS as readonly string[]).includes(String(o.kind)) ? (o.kind as Kind) : "event",
    tickers: Array.isArray(o.tickers) ? o.tickers.filter((t): t is string => typeof t === "string").slice(0, 8) : [],
    direction: LONG.test(dir) ? "long" : SHORT.test(dir) ? "short" : undefined, catalyst_date: text(o.catalyst_date, 40), source: (["host", "agent", "bot", "you", "site"] as const).find((x) => x === o.source) ?? "host", stream_time: text(o.stream_time, 40),
    confirmed, company: text(o.company, 120), invalidation: text(o.invalidation, 400),
    horizon_days: typeof o.horizon_days === "number" && Number.isInteger(o.horizon_days) && o.horizon_days >= 1 && o.horizon_days <= 180 ? o.horizon_days : undefined,
    sources: Array.isArray(o.sources) ? o.sources.filter((u): u is string => typeof u === "string" && u.length <= 300).slice(0, 10) : undefined,
    author: text(o.author, 120), source_type: text(o.source_type, 30)?.toLowerCase(), source_url: text(o.source_url, 300), published_at: text(o.published_at, 40),
  };
}

/** Pure: can an idea that failed the format be read all the same? It needs its own name and its own facts; nothing else is essential. */
const readable = (raw: unknown) => { const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>; return typeof o.term === "string" && o.term.trim().length >= 2 && typeof o.observation === "string" && o.observation.trim().length >= 5; };

/**
 * Every idea in the file is read. One written exactly to the format is taken as is; one with small slips (a headline
 * for a term, "bullish" for long, true for "confirmed") is put right and taken too, in the file's order, and the
 * slips are counted so the Inbox tab can say so. Only an idea with no name or no facts is left out, and listed.
 */
function validateItems(raw: unknown[]): { items: ImportItem[]; errors: string[]; problems: FormatProblems; total: number; leftOut: LeftOut[]; repaired: number } {
  const items: ImportItem[] = [];
  const errors: string[] = [];
  const problems: FormatProblems = {};
  const leftOut: LeftOut[] = [];
  let repaired = 0;
  raw.forEach((x, i) => {
    const r = importItemSchema.safeParse(x);
    if (r.success) { items.push(r.data); return; }
    const why = [...new Set(r.error.issues.map((e) => problemOf(e.path.join("."), e.code)))];
    for (const w of why) problems[w] = (problems[w] ?? 0) + 1;
    const fixed = readable(x) ? importItemSchema.safeParse(looseItem(x)) : null;
    if (fixed?.success) { items.push(fixed.data); repaired++; return; }
    errors.push(`item ${i + 1}: ${r.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ")}`);
    leftOut.push({ item: looseItem(x), why });
  });
  return { items, errors, problems, total: raw.length, leftOut, repaired };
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
/** The original item behind an idea: the outlet, who wrote or said it, its link and when it was published (each null when not given). */
export interface OriginSource { outlet: string | null; author: string | null; url: string | null; publishedAt: string | null }

/** Pure: the outlet a link is on ("reuters.com"), else the kind of source given. */
export function outletOf(url: string | null | undefined, type?: string | null): string | null {
  try { if (url && /^https?:\/\//i.test(url)) return new URL(url).hostname.replace(/^www\./, ""); } catch { /* not a link */ }
  return type?.trim() || null;
}

/** Pure: an idea's own source fields as an origin, or null when it gives none. */
export function originOf(it: Pick<ImportItem, "author" | "source_url" | "published_at" | "source_type" | "sources">): OriginSource | null {
  const url = it.source_url?.trim() || it.sources?.find((s) => /^https?:\/\//i.test(s)) || null;
  const o = { outlet: outletOf(url, it.source_type), author: it.author?.trim() || null, url, publishedAt: it.published_at?.trim() || null };
  return o.outlet || o.author || o.url || o.publishedAt ? o : null;
}

export interface FileProvenance { kind: "inbox" | "upload" | "pasted" | "site" | "stream"; path: string | null; sha: string | null; repo: string | null; label: string; term: string; origin?: OriginSource | null }

/** Pure: where an import item came from, with the file when the caller knows it. */
export function provenanceOf(it: ImportItem, label: string, file?: SourceFile | null): FileProvenance {
  const kind: FileProvenance["kind"] = file?.kind ?? (it.source === "bot" ? "inbox" : it.source === "site" ? "site" : it.source === "you" ? (/^uploaded /.test(label) ? "upload" : "pasted") : "stream");
  return { kind, path: file?.path ?? null, sha: file?.sha ?? null, repo: file?.repo ?? null, label, term: importTerm(it), origin: originOf(it) };
}

/** Platforms a file name, bot name or an idea's sources can name, as written in a card. */
const PLATFORMS: Array<[RegExp, string]> = [
  [/discord/i, "Discord"], [/reddit|(^|[^a-z])r\/\w/i, "Reddit"], [/youtube|(^|[^a-z])yt([^a-z]|$)/i, "YouTube"], [/stocktwits/i, "Stocktwits"],
  [/twitter|(^|[^a-z])x\.com|(^|[-_ ])x([-_ ]|$)/i, "X (Twitter)"], [/telegram/i, "Telegram"], [/substack/i, "Substack"], [/tiktok/i, "TikTok"],
  [/seeking ?alpha/i, "Seeking Alpha"], [/twitch/i, "Twitch"], [/podcast/i, "a podcast"], [/grok/i, "Grok"], [/chatgpt|openai/i, "ChatGPT"], [/gemini/i, "Gemini"], [/perplexity/i, "Perplexity"],
];

/**
 * Pure: where an imported idea came from, in full, for the research prompt: the platform, the file (whose name says
 * the community, channel or account) and the idea's own sources. None of these ideas is Vadim's own observation, so
 * the card must credit its claims and checks to this source by name (card #947 wrote "Vadim checked the price" for a
 * Discord chat read by a bot).
 */
export function ideaSource(it: Pick<ImportItem, "source" | "sources">, label: string, file?: SourceFile | null): string {
  const name = (file?.path ?? label).split("/").pop()!.replace(/\.[^.]+$/, "");
  const hay = [name, label, ...(it.sources ?? [])].join(" ");
  const found = [...new Set(PLATFORMS.filter(([re]) => re.test(hay)).map(([, p]) => p))];
  const where = found.length ? ` Platforms named: ${found.join(", ")}.` : "";
  const srcs = it.sources?.length ? ` Its own sources: ${it.sources.join(", ")}.` : "";
  const base = it.source === "bot" ? `an idea from Vadim's research bot, which read it elsewhere; the bot's file is "${name}"${file?.path ? ` (${file.path})` : ""}, and its name says where the bot read it (platform, server or community, channel, account, and the AI that summarized it)`
    : it.source === "you" ? `text Vadim pasted in ("${label}"); its claims and checks are the text's author's, not Vadim's`
    : it.source === "site" ? `an article the scout read on ${label}, a website Vadim follows`
    : `the ${label} daily stream file (${it.source === "host" ? "the stream host's idea" : "the file agent's own idea"})`;
  return `${base}.${where}${srcs}`;
}

/** One import item as the research step takes it (the same for an item researched now and one that waits in the queue). */
export function importResearchInput(it: ImportItem, label: string, file?: SourceFile | null) {
  const tickers = it.tickers.map(normalizeTicker).filter((t): t is string => !!t).slice(0, 5);
  return { origin: (it.source === "site" ? "scout" : "human") as "scout" | "human", term: importTerm(it), kindHint: it.kind as Kind, tickersHint: tickers, observation: importObservation(it, label), from: ideaSource(it, label, file), provenance: provenanceOf(it, label, file) };
}

export interface ImportResult { term: string; outcome: string; cardId?: number; reason?: string }

/** Research the items, a few at a time. */
/**
 * Time limits for one call (epoch ms): no new idea starts after `stopStarting`, and at `giveUp` the call records what it
 * has and returns, with each idea still being researched marked as cut off. Ideas never started go into `left`, for
 * the caller to hand on, so a slow call is never killed at the function's limit with nothing recorded.
 */
export interface ImportLimits { stopStarting?: number; giveUp?: number; left?: ImportItem[] }

export async function runImport(all: ImportItem[], deps: ResearchDeps, label: string, concurrency = 3, from?: { label: string; url?: string | null }, file?: SourceFile | null, limits: ImportLimits = {}): Promise<ImportResult[]> {
  // Two angles on the same stock and direction from one document are one call, researched once.
  const items = mergeSameStock(all);
  const out: ImportResult[] = [];
  const busy = new Set<ImportItem>();
  let next = 0, done = false;
  const worker = async () => {
    while (next < items.length && !done) {
      if (limits.stopStarting !== undefined && Date.now() > limits.stopStarting) break;
      const it = items[next++];
      busy.add(it);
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
        busy.delete(it);
        if (!done) out.push({ term: importTerm(it), outcome: "error", reason: err instanceof Error ? err.message : String(err) });
        continue;
      }
      busy.delete(it);
      if (!done) out.push(r.outcome === "card" ? { term: importTerm(it), outcome: `card: ${r.card.status}`, cardId: r.card.id } : { term: importTerm(it), outcome: r.outcome, reason: r.reason });
    }
  };
  const all3 = Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cut = limits.giveUp === undefined ? null : new Promise<"cut">((res) => { timer = setTimeout(() => res("cut"), Math.max(0, limits.giveUp! - Date.now())); });
  const how = await (cut ? Promise.race([all3, cut]) : all3);
  if (timer) clearTimeout(timer);
  if (how === "cut") {
    done = true;
    for (const it of busy) out.push({ term: importTerm(it), outcome: "error", reason: "cut off: still being researched at the call's time limit (a card may still have been written)" });
  }
  limits.left?.push(...items.slice(next));
  return out;
}
