/**
 * Every idea in every inbox file, one row each, kept for analysis (table inbox_ideas, append-only): the file and its
 * version, the bot, where the idea itself came from (author, kind of source, link, publication date, the domains and
 * platforms of every link it cites), every field the bot or the model gave, and whether it was folded into another idea
 * from the same file on the same stock. What became of each idea is joined in the view inbox_idea_results (its card,
 * the card's gate status and its paper track); outcomes without a card (rejected, error, queued) are kept in
 * inbox_idea_outcomes.
 */
import { docKind } from "./origin-tag";
import { importItemSchema, importTerm, type ImportItem } from "./importer";
import { mergeWithPlan } from "./dedupe";
import { normalizeTicker } from "./tickers";

import { SOURCE_TYPES, type SourceType } from "./source-types";
export { SOURCE_TYPES, type SourceType };

/** Platforms by web domain (a domain or any of its subdomains). */
const DOMAIN_TYPES: Array<[RegExp, SourceType]> = [
  [/(^|\.)(youtube\.com|youtu\.be)$/, "youtube"], [/(^|\.)(x\.com|twitter\.com|nitter\.net)$/, "x"], [/(^|\.)(reddit\.com|redd\.it)$/, "reddit"],
  [/(^|\.)stocktwits\.com$/, "stocktwits"], [/(^|\.)(discord\.com|discord\.gg|discordapp\.com)$/, "discord"], [/(^|\.)(t\.me|telegram\.org)$/, "telegram"],
  [/(^|\.)substack\.com$/, "substack"], [/(^|\.)(beehiiv\.com|mailchi\.mp|convertkit\.com|ghost\.io)$/, "newsletter"],
  [/(^|\.)(spotify\.com|podcasts\.apple\.com|podbean\.com|anchor\.fm|transistor\.fm)$/, "podcast"], [/(^|\.)tiktok\.com$/, "tiktok"],
  [/(^|\.)sec\.gov$/, "filing"], [/(^|\.)(courtlistener\.com|pacer\.gov|uscourts\.gov)$/, "court"], [/\.gov$|\.mil$|(^|\.)europa\.eu$/, "government"],
  [/(^|\.)(businesswire\.com|prnewswire\.com|globenewswire\.com|accesswire\.com|newsfilecorp\.com)$/, "press_release"],
  [/(^|\.)(seekingalpha\.com|tipranks\.com|marketbeat\.com|zacks\.com|morningstar\.com)$/, "analyst"],
  [/(^|\.)(reuters\.com|bloomberg\.com|wsj\.com|ft\.com|cnbc\.com|marketwatch\.com|barrons\.com|nytimes\.com|apnews\.com|axios\.com|theinformation\.com|finance\.yahoo\.com|benzinga\.com|fool\.com|investing\.com|businessinsider\.com|techcrunch\.com|theverge\.com|cnn\.com|bbc\.co\.uk|fortune\.com|forbes\.com|semafor\.com|politico\.com|nikkei\.com|scmp\.com)$/, "news"],
  [/(^|\.)(medium\.com|wordpress\.com|blogspot\.com)$/, "blog"], [/(^|\.)(stockanalysis\.com|finviz\.com|macrotrends\.net|tradingeconomics\.com|fred\.stlouisfed\.org|ycharts\.com)$/, "data"],
];

/** Pure: the host of a link, without "www." (null for anything that is not an http(s) link). */
export function domainOf(url: string): string | null {
  try {
    const u = new URL(url.trim());
    if (!/^https?:$/.test(u.protocol)) return null;
    return u.hostname.toLowerCase().replace(/^www\.|^m\.|^mobile\./, "") || null;
  } catch {
    return null;
  }
}

export const typeOfDomain = (d: string): SourceType | null => DOMAIN_TYPES.find(([re]) => re.test(d))?.[1] ?? null;

/** Pure: a declared source type in the closest known word ("Twitter" → x, "YT" → youtube), or "other". */
export function normalType(t: string | null | undefined): SourceType | null {
  const s = (t ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!s) return null;
  if ((SOURCE_TYPES as readonly string[]).includes(s)) return s as SourceType;
  if (/^(twitter|tweet|x_post|x\.com)$/.test(s)) return "x";
  if (/^(yt|youtube_video|video)$/.test(s)) return "youtube";
  if (/^(sec|sec_filing|8_?k|10_?k|10_?q|13d|form_4)$/.test(s)) return "filing";
  if (/^(pr|press|wire)$/.test(s)) return "press_release";
  if (/^(article|media|newspaper)$/.test(s)) return "news";
  if (/^(ir|investor_relations|earnings_call|transcript)$/.test(s)) return "company";
  return "other";
}

const URL_RE = /https?:\/\/[^\s"'<>)\]]+/g;

/** Pure: an author name as one key for grouping (case, spaces and a leading @ ignored). */
export const authorKey = (a: string | null | undefined) => (a ?? "").trim().replace(/^@+/, "").replace(/\s+/g, " ").toLowerCase() || null;

export interface FileMeta { path: string; sha: string | null; repo: string | null; bytes: number | null; via: "block" | "model" | "log"; readAt: string; kind: "inbox" | "upload" }

export interface IdeaRow {
  filePath: string; fileSha: string | null; repo: string | null; fileKind: "inbox" | "upload"; fileName: string; fileExt: string; fileBytes: number | null;
  bot: string; botDeclared: string | null; generatedAt: string | null; readAt: string; via: "block" | "model" | "log"; docKind: string | null;
  ideaNo: number; mergedInto: number | null; importTerm: string; term: string; kind: string; tickers: string[]; direction: string | null;
  catalystDate: string | null; horizonDays: number | null; company: string | null; confirmed: string | null; invalidation: string | null; observation: string;
  sources: string[]; sourceUrl: string | null; author: string | null; authorKey: string | null; sourceType: SourceType | null; sourceTypes: SourceType[];
  sourceDomains: string[]; publishedAt: string | null; recorded: "at read" | "rebuilt from the file" | "rebuilt from the log";
}

/** Pure: the bot and generated_at a file in the Inbox format declares at its top. */
export function fileMetaFromText(text: string | null | undefined): { bot: string | null; generatedAt: string | null } {
  try {
    const o = JSON.parse((text ?? "").replace(/^﻿/, ""));
    if (o && typeof o === "object" && !Array.isArray(o)) return { bot: typeof o.bot === "string" ? o.bot.trim().slice(0, 80) || null : null, generatedAt: typeof o.generated_at === "string" ? o.generated_at.slice(0, 40) : null };
  } catch {
    /* not a JSON file */
  }
  return { bot: null, generatedAt: null };
}

/**
 * Pure: one row per idea in a file, in the file's order, with the same-stock merge the import applies (a merged idea
 * points at the idea it was folded into, and shares its research term).
 */
export function ideaRows(items: ImportItem[], meta: FileMeta, fileText: string | null, botFromName: (path: string) => string, recorded: IdeaRow["recorded"] = "at read"): IdeaRow[] {
  const { merged, into } = mergeWithPlan(items);
  const keptTerm = new Map<number, string>();
  let k = 0;
  into.forEach((target, i) => { if (target === i) keptTerm.set(i, importTerm(merged[k++])); });
  const declared = fileMetaFromText(fileText);
  const name = meta.path.split("/").pop() ?? meta.path;
  return items.map((it, i) => {
    const links = [...new Set([...(it.sources ?? []), ...(it.source_url ? [it.source_url] : []), ...(it.observation.match(URL_RE) ?? [])].map((u) => u.trim()).filter(Boolean))];
    const domains = [...new Set(links.map(domainOf).filter((d): d is string => !!d))];
    const declaredType = normalType(it.source_type);
    const types = [...new Set([...(declaredType ? [declaredType] : []), ...domains.map(typeOfDomain).filter((t): t is SourceType => !!t)])];
    const urlType = it.source_url ? (() => { const d = domainOf(it.source_url!); return d ? typeOfDomain(d) : null; })() : null;
    return {
      filePath: meta.path, fileSha: meta.sha, repo: meta.repo, fileKind: meta.kind, fileName: name, fileExt: (/\.([^.]+)$/.exec(name)?.[1] ?? "").toLowerCase(), fileBytes: meta.bytes,
      bot: meta.kind === "inbox" ? botFromName(meta.path) : "uploaded document", botDeclared: declared.bot, generatedAt: declared.generatedAt, readAt: meta.readAt, via: meta.via, docKind: docKind(name),
      ideaNo: i + 1, mergedInto: into[i] === i ? null : into[i] + 1, importTerm: keptTerm.get(into[i]) ?? importTerm(it), term: it.term, kind: it.kind,
      tickers: it.tickers.map(normalizeTicker).filter((t): t is string => !!t), direction: it.direction ?? null, catalystDate: it.catalyst_date ?? null,
      horizonDays: it.horizon_days ?? null, company: it.company ?? null, confirmed: it.confirmed ?? null, invalidation: it.invalidation ?? null, observation: it.observation,
      sources: links, sourceUrl: it.source_url ?? null, author: it.author?.trim() || null, authorKey: authorKey(it.author), sourceType: declaredType ?? urlType ?? types[0] ?? null, sourceTypes: types,
      sourceDomains: domains, publishedAt: it.published_at ?? null, recorded,
    };
  });
}

/**
 * Pure: rows for the ideas of a file that did not fit the format and were left out. Numbered after the ideas that were
 * read, never merged, and under a term of their own so no card or outcome of another idea can attach to them.
 */
export function leftOutRows(leftOut: Array<{ item: ImportItem }>, read: number, meta: FileMeta, fileText: string | null, botFromName: (path: string) => string): IdeaRow[] {
  return leftOut.flatMap(({ item }, k) => ideaRows([item], meta, fileText, botFromName).map((row) => ({ ...row, ideaNo: read + k + 1, mergedInto: null, importTerm: `left out ${read + k + 1}: ${item.term}`.slice(0, 80) })));
}

/** Store the ideas of one file version (once: a second call for the same file version changes nothing). */
export async function recordIdeas(rows: IdeaRow[]): Promise<number> {
  if (!rows.length) return 0;
  const store = await import("./store");
  return store.addInboxIdeas(rows);
}

/** Store what research made of each idea of a file (card, rejection, error, queued). Append-only. */
export async function recordOutcomes(file: { path: string; sha?: string | null }, results: Array<{ term: string; outcome: string; cardId?: number; reason?: string }>): Promise<void> {
  if (!results.length) return;
  const store = await import("./store");
  await store.addInboxOutcomes(file.path, file.sha ?? null, results);
}

/** Pure: an import's observation back to the idea's own text and links (the "(From the inbox document ...)" tail removed). */
export function splitObservation(o: string): { text: string; sources: string[] } {
  const at = o.indexOf(" (From the inbox document ");
  const tail = at >= 0 ? o.slice(at) : "";
  const sources = /; sources: ([^)]*?)(?:\.\)|$)/.exec(tail)?.[1]?.split(/,\s*/).filter(Boolean) ?? [];
  return { text: (at >= 0 ? o.slice(0, at) : o).trim(), sources };
}

/**
 * Store the ideas of inbox files read before ideas were kept: from the file's kept text when it is in the Inbox JSON
 * format (every field), otherwise from the import log (the research term, the observation, tickers and kind as they
 * were researched). Outcomes of those runs are stored too. Returns a line for the job log.
 */
export async function backfillInboxIdeas(deadline = Infinity): Promise<string> {
  const store = await import("./store");
  const { linksFromLog, botOf } = await import("./card-files");
  const { parseImport } = await import("./importer");
  const [files, runs, haveIdeas, haveOutcomes] = await Promise.all([store.inboxFilesWithText(), store.runsByAction("import", 5000), store.inboxIdeaFiles(), store.inboxOutcomeFiles()]);
  const repo = process.env.GITHUB_INBOX_REPO?.trim() || null;
  const { matched } = linksFromLog(files, runs);
  const runOf = new Map(matched.map((m) => [`${m.src.path}@${m.src.sha ?? ""}`, m]));
  let fromFile = 0, fromLog = 0, outcomes = 0;
  // Outcomes first (cheap): every matched run whose file has none stored.
  for (const m of matched) {
    const key = `${m.src.path}@${m.src.sha ?? ""}`;
    if (haveOutcomes.has(key)) continue;
    const results = ((m.run.detail as { results?: Array<{ term?: string; outcome?: string; cardId?: number; reason?: string }> } | null)?.results ?? []).filter((r) => r.term && r.outcome) as Array<{ term: string; outcome: string; cardId?: number; reason?: string }>;
    if (results.length) { await store.addInboxOutcomes(m.src.path, m.src.sha, results); outcomes++; }
  }
  for (const f of files) {
    if (Date.now() > deadline) break;
    const r = f.result ?? {};
    if (r.error || (typeof r.via === "string" && r.via.startsWith("twin of ")) || !r.ideas || haveIdeas.has(`${f.path}@${f.sha}`)) continue;
    const meta: FileMeta = { path: f.path, sha: f.sha, repo, bytes: f.text ? f.text.length : null, via: "block", readAt: f.readAt, kind: "inbox" };
    const block = f.text ? parseImport(f.text).items.map((i) => ({ ...i, source: "bot" as const })) : [];
    if (block.length) { await recordIdeas(ideaRows(block, meta, f.text, botOf, "rebuilt from the file")); fromFile++; continue; }
    const m = runOf.get(`${f.path}@${f.sha}`);
    const terms = ((m?.run.detail as { results?: Array<{ term?: string }> } | null)?.results ?? []).map((x) => x.term).filter((t): t is string => !!t);
    if (!terms.length) continue;
    const cands = await store.firstCandidates(terms);
    const items: ImportItem[] = terms.map((t) => {
      const c = cands.get(t.toLowerCase());
      const { text, sources } = splitObservation(c?.observation ?? "");
      return { term: t.replace(/^inbox: /i, ""), observation: text || t, kind: (c?.kind ?? "event") as ImportItem["kind"], tickers: c?.tickers ?? [], source: "bot", sources: sources.length ? sources : undefined };
    });
    // The log holds the ideas as researched (already merged), so each keeps its own research term.
    const rows = ideaRows(items, { ...meta, via: "log" }, f.text, botOf, "rebuilt from the log").map((row, i) => ({ ...row, importTerm: terms[i], mergedInto: null }));
    await recordIdeas(rows);
    fromLog++;
  }
  return `inbox ideas: ${fromFile} file(s) rebuilt from their text, ${fromLog} from the import log; outcomes stored for ${outcomes} file(s)`;
}

/** Pure: a stored idea row back to the idea as it is sent to research (null when it has no name or no facts). */
export function itemOfRow(r: Record<string, unknown>): ImportItem | null {
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const got = importItemSchema.safeParse({
    term: text(r.term), observation: text(r.observation), kind: text(r.kind), tickers: list(r.tickers).slice(0, 8), direction: r.direction === "long" || r.direction === "short" ? r.direction : undefined,
    catalyst_date: text(r.catalyst_date), source: "bot", confirmed: text(r.confirmed), company: text(r.company)?.slice(0, 120), invalidation: text(r.invalidation)?.slice(0, 400),
    horizon_days: typeof r.horizon_days === "number" ? r.horizon_days : undefined, sources: list(r.sources).filter((u) => u.length <= 300).slice(0, 10), author: text(r.author), source_type: text(r.source_type), source_url: text(r.source_url), published_at: text(r.published_at),
  });
  return got.success ? got.data : null;
}

/**
 * Ideas that were read from an inbox file but never researched (until 4 Dec the import took only the first 12 of a
 * file) are sent to research again, file by file, at most once a day per file. Returns a line for the log, or null.
 */
export async function resendMissed(deliver: (items: ImportItem[], label: string, file?: { kind: "inbox"; repo: string | null; path: string; sha: string | null }) => Promise<string>, deadline = Infinity): Promise<string | null> {
  const store = await import("./store");
  const rows = await store.inboxIdeasNeverResearched();
  const byFile = new Map<string, Array<Record<string, unknown>>>();
  for (const r of rows) { const k = `${r.file_path}@${r.file_sha ?? ""}`; byFile.set(k, [...(byFile.get(k) ?? []), r]); }
  const out: string[] = [];
  for (const [key, list] of byFile) {
    if (Date.now() > deadline) break;
    const items = list.map(itemOfRow).filter((x): x is ImportItem => !!x);
    if (!items.length || !(await store.tryLock(`inbox:resend:${key}`.slice(0, 300), 24 * 60))) continue;
    const path = String(list[0].file_path);
    const label = (path.split("/").pop() ?? path).replace(/\.[^.]+$/, "").slice(0, 40);
    const sent = await deliver(items, label, { kind: "inbox", repo: (list[0].repo as string | null) ?? null, path, sha: (list[0].file_sha as string | null) ?? null }).catch((err) => `failed: ${err instanceof Error ? err.message : String(err)}`);
    out.push(`${path}: ${items.length} never researched, ${sent}`);
  }
  return out.length ? `inbox ideas sent again: ${out.join("; ")}`.slice(0, 1500) : null;
}
