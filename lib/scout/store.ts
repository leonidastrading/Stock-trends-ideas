/** Postgres queries for the scout. Thin and typed; no business rules here. */
import { modelFor, SCOUT, SEED_WATCHLIST, type Kind } from "@/config/scout";
import { query as q, type Row } from "../db";
import type { Signal } from "../sources";
import type { Card, CardStatus } from "./card";
import type { Effort } from "./llm";

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const dstr = (v: unknown) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);

// ---------------------------------------------------------------- settings

export interface ScoutSettings {
  enabled: boolean;
  model: string;
  effort: Effort;
  dailyCapUsd: number;
  maxCandidatesPerScan: number;
  discoveryPerScan: number;
  emailDigest: boolean;
  notifyPromoted: boolean;
  notifyStories: boolean;
  notifyReviews: boolean;
  /** Approve the scout's proposed watch-list terms automatically, and retire its quiet ones after 30 days. */
  autoApproveTerms: boolean;
  /** Paper size of an idea sent to the Swing ideas log, and of a speculative one (confidence under 50, which Swing caps in total). */
  swingSize: number;
  swingSpeculativeSize: number;
  /** The earnings desk's own daily AI budget (inside the overall cap); cards beyond it wait for the next day. */
  earningsCapUsd: number;
  /** The daily check of whether rumors came true: its own AI budget. */
  rumorCheckCapUsd: number;
  /** Watching open cards for their invalidation: its own AI budget. */
  invalidationCapUsd: number;
  /** Themes (the daily top 3 consensus ideas): its own AI budget. */
  themesCapUsd: number;
}

export const DEFAULT_SETTINGS: ScoutSettings = {
  enabled: true, model: SCOUT.defaultModel, effort: SCOUT.defaultEffort, dailyCapUsd: SCOUT.defaultDailyCapUsd, maxCandidatesPerScan: SCOUT.maxCandidatesPerScan, discoveryPerScan: SCOUT.discoveryPerScan, emailDigest: true, notifyPromoted: true, notifyStories: true, notifyReviews: true, autoApproveTerms: true,
  swingSize: 2000, swingSpeculativeSize: 1000, earningsCapUsd: 1.5, rumorCheckCapUsd: 0.5, invalidationCapUsd: 0.5, themesCapUsd: 1,
};

export async function loadSettings(): Promise<ScoutSettings> {
  const rows = await q(`SELECT value FROM settings WHERE key = 'scout'`);
  return { ...DEFAULT_SETTINGS, ...(rows[0]?.value ?? {}) };
}

export async function saveSettings(s: ScoutSettings): Promise<void> {
  await q(`INSERT INTO settings (key, value, updated_at) VALUES ('scout', $1, now()) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`, [JSON.stringify(s)]);
}

// ---------------------------------------------------------------- versions

export interface Version { id: number; hash: string; model: string; effort: string; createdAt: string }

export async function ensureVersion(hash: string, model: string, effort: string, spec: unknown): Promise<Version> {
  await q(`INSERT INTO scout_versions (hash, model, effort, spec) VALUES ($1, $2, $3, $4) ON CONFLICT (hash) DO NOTHING`, [hash, model, effort, JSON.stringify(spec)]);
  const r = (await q(`SELECT id, hash, model, effort, created_at FROM scout_versions WHERE hash = $1`, [hash]))[0];
  return { id: Number(r.id), hash: r.hash, model: r.model, effort: r.effort, createdAt: iso(r.created_at)! };
}

export async function listVersions(): Promise<Version[]> {
  return (await q(`SELECT id, hash, model, effort, created_at FROM scout_versions ORDER BY id`)).map((r) => ({ id: Number(r.id), hash: r.hash, model: r.model, effort: r.effort, createdAt: iso(r.created_at)! }));
}

/** Versions whose reply schema defines confidence as a probability of beating SPY (calibration only counts these). */
export async function calibratedVersionIds(): Promise<Set<number>> {
  return new Set((await q(`SELECT id FROM scout_versions WHERE spec::text LIKE '%probability the primary ticker%'`)).map((r) => Number(r.id)));
}

// --------------------------------------------------------------- watchlist

export interface WatchItem { id: number; term: string; kind: Kind; tickers: string[]; addedBy: string; status: "active" | "proposed" | "retired"; note: string | null; addedAt: string }

const toWatch = (r: Row): WatchItem => ({ id: Number(r.id), term: r.term, kind: r.kind, tickers: r.tickers ?? [], addedBy: r.added_by, status: r.status, note: r.note, addedAt: iso(r.added_at)! });

export async function seedWatchlist(): Promise<void> {
  const n = Number((await q(`SELECT count(*) AS n FROM watchlist`))[0].n);
  if (n > 0) return;
  for (const w of SEED_WATCHLIST) await q(`INSERT INTO watchlist (term, kind, tickers, added_by, status) VALUES ($1, $2, $3, 'seed', 'active') ON CONFLICT DO NOTHING`, [w.term, w.kind, w.tickers]);
}

export async function watchlist(status?: WatchItem["status"]): Promise<WatchItem[]> {
  const rows = status ? await q(`SELECT * FROM watchlist WHERE status = $1 ORDER BY added_at`, [status]) : await q(`SELECT * FROM watchlist ORDER BY status, added_at`);
  return rows.map(toWatch);
}

export async function addWatch(w: { term: string; kind: Kind; tickers: string[]; addedBy: string; status: WatchItem["status"]; note?: string }): Promise<WatchItem | null> {
  const rows = await q(
    `INSERT INTO watchlist (term, kind, tickers, added_by, status, note) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING *`,
    [w.term.trim(), w.kind, w.tickers.map((t) => t.toUpperCase()), w.addedBy, w.status, w.note ?? null],
  );
  return rows[0] ? toWatch(rows[0]) : null;
}

export async function setWatchStatus(id: number, status: WatchItem["status"]): Promise<void> {
  await q(`UPDATE watchlist SET status = $2 WHERE id = $1`, [id, status]);
}

// ----------------------------------------------------------------- signals

export async function saveSignals(term: string, signals: Signal[], measuredOn: string | null = null): Promise<void> {
  for (const s of signals) {
    await q(
      `INSERT INTO signals (source, term, metric, as_of, value, baseline, change_vs_12m, detail, note, measured_on) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (source, term, metric, as_of) DO UPDATE SET value = excluded.value, baseline = excluded.baseline, change_vs_12m = excluded.change_vs_12m, detail = excluded.detail, note = excluded.note, measured_on = coalesce(excluded.measured_on, signals.measured_on)`,
      [s.source, term, s.metric, s.asOf, s.value, s.baseline, s.changeVs12m, s.detail ? JSON.stringify(s.detail) : null, s.note, measuredOn],
    );
  }
}

/** Stored history for a term: average value and row count per (source, metric) over the last 365 days, excluding today. */
export async function signalHistory(term: string, today: string): Promise<Record<string, { avg: number; n: number; first: string }>> {
  const rows = await q(
    `SELECT source, metric, avg(value) AS avg, count(*) AS n, min(as_of) AS first FROM signals
     WHERE term = $1 AND as_of < $2 AND as_of >= ($2::date - 365) AND value IS NOT NULL GROUP BY source, metric`,
    [term, today],
  );
  return Object.fromEntries(rows.map((r) => [`${r.source}:${r.metric}`, { avg: Number(r.avg), n: Number(r.n), first: dstr(r.first)! }]));
}

const toSignal = (r: Row): Signal => ({ source: r.source, metric: r.metric, value: Number(r.value), baseline: num(r.baseline), changeVs12m: num(r.change_vs_12m), asOf: dstr(r.as_of)!, note: r.note ?? "", detail: r.detail ?? undefined });

export async function recentSignals(term: string, days = 30): Promise<Array<Signal & { term: string }>> {
  const rows = await q(`SELECT * FROM signals WHERE term = $1 AND as_of >= current_date - $2::int ORDER BY as_of DESC`, [term, days]);
  return rows.map((r) => ({ term: r.term, ...toSignal(r) }));
}

/** Signals a scan already measured for a term on a given ET date, keyed by source: a second scan that day reuses them instead of calling the source again. */
export async function signalsOn(term: string, date: string): Promise<Map<string, Signal[]>> {
  const rows = await q(`SELECT * FROM signals WHERE term = $1 AND measured_on = $2 ORDER BY source, metric`, [term, date]);
  const m = new Map<string, Signal[]>();
  for (const r of rows) m.set(r.source, [...(m.get(r.source) ?? []), toSignal(r)]);
  return m;
}

// ----------------------------------------------------------- source health

export interface Health { source: string; status: string; detail: string | null; checkedAt: string }

export async function saveHealth(source: string, status: string, detail: string | null): Promise<void> {
  await q(`INSERT INTO source_health (source, status, detail, checked_at) VALUES ($1, $2, $3, now()) ON CONFLICT (source) DO UPDATE SET status = excluded.status, detail = excluded.detail, checked_at = now()`, [source, status, detail]);
}

export async function allHealth(): Promise<Health[]> {
  return (await q(`SELECT * FROM source_health ORDER BY source`)).map((r) => ({ source: r.source, status: r.status, detail: r.detail, checkedAt: iso(r.checked_at)! }));
}

// -------------------------------------------------------------- candidates

export interface Candidate { id: number; versionId: number; createdAt: string; origin: "scout" | "human"; term: string; kindHint: string | null; tickersHint: string[]; observation: string | null; trigger: Signal[] | null; outcome: "card" | "rejected" | "error"; reason: string | null; cardId: number | null; sourceLabel?: string | null; sourceUrl?: string | null }

const toCandidate = (r: Row): Candidate => ({ id: Number(r.id), versionId: Number(r.version_id), createdAt: iso(r.created_at)!, origin: r.origin, term: r.term, kindHint: r.kind_hint, tickersHint: r.tickers_hint ?? [], observation: r.observation, trigger: r.trigger, outcome: r.outcome, reason: r.reason, cardId: num(r.card_id), sourceLabel: r.source_label ?? null, sourceUrl: r.source_url ?? null });

export async function addCandidate(c: Omit<Candidate, "id" | "createdAt">): Promise<Candidate> {
  const rows = await q(
    `INSERT INTO candidates (version_id, origin, term, kind_hint, tickers_hint, observation, trigger, outcome, reason, card_id, source_label, source_url) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
    [c.versionId, c.origin, c.term, c.kindHint, c.tickersHint, c.observation, c.trigger ? JSON.stringify(c.trigger) : null, c.outcome, c.reason, c.cardId, c.sourceLabel ?? null, c.sourceUrl ?? null],
  );
  return toCandidate(rows[0]);
}

export async function candidatesSince(days: number): Promise<Candidate[]> {
  return (await q(`SELECT * FROM candidates WHERE created_at >= now() - ($1::int * interval '1 day') ORDER BY created_at DESC`, [days])).map(toCandidate);
}

/** Terms researched (any outcome) in the last `days` days, for the cooldown. */
export async function recentTerms(days: number): Promise<Set<string>> {
  // Attempts the daily budget turned away do not count: they are queued and researched after the reset.
  const rows = await q(`SELECT DISTINCT lower(term) AS t FROM candidates WHERE created_at >= now() - ($1::int * interval '1 day') AND coalesce(reason, '') !~* 'daily (llm|ai)( spending)? cap reached'`, [days]);
  return new Set(rows.map((r) => r.t));
}

// ------------------------------------------------------------------- cards

export interface StoredCard {
  id: number; versionId: number; createdAt: string; origin: "scout" | "human"; kind: Kind; title: string; card: Card; model: string; modelServed: string | null;
  costUsd: number | null; status: CardStatus; gateNotes: string[]; primaryTicker: string; sector: string; direction: "long" | "short"; timeLimitDays: number; catalystDate: string | null; rankScore: number;
}

/** A thesis the AI began with the prompt's own words ("Long or short? Short X: ..."): shown without them, the stored card is unchanged. */
export const tidyCard = <T>(card: T): T => {
  const t = (card as { thesis?: unknown })?.thesis;
  return typeof t === "string" && /^\s*long or short\?\s*/i.test(t) ? { ...card, thesis: t.replace(/^\s*long or short\?\s*/i, "") } : card;
};

const toCard = (r: Row): StoredCard => ({
  id: Number(r.id), versionId: Number(r.version_id), createdAt: iso(r.created_at)!, origin: r.origin, kind: r.kind, title: r.title, card: tidyCard(r.card), model: r.model, modelServed: r.model_served,
  costUsd: num(r.cost_usd), status: r.status, gateNotes: r.gate_notes ?? [], primaryTicker: r.primary_ticker, sector: r.sector, direction: r.direction, timeLimitDays: Number(r.time_limit_days),
  catalystDate: dstr(r.catalyst_date), rankScore: Number(r.rank_score),
});

const CARD_COLS = `id, version_id, created_at, origin, kind, title, card, model, model_served, cost_usd, status, gate_notes, primary_ticker, sector, direction, time_limit_days, catalyst_date, rank_score`;

export async function insertCard(c: {
  versionId: number; origin: "scout" | "human"; card: Card; model: string; modelServed: string | null; prompt: string; replyText: string; usage: unknown; costUsd: number | null;
  status: CardStatus; gateNotes: string[]; catalystDate: string | null; rankScore: number;
}): Promise<StoredCard> {
  const primary = c.card.tickers[0];
  const rows = await q(
    `INSERT INTO cards (version_id, origin, kind, title, card, model, model_served, prompt, reply_text, usage, cost_usd, status, gate_notes, primary_ticker, sector, direction, time_limit_days, catalyst_date, rank_score)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING ${CARD_COLS}`,
    [c.versionId, c.origin, c.card.kind, c.card.title, JSON.stringify(c.card), c.model, c.modelServed, c.prompt, c.replyText, JSON.stringify(c.usage ?? null), c.costUsd, c.status, c.gateNotes, primary.symbol, primary.sector, c.card.direction, c.card.time_limit_days, c.catalystDate, c.rankScore],
  );
  return toCard(rows[0]);
}

export async function getCard(id: number): Promise<StoredCard | null> {
  const rows = await q(`SELECT ${CARD_COLS} FROM cards WHERE id = $1`, [id]);
  return rows[0] ? toCard(rows[0]) : null;
}

/**
 * Cards already read by this server instance. Cards are never changed (the database forbids it), so a card read once
 * stays right: later loads fetch only the ids, and only the cards not held yet. This keeps the every-minute jobs from
 * reading every card out of the database each time (most of the database's network transfer). Copies are handed out.
 */
const cardMemo = new Map<number, StoredCard>();
async function cardsByIds(ids: number[]): Promise<StoredCard[]> {
  const missing = ids.filter((id) => !cardMemo.has(id));
  if (missing.length) for (const r of await q(`SELECT ${CARD_COLS} FROM cards WHERE id = ANY($1::int[])`, [missing])) { const c = toCard(r); cardMemo.set(c.id, c); }
  return ids.flatMap((id) => { const c = cardMemo.get(id); return c ? [structuredClone(c)] : []; });
}

/** The full cards with these ids, in the order given (the ten on a page, not the whole list). */
export const cardsWithIds = (ids: number[]): Promise<StoredCard[]> => cardsByIds(ids);

/** A card without its text: all a list needs to filter and sort. The full card is read only for the cards shown. */
export type CardLite = Omit<StoredCard, "card"> & { card: Pick<Card, "confidence" | "scores"> };
export async function cardListSince(days: number): Promise<CardLite[]> {
  const cols = CARD_COLS.replace(", card,", `, jsonb_build_object('confidence', card->'confidence', 'scores', card->'scores') AS card,`);
  return (await q(`SELECT ${cols} FROM cards WHERE created_at >= now() - ($1::int * interval '1 day') ORDER BY created_at DESC`, [days])).map((r) => toCard(r) as CardLite);
}

/** The research term each card of the last `days` days came from (newest first), with only the mark playerTerm reads from the observation. */
export async function cardTermsSince(days: number): Promise<Array<{ cardId: number; term: string; observation: string | null }>> {
  return (await q(`SELECT card_id, term, CASE WHEN observation LIKE '%(From Top news;%' THEN '(From Top news;' END AS observation FROM candidates
    WHERE card_id IS NOT NULL AND created_at >= now() - ($1::int * interval '1 day') ORDER BY created_at DESC`, [days])).map((r) => ({ cardId: Number(r.card_id), term: String(r.term), observation: (r.observation as string) ?? null }));
}

/** Each card's stocks, light (no card text): what the News feed needs to tag a headline with the scout's card on it. */
export interface CardTickers { id: number; direction: "long" | "short"; primaryTicker: string; gateNotes: string[]; tickers: string[] }
export async function cardTickersSince(days: number): Promise<CardTickers[]> {
  return (await q(`SELECT id, direction, primary_ticker, gate_notes, ARRAY(SELECT jsonb_array_elements(card->'tickers')->>'symbol') AS tickers FROM cards WHERE created_at >= now() - ($1::int * interval '1 day') ORDER BY created_at DESC`, [days]))
    .map((r) => ({ id: Number(r.id), direction: r.direction as "long" | "short", primaryTicker: String(r.primary_ticker ?? ""), gateNotes: (r.gate_notes as string[]) ?? [], tickers: (r.tickers as string[]) ?? [] }));
}

/**
 * The Ideas page's "Thesis words" filter: ids of the last `days` days' cards whose title or thesis has any of the
 * comma-separated words or phrases, as whole words, any case ("CEO" finds "CEO" and "ceo's", not "Ceos" inside a word).
 */
export async function cardIdsWithWords(days: number, words: string): Promise<Set<number>> {
  // Each part escaped, spaces as any spacing, and a word edge only where the part starts or ends with a letter or digit.
  const parts = words.split(",").map((w) => w.trim()).filter(Boolean).map((w) => (/^\w/.test(w) ? "\\m" : "") + w.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&").replace(/\s+/g, "\\s+") + (/\w$/.test(w) ? "\\M" : ""));
  if (!parts.length) return new Set();
  const rows = await q(`SELECT id FROM cards WHERE created_at >= now() - ($1::int * interval '1 day') AND (title || ' ' || coalesce(card->>'thesis', '')) ~* $2`, [days, parts.join("|")]);
  return new Set(rows.map((r) => Number(r.id)));
}

/**
 * Dated catalysts on open paper tracks from `today` through the next `days` days, read straight from the columns
 * (no full cards): what Home's "Coming up" list shows. The same cards as calendar.ts upcomingCatalysts over cardsSince(120).
 */
export async function upcomingOnOpenTracks(today: string, days = 21): Promise<Array<{ date: string; cardId: number; ticker: string; direction: "long" | "short"; what: string; title: string }>> {
  return (await q(
    `SELECT c.id, c.catalyst_date, c.primary_ticker, c.direction, c.card->'catalyst'->>'what' AS what, c.title FROM cards c
     WHERE c.created_at >= now() - interval '120 days' AND c.catalyst_date BETWEEN $1::date AND $1::date + $2::int
       AND EXISTS (SELECT 1 FROM tracks t WHERE t.card_id = c.id AND t.exit_date IS NULL)
     ORDER BY c.catalyst_date, c.primary_ticker`, [today, days]))
    .map((r) => ({ date: dstr(r.catalyst_date)!, cardId: Number(r.id), ticker: String(r.primary_ticker ?? ""), direction: r.direction as "long" | "short", what: String(r.what ?? ""), title: String(r.title ?? "") }));
}

/** The research tries of the last `days` days without their text (no observation, no signals): what a list needs to say "the scout read this". */
export type CandidateBrief = Pick<Candidate, "createdAt" | "tickersHint" | "outcome" | "reason" | "cardId" | "term">;
export async function candidateBriefsSince(days: number): Promise<CandidateBrief[]> {
  return (await q(`SELECT created_at, tickers_hint, outcome, reason, card_id, term FROM candidates WHERE created_at >= now() - ($1::int * interval '1 day') ORDER BY created_at DESC`, [days]))
    .map((r) => ({ createdAt: iso(r.created_at)!, tickersHint: (r.tickers_hint as string[]) ?? [], outcome: r.outcome as Candidate["outcome"], reason: (r.reason as string) ?? null, cardId: r.card_id === null || r.card_id === undefined ? null : Number(r.card_id), term: String(r.term) }));
}

export async function cardsSince(days: number): Promise<StoredCard[]> {
  return cardsByIds((await q(`SELECT id FROM cards WHERE created_at >= now() - ($1::int * interval '1 day') ORDER BY created_at DESC`, [days])).map((r) => Number(r.id)));
}

/** The research term and observation a card came from (where the idea started). */
export async function cardSource(cardId: number): Promise<{ term: string; observation: string | null; sourceLabel: string | null; sourceUrl: string | null } | null> {
  const r = (await q(`SELECT term, observation, source_label, source_url FROM candidates WHERE card_id = $1 ORDER BY id LIMIT 1`, [cardId]))[0];
  return r ? { term: String(r.term), observation: (r.observation as string) ?? null, sourceLabel: (r.source_label as string) ?? null, sourceUrl: (r.source_url as string) ?? null } : null;
}

/** Where an imported idea came from, kept once per card (see card_sources). */
export type SourceKind = "inbox" | "upload" | "pasted" | "note" | "site" | "stream" | "scout";
export interface CardFile { cardId: number; kind: SourceKind; filePath: string | null; fileSha: string | null; repo: string | null; label: string | null; ideaTerm: string | null; matched: "at creation" | "from the import log" | "from the card's own record"; createdAt: string;
  /** The original item behind the idea (outlet, author, link, publish time), when the route gave it. */
  origin?: import("./importer").OriginSource | null }

const toCardFile = (r: Row): CardFile => ({ cardId: Number(r.card_id), kind: r.kind as CardFile["kind"], filePath: (r.file_path as string) ?? null, fileSha: (r.file_sha as string) ?? null, repo: (r.repo as string) ?? null, label: (r.label as string) ?? null, ideaTerm: (r.idea_term as string) ?? null, matched: r.matched as CardFile["matched"], createdAt: iso(r.created_at)!,
  origin: r.origin_outlet || r.origin_author || r.origin_url || r.origin_published ? { outlet: (r.origin_outlet as string) ?? null, author: (r.origin_author as string) ?? null, url: (r.origin_url as string) ?? null, publishedAt: (r.origin_published as string) ?? null } : null });

export interface InboxTopCard { id: number; createdAt: string; day: string; status: string; direction: "long" | "short"; ticker: string; title: string; rankScore: number; filePath: string | null }

/** The highest-ranked cards from inbox files on the latest New York day that has any (looked for over two weeks). */
export async function topInboxCards(n: number): Promise<InboxTopCard[]> {
  const rows = await q(`WITH x AS (SELECT c.id, c.created_at, (c.created_at AT TIME ZONE 'America/New_York')::date AS d, c.status, c.direction, c.primary_ticker, c.title, c.rank_score, s.file_path
      FROM cards c JOIN card_sources s ON s.card_id = c.id WHERE s.kind = 'inbox' AND c.created_at > now() - interval '14 days')
    SELECT * FROM x WHERE d = (SELECT max(d) FROM x) ORDER BY rank_score DESC, id DESC LIMIT $1`, [n]);
  return rows.map((r) => ({ id: Number(r.id), createdAt: iso(r.created_at)!, day: dstr(r.d)!, status: String(r.status), direction: r.direction as "long" | "short", ticker: String(r.primary_ticker ?? ""), title: String(r.title), rankScore: Number(r.rank_score), filePath: (r.file_path as string) ?? null }));
}

export type Whose = "own" | "passed_on";

/** Whose idea a note was (the latest answer stands). A label for the source table: no prompt reads it. */
export async function setNoteTag(cardId: number, whose: Whose): Promise<void> {
  await q(`INSERT INTO note_tags (card_id, whose) VALUES ($1, $2) ON CONFLICT (card_id) DO UPDATE SET whose = EXCLUDED.whose, at = now()`, [cardId, whose]);
}

export async function noteTags(): Promise<Map<number, Whose>> {
  return new Map((await q(`SELECT card_id, whose FROM note_tags`)).map((r) => [Number(r.card_id), r.whose as Whose]));
}

/** Written once: a later call for the same card changes nothing. */
export async function addCardFile(f: Omit<CardFile, "createdAt">): Promise<void> {
  const o = f.origin ?? null;
  await q(`INSERT INTO card_sources (card_id, kind, file_path, file_sha, repo, label, idea_term, matched, origin_outlet, origin_author, origin_url, origin_published) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (card_id) DO NOTHING`,
    [f.cardId, f.kind, f.filePath, f.fileSha, f.repo, f.label, f.ideaTerm, f.matched, o?.outlet?.slice(0, 120) ?? null, o?.author?.slice(0, 120) ?? null, o?.url?.slice(0, 400) ?? null, o?.publishedAt?.slice(0, 40) ?? null]);
}

export async function cardFile(cardId: number): Promise<CardFile | null> {
  const r = (await q(`SELECT * FROM card_sources WHERE card_id = $1`, [cardId]))[0];
  return r ? toCardFile(r) : null;
}

export async function allCardFiles(): Promise<CardFile[]> {
  return (await q(`SELECT * FROM card_sources ORDER BY card_id`)).map(toCardFile);
}

/** Every inbox file read, with its sha (for linking older cards to the file they came from). */
export async function inboxAll(): Promise<Array<{ path: string; sha: string; readAt: string; result: Record<string, unknown> | null }>> {
  return (await q(`SELECT path, sha, read_at, result FROM inbox_files ORDER BY read_at`)).map((r) => ({ path: r.path, sha: r.sha, readAt: iso(r.read_at)!, result: r.result ?? null }));
}

/** Each card with the candidate it was made from (the research term, observation and sending page), for its source. */
export async function cardOrigins(): Promise<Array<{ cardId: number; origin: "scout" | "human"; createdAt: string; term: string | null; observation: string | null; sourceLabel: string | null }>> {
  const rows = await q(`SELECT c.id, c.origin, c.created_at, k.term, k.observation, k.source_label FROM cards c LEFT JOIN LATERAL (SELECT term, observation, source_label FROM candidates WHERE card_id = c.id ORDER BY id LIMIT 1) k ON true ORDER BY c.id`);
  return rows.map((r) => ({ cardId: Number(r.id), origin: r.origin as "scout" | "human", createdAt: iso(r.created_at)!, term: (r.term as string) ?? null, observation: (r.observation as string) ?? null, sourceLabel: (r.source_label as string) ?? null }));
}

/** Cards made from a research term (any case), with when their candidate was logged: queued ideas finish later. */
export async function cardsByTerms(terms: string[]): Promise<Array<{ term: string; cardId: number; createdAt: string }>> {
  if (!terms.length) return [];
  return (await q(`SELECT lower(term) AS term, card_id, created_at FROM candidates WHERE card_id IS NOT NULL AND lower(term) = ANY($1::text[]) ORDER BY id`, [terms.map((t) => t.toLowerCase())])).map((r) => ({ term: String(r.term), cardId: Number(r.card_id), createdAt: iso(r.created_at)! }));
}

export async function addInboxIdeas(rows: import("./inbox-ideas").IdeaRow[]): Promise<number> {
  let n = 0;
  for (const r of rows) {
    const out = await q(
      `INSERT INTO inbox_ideas (recorded, file_path, file_sha, repo, file_kind, file_name, file_ext, file_bytes, bot, bot_declared, generated_at, read_at, via, doc_kind, idea_no, merged_into, import_term, term, kind, tickers, direction, catalyst_date, horizon_days, company, confirmed, invalidation, observation, sources, source_url, author, author_key, source_type, source_types, source_domains, published_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35) ON CONFLICT DO NOTHING RETURNING id`,
      [r.recorded, r.filePath, r.fileSha, r.repo, r.fileKind, r.fileName, r.fileExt, r.fileBytes, r.bot, r.botDeclared, r.generatedAt, r.readAt, r.via, r.docKind, r.ideaNo, r.mergedInto, r.importTerm, r.term, r.kind, r.tickers, r.direction, r.catalystDate, r.horizonDays, r.company, r.confirmed, r.invalidation, r.observation, r.sources, r.sourceUrl, r.author, r.authorKey, r.sourceType, r.sourceTypes, r.sourceDomains, r.publishedAt],
    );
    n += out.length;
  }
  return n;
}

export async function addInboxOutcomes(path: string, sha: string | null, results: Array<{ term: string; outcome: string; cardId?: number; reason?: string }>): Promise<void> {
  for (const r of results) await q(`INSERT INTO inbox_idea_outcomes (file_path, file_sha, term, outcome, card_id, reason) VALUES ($1, $2, $3, $4, $5, $6)`, [path, sha, r.term.slice(0, 200), r.outcome.slice(0, 80), r.cardId ?? null, r.reason?.slice(0, 500) ?? null]);
}

/** File versions that already have their ideas stored. */
export async function inboxIdeaFiles(): Promise<Set<string>> {
  return new Set((await q(`SELECT DISTINCT file_path, coalesce(file_sha, '') AS sha FROM inbox_ideas`)).map((r) => `${r.file_path}@${r.sha}`));
}

/** File versions with stored outcomes. */
export async function inboxOutcomeFiles(): Promise<Set<string>> {
  return new Set((await q(`SELECT DISTINCT file_path, coalesce(file_sha, '') AS sha FROM inbox_idea_outcomes`)).map((r) => `${r.file_path}@${r.sha}`));
}

/** Inbox ideas read in the last `days` days (and at least half an hour ago) that have no card and no recorded outcome: never researched. */
export async function inboxIdeasNeverResearched(days = 2): Promise<Row[]> {
  return q(`SELECT file_path, file_sha, repo, idea_no, term, kind, tickers, direction, catalyst_date, horizon_days, company, confirmed, invalidation, observation, sources, source_url, author, source_type, published_at
    FROM inbox_idea_results WHERE file_kind = 'inbox' AND read_at > now() - make_interval(days => $1) AND read_at < now() - interval '30 minutes' AND card_id IS NULL AND (last_outcome IS NULL OR (last_outcome = 'error' AND last_reason LIKE 'not started before the call''s time limit%'))
    ORDER BY read_at, file_path, idea_no`, [days]);
}

/** Every inbox idea with its card, track and last outcome (the inbox_idea_results view). */
export async function inboxIdeaResults(): Promise<Row[]> {
  return q(`SELECT * FROM inbox_idea_results ORDER BY read_at DESC, file_path, idea_no`);
}

/** Inbox files with their kept text (for rebuilding older files' ideas). */
export async function inboxFilesWithText(): Promise<Array<{ path: string; sha: string; readAt: string; text: string | null; result: Record<string, unknown> | null }>> {
  return (await q(`SELECT path, sha, read_at, text, result FROM inbox_files ORDER BY read_at`)).map((r) => ({ path: r.path, sha: r.sha, readAt: iso(r.read_at)!, text: r.text ?? null, result: r.result ?? null }));
}

/** The first candidate logged under each term (any case): its observation, tickers and kind, for rebuilding ideas from the log. */
export async function firstCandidates(terms: string[]): Promise<Map<string, { observation: string | null; tickers: string[]; kind: string | null; createdAt: string }>> {
  if (!terms.length) return new Map();
  const rows = await q(`SELECT DISTINCT ON (lower(term)) lower(term) AS t, observation, tickers_hint, kind_hint, created_at FROM candidates WHERE lower(term) = ANY($1::text[]) ORDER BY lower(term), id`, [terms.map((t) => t.toLowerCase())]);
  return new Map(rows.map((r) => [String(r.t), { observation: (r.observation as string) ?? null, tickers: (r.tickers_hint as string[]) ?? [], kind: (r.kind_hint as string) ?? null, createdAt: iso(r.created_at)! }]));
}

export interface CallEntry { cardId: number; symbol: string; direction: "long" | "short"; entryDate: string; entryPrice: number; basis: string; recordedAt: string }
export interface CallExcursion { cardId: number; updatedAt: string; x: import("./excursion").Excursion | null; note: string | null }

/** Every card, light: for recording entries and excursions. */
export async function callCards(): Promise<Array<{ id: number; createdAt: string; status: string; primaryTicker: string | null; direction: "long" | "short" }>> {
  return (await q(`SELECT id, created_at, status, primary_ticker, direction FROM cards ORDER BY id`)).map((r) => ({ id: Number(r.id), createdAt: iso(r.created_at)!, status: String(r.status), primaryTicker: (r.primary_ticker as string) || null, direction: r.direction as "long" | "short" }));
}

const toCallEntry = (r: Row): CallEntry => ({ cardId: Number(r.card_id), symbol: String(r.symbol), direction: r.direction as "long" | "short", entryDate: dstr(r.entry_date)!, entryPrice: Number(r.entry_price), basis: String(r.basis), recordedAt: iso(r.recorded_at)! });

export async function callEntries(): Promise<CallEntry[]> {
  return (await q(`SELECT * FROM call_entries`)).map(toCallEntry);
}

export async function addCallEntry(e: CallEntry): Promise<void> {
  await q(`INSERT INTO call_entries (card_id, symbol, direction, entry_date, entry_price, basis) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (card_id) DO NOTHING`, [e.cardId, e.symbol, e.direction, e.entryDate, e.entryPrice, e.basis]);
}

const toExcursion = (r: Row): CallExcursion => ({
  cardId: Number(r.card_id), updatedAt: iso(r.updated_at)!, note: (r.note as string) ?? null,
  x: r.through_date ? { throughDate: dstr(r.through_date)!, lastClose: Number(r.last_close), heldPct: Number(r.held_pct), maxGainPct: Number(r.max_gain_pct), maxGainDate: dstr(r.max_gain_date)!, maxGainPrice: Number(r.max_gain_price), maxLossPct: Number(r.max_loss_pct), maxLossDate: dstr(r.max_loss_date)!, maxLossPrice: Number(r.max_loss_price), daysToGain: Number(r.days_to_gain), daysToLoss: Number(r.days_to_loss),
    recoveredDate: dstr(r.recovered_date), daysUnderwater: r.days_underwater === null || r.days_underwater === undefined ? undefined : Number(r.days_underwater),
    ret10: num(r.ret_10d), ret30: num(r.ret_30d), ret60: num(r.ret_60d), ret90: num(r.ret_90d),
    sidePct: r.side_pct === null || r.side_pct === undefined ? undefined : Number(r.side_pct), sideDate: dstr(r.side_date), sideFill: num(r.side_fill), sideGap: r.side_gap === true } : null,
});

export async function upsertExcursion(r: { cardId: number; x: import("./excursion").Excursion | null; note: string | null }): Promise<void> {
  const x = r.x;
  await q(
    `INSERT INTO call_excursions (card_id, updated_at, through_date, last_close, held_pct, max_gain_pct, max_gain_date, max_gain_price, days_to_gain, max_loss_pct, max_loss_date, max_loss_price, days_to_loss, note, recovered_date, days_underwater, ret_10d, ret_30d, ret_60d, ret_90d, side_pct, side_date, side_fill, side_gap)
     VALUES ($1, now(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
     ON CONFLICT (card_id) DO UPDATE SET updated_at = now(), through_date = $2, last_close = $3, held_pct = $4, max_gain_pct = $5, max_gain_date = $6, max_gain_price = $7, days_to_gain = $8, max_loss_pct = $9, max_loss_date = $10, max_loss_price = $11, days_to_loss = $12, note = $13,
       recovered_date = $14, days_underwater = $15, ret_10d = $16, ret_30d = $17, ret_60d = $18, ret_90d = $19, side_pct = $20, side_date = $21, side_fill = $22, side_gap = $23`,
    [r.cardId, x?.throughDate ?? null, x?.lastClose ?? null, x?.heldPct ?? null, x?.maxGainPct ?? null, x?.maxGainDate ?? null, x?.maxGainPrice ?? null, x?.daysToGain ?? null, x?.maxLossPct ?? null, x?.maxLossDate ?? null, x?.maxLossPrice ?? null, x?.daysToLoss ?? null, r.note,
      x?.recoveredDate ?? null, x?.daysUnderwater ?? null, x?.ret10 ?? null, x?.ret30 ?? null, x?.ret60 ?? null, x?.ret90 ?? null, x?.sidePct ?? null, x?.sideDate ?? null, x?.sideFill ?? null, x?.sideGap ?? null],
  );
}

export async function callExcursions(): Promise<Map<number, CallExcursion>> {
  return new Map((await q(`SELECT * FROM call_excursions`)).map((r) => [Number(r.card_id), toExcursion(r)]));
}

export async function callOf(cardId: number): Promise<{ entry: CallEntry | null; excursion: CallExcursion | null }> {
  const [e, x] = await Promise.all([q(`SELECT * FROM call_entries WHERE card_id = $1`, [cardId]), q(`SELECT * FROM call_excursions WHERE card_id = $1`, [cardId])]);
  return { entry: e[0] ? toCallEntry(e[0]) : null, excursion: x[0] ? toExcursion(x[0]) : null };
}

/** The latest stored bar date of each symbol. */
export async function lastBarDates(symbols: string[]): Promise<Map<string, string>> {
  if (!symbols.length) return new Map();
  return new Map((await q(`SELECT symbol, max(date) AS d FROM daily_bars WHERE symbol = ANY($1) GROUP BY symbol`, [symbols])).map((r) => [String(r.symbol), dstr(r.d)!]));
}

/** Cards by source (kind, and the desk or bot), all time and in the last `days` days, with how many were promoted. */
export async function cardSourceCounts(days = 30): Promise<Array<{ kind: string; label: string; all: number; recent: number; promoted: number }>> {
  const rows = await q(`SELECT s.kind, CASE WHEN s.kind IN ('scout', 'stream') THEN regexp_replace(coalesce(s.label, s.kind), '\\s\\(.*\\)$', '') WHEN s.kind = 'inbox' THEN 'inbox' ELSE s.kind END AS label,
    count(*) AS n, count(*) FILTER (WHERE c.created_at >= now() - ($1::int * interval '1 day')) AS recent, count(*) FILTER (WHERE c.status = 'promoted') AS promoted
    FROM card_sources s JOIN cards c ON c.id = s.card_id GROUP BY 1, 2 ORDER BY n DESC`, [days]);
  return rows.map((r) => ({ kind: String(r.kind), label: String(r.label), all: Number(r.n), recent: Number(r.recent), promoted: Number(r.promoted) }));
}

/** One login's starred cards (owner 1 is the dashboard login, 2 the second login), most recently starred first. */
export async function favorites(owner: 1 | 2 = 1): Promise<Array<{ cardId: number; addedAt: string }>> {
  return (await q(`SELECT card_id, added_at FROM favorites WHERE owner = $1 ORDER BY added_at DESC`, [owner])).map((r) => ({ cardId: Number(r.card_id), addedAt: iso(r.added_at)! }));
}

export async function setFavorite(cardId: number, on: boolean, owner: 1 | 2 = 1): Promise<void> {
  if (on) await q(`INSERT INTO favorites (owner, card_id) VALUES ($1, $2) ON CONFLICT (owner, card_id) DO NOTHING`, [owner, cardId]);
  else await q(`DELETE FROM favorites WHERE owner = $1 AND card_id = $2`, [owner, cardId]);
}

export interface CardBrief { id: number; createdAt: string; status: string; direction: "long" | "short"; primaryTicker: string; tickers: string[] }

/** Every card from the last `days` days, light (no full card), for "other cards on this ticker" links. */
export async function cardBriefsSince(days: number): Promise<CardBrief[]> {
  return (await q(`SELECT id, created_at, status, direction, primary_ticker, ARRAY(SELECT jsonb_array_elements(card->'tickers')->>'symbol') AS tickers FROM cards WHERE created_at >= now() - ($1::int * interval '1 day') ORDER BY created_at DESC`, [days]))
    .map((r) => ({ id: Number(r.id), createdAt: iso(r.created_at)!, status: String(r.status), direction: r.direction as "long" | "short", primaryTicker: String(r.primary_ticker ?? ""), tickers: ((r.tickers as string[]) ?? []).map((s) => s.toUpperCase()) }));
}

/** Cards on any of these stocks (as the card's own stock or one of its other tickers), newest first, with their titles. */
export async function cardsOnSymbols(symbols: string[], days = 730): Promise<import("./cards-on-file").CardOnFile[]> {
  if (!symbols.length) return [];
  return (await q(`SELECT id, created_at, status, direction, primary_ticker, card->>'title' AS title, ARRAY(SELECT jsonb_array_elements(card->'tickers')->>'symbol') AS tickers FROM cards
    WHERE created_at >= now() - ($2::int * interval '1 day') AND (upper(primary_ticker) = ANY($1) OR EXISTS (SELECT 1 FROM jsonb_array_elements(card->'tickers') t WHERE upper(t->>'symbol') = ANY($1)))
    ORDER BY created_at DESC LIMIT 400`, [symbols, days]))
    .map((r) => ({ id: Number(r.id), createdAt: iso(r.created_at)!, status: String(r.status), direction: r.direction as "long" | "short", primaryTicker: String(r.primary_ticker ?? "").toUpperCase(), tickers: ((r.tickers as string[]) ?? []).map((x) => x.toUpperCase()), title: String(r.title ?? "") }));
}

export async function allCards(): Promise<StoredCard[]> {
  return cardsByIds((await q(`SELECT id FROM cards ORDER BY created_at`)).map((r) => Number(r.id)));
}

export async function cardPrompt(id: number): Promise<{ prompt: string; replyText: string } | null> {
  const r = (await q(`SELECT prompt, reply_text FROM cards WHERE id = $1`, [id]))[0];
  return r ? { prompt: r.prompt, replyText: r.reply_text } : null;
}

// ------------------------------------------------------------------ tracks

export interface Track {
  cardId: number; symbol: string; sectorEtf: string; direction: "long" | "short"; cardDate: string; entryDate: string | null; entryPrice: number | null; spyEntry: number | null; sectorEntry: number | null;
  deadlineDate: string; exitDate: string | null; exitPrice: number | null; spyExit: number | null; sectorExit: number | null; exitReason: string | null; maxDrawdownPct: number | null; tappedAt: string | null; swingResponse: unknown;
  /** Set when the track was excluded from scoring (it followed the wrong security): the reason. */
  excluded?: string | null;
  /** Set when the invalidation was marked met (by Vadim or the automatic watch): when, and the note. */
  invalidatedAt?: string | null;
  invalidatedNote?: string | null;
  /** When the card was written (decides whether it enters the same day's open or the next one). */
  cardAt?: string | null;
  /** The entry as recorded (entryPrice is this times splitFactor: on today's split-adjusted prices). */
  entryPriceRaw?: number | null;
  /** Splits since the entry (2-for-1 = 0.5); 1 when none. */
  splitFactor?: number;
  /** For a short: whether the shares could be borrowed when it was entered (the broker's reading that day; null when not recorded). */
  borrow?: "easy" | "hard" | "not shortable" | null;
  /** Corrections added after the card was written (a wrong link taken off); the card's own text is never edited. */
  corrections?: string | null;
  /** Set when the prices disagree for a reason that is not a split: left out of the points until checked. */
  priceCheck?: string | null;
  /** When the entry was taken (live: that minute; next open: the session's open), and how: "live: last trade",
   *  "live: last 1-minute bar" or "open". Null on entries from before these were recorded (see entryTimeOf). */
  entryAt?: string | null; entryBasis?: string | null;
  /** A live entry's bid and ask at that minute, and the age of the last trade used, in seconds. */
  entryBid?: number | null; entryAsk?: number | null; entryTradeAgeS?: number | null;
  /** Whose quote entryBid/entryAsk are ("IEX": one exchange's own book), and the whole market's quote at that minute (filled in later). */
  entryQuoteSource?: string | null; entryBrokerLast?: number | null; entryNbboBid?: number | null; entryNbboAsk?: number | null; entryNbboNote?: string | null;
  /** The broker's fields behind the borrow reading, and when it was read. */
  borrowDetail?: string | null; borrowAt?: string | null;
}

const toTrack = (r: Row): Track => ({
  cardId: Number(r.card_id), symbol: r.symbol, sectorEtf: r.sector_etf, direction: r.direction, cardDate: dstr(r.card_date)!, entryDate: dstr(r.entry_date),
  // On today's split-adjusted prices, so returns, drawdowns and live marks compare like with like after a split.
  entryPrice: num(r.entry_price) === null ? null : Math.round(num(r.entry_price)! * Number(r.split_factor ?? 1) * 1e6) / 1e6, entryPriceRaw: num(r.entry_price), splitFactor: Number(r.split_factor ?? 1), priceCheck: r.price_check ?? null,
  // The sector entry too: a split in the sector fund since the entry sits beside the recorded number.
  spyEntry: num(r.spy_entry), sectorEntry: num(r.sector_entry) === null ? null : Math.round(num(r.sector_entry)! * Number(r.sector_split_factor ?? 1) * 1e6) / 1e6,
  deadlineDate: dstr(r.deadline_date)!, exitDate: dstr(r.exit_date), exitPrice: num(r.exit_price), spyExit: num(r.spy_exit), sectorExit: num(r.sector_exit), exitReason: r.exit_reason, maxDrawdownPct: num(r.max_drawdown_pct), tappedAt: iso(r.tapped_at), swingResponse: r.swing_response,
  excluded: r.excluded ?? null,
  invalidatedAt: iso(r.invalidated_at) ?? null, invalidatedNote: r.invalidated_detail ?? null,
  cardAt: iso(r.card_at) ?? null,
  corrections: r.corrections ?? null, borrow: r.borrow ?? null,
  entryAt: iso(r.entry_at) ?? null, entryBasis: r.entry_basis ?? null, entryBid: num(r.entry_bid), entryAsk: num(r.entry_ask), entryTradeAgeS: num(r.entry_trade_age_s),
  entryQuoteSource: r.entry_quote_source ?? null, entryBrokerLast: num(r.entry_broker_last), entryNbboBid: num(r.entry_nbbo_bid), entryNbboAsk: num(r.entry_nbbo_ask), entryNbboNote: r.entry_nbbo_note ?? null, borrowDetail: r.borrow_detail ?? null, borrowAt: iso(r.borrow_at) ?? null,
});

const TRACK_SELECT = `SELECT t.*, (SELECT e.detail FROM track_events e WHERE e.card_id = t.card_id AND e.kind = 'excluded' ORDER BY e.id LIMIT 1) AS excluded,
  (SELECT e.at FROM track_events e WHERE e.card_id = t.card_id AND e.kind = 'invalidated' ORDER BY e.id LIMIT 1) AS invalidated_at,
  (SELECT e.detail FROM track_events e WHERE e.card_id = t.card_id AND e.kind = 'invalidated' ORDER BY e.id LIMIT 1) AS invalidated_detail,
  (SELECT string_agg(e.detail, ' ' ORDER BY e.id) FROM track_events e WHERE e.card_id = t.card_id AND e.kind = 'correction') AS corrections,
  (SELECT c.created_at FROM cards c WHERE c.id = t.card_id) AS card_at FROM tracks t`;

export async function insertTrack(t: { cardId: number; symbol: string; sectorEtf: string; direction: "long" | "short"; cardDate: string; deadlineDate: string }): Promise<void> {
  await q(`INSERT INTO tracks (card_id, symbol, sector_etf, direction, card_date, deadline_date) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (card_id) DO NOTHING`, [t.cardId, t.symbol, t.sectorEtf, t.direction, t.cardDate, t.deadlineDate]);
}

export async function allTracks(): Promise<Track[]> {
  return (await q(`${TRACK_SELECT} ORDER BY t.card_id`)).map(toTrack);
}

export async function getTrack(cardId: number): Promise<Track | null> {
  const rows = await q(`${TRACK_SELECT} WHERE t.card_id = $1`, [cardId]);
  return rows[0] ? toTrack(rows[0]) : null;
}

export async function setEntry(cardId: number, e: { entryDate: string; entryPrice: number; spyEntry: number | null; sectorEntry: number | null; deadlineDate?: string; entryAt?: string | null; entryBasis?: string | null; entryBid?: number | null; entryAsk?: number | null; entryTradeAgeS?: number | null; entryQuoteSource?: string | null; entryBrokerLast?: number | null }): Promise<void> {
  await q(`UPDATE tracks SET entry_date = $2, entry_price = $3, spy_entry = $4, sector_entry = $5, deadline_date = coalesce($6::date, deadline_date), entry_at = $7, entry_basis = $8, entry_bid = $9, entry_ask = $10, entry_trade_age_s = $11, entry_quote_source = $12, entry_broker_last = $13 WHERE card_id = $1 AND entry_date IS NULL`,
    [cardId, e.entryDate, e.entryPrice, e.spyEntry, e.sectorEntry, e.deadlineDate ?? null, e.entryAt ?? null, e.entryBasis ?? null, e.entryBid ?? null, e.entryAsk ?? null, e.entryTradeAgeS ?? null, e.entryQuoteSource ?? null, e.entryBrokerLast ?? null]);
}

/**
 * One-off (tracking.ts LATE_OPEN, Vadim's instruction): live entries taken by cards written in a late-open window,
 * before the code that skips them was deployed, are cleared so the evening tracker enters them at that day's open.
 * Each is noted as a "correction" event with the live price it replaces. Returns the card ids.
 */
export async function clearLateOpenLiveEntries(fromIso: string, toIso: string): Promise<number[]> {
  const rows = await q(
    `WITH old AS (SELECT t.card_id, t.entry_price FROM tracks t JOIN cards c ON c.id = t.card_id WHERE t.entry_basis LIKE 'live%' AND t.exit_date IS NULL AND c.created_at >= $1 AND c.created_at < $2),
     upd AS (UPDATE tracks t SET entry_date = NULL, entry_price = NULL, spy_entry = NULL, sector_entry = NULL, entry_at = NULL, entry_basis = NULL, entry_bid = NULL, entry_ask = NULL, entry_trade_age_s = NULL,
       entry_quote_source = NULL, entry_nbbo_bid = NULL, entry_nbbo_ask = NULL, entry_nbbo_at = NULL, entry_nbbo_note = NULL, entry_broker_last = NULL FROM old WHERE t.card_id = old.card_id RETURNING t.card_id)
     INSERT INTO track_events (card_id, kind, detail) SELECT old.card_id, 'correction', 'entry moved to the day''s open on Vadim''s instruction (the AI credit was out before the open); the live entry it replaces was $' || old.entry_price FROM old JOIN upd USING (card_id) RETURNING card_id`,
    [fromIso, toIso]);
  return rows.map((r) => Number(r.card_id));
}

export async function setExit(cardId: number, x: { exitDate: string; exitPrice: number; spyExit: number | null; sectorExit: number | null; reason: string; maxDrawdownPct: number | null }): Promise<void> {
  await q(`UPDATE tracks SET exit_date = $2, exit_price = $3, spy_exit = $4, sector_exit = $5, exit_reason = $6, max_drawdown_pct = $7 WHERE card_id = $1 AND exit_date IS NULL`, [cardId, x.exitDate, x.exitPrice, x.spyExit, x.sectorExit, x.reason, x.maxDrawdownPct]);
}

/** A split since the entry: multiply the track's factor (the raw entry is kept) and clear any price check. */
export async function applySplit(cardId: number, ratio: number): Promise<void> {
  await q(`UPDATE tracks SET split_factor = split_factor * $2, price_check = NULL WHERE card_id = $1`, [cardId, ratio]);
}

/** A split in a stored symbol: its stored days before `before` go on today's prices (price times the ratio, volume divided by it). */
export async function rescaleBars(symbol: string, ratio: number, before: string): Promise<number> {
  return (await q(`UPDATE daily_bars SET o = o * $2, h = h * $2, l = l * $2, c = c * $2, v = round(v / $2)::bigint WHERE symbol = $1 AND date < $3 RETURNING 1`, [symbol, ratio, before])).length;
}

/** A split in a sector fund: the open calls measured against it carry the factor beside their recorded sector entry. Returns their cards. */
export async function scaleSectorEntry(sectorEtf: string, ratio: number): Promise<number[]> {
  return (await q(`UPDATE tracks SET sector_split_factor = sector_split_factor * $2 WHERE sector_etf = $1 AND entry_date IS NOT NULL AND exit_date IS NULL AND sector_entry IS NOT NULL RETURNING card_id`, [sectorEtf, ratio])).map((r) => Number(r.card_id));
}

/** The splits since the entry, as measured from the bars (the raw entry is kept). */
export async function setSplitFactor(cardId: number, factor: number): Promise<void> {
  await q(`UPDATE tracks SET split_factor = $2 WHERE card_id = $1`, [cardId, factor]);
}

export async function setPriceCheck(cardId: number, note: string | null): Promise<void> {
  await q(`UPDATE tracks SET price_check = $2 WHERE card_id = $1`, [cardId, note]);
}

export async function setDrawdown(cardId: number, dd: number): Promise<void> {
  await q(`UPDATE tracks SET max_drawdown_pct = $2 WHERE card_id = $1`, [cardId, dd]);
}

export async function setTapped(cardId: number, response: unknown): Promise<void> {
  await q(`UPDATE tracks SET tapped_at = coalesce(tapped_at, now()), swing_response = $2 WHERE card_id = $1`, [cardId, JSON.stringify(response)]);
}

export async function addTrackEvent(cardId: number, kind: "invalidated" | "sent_to_swing" | "send_failed" | "excluded" | "tracked_from_listing" | "listing_not_followed" | "split" | "correction", detail: string | null): Promise<void> {
  await q(`INSERT INTO track_events (card_id, kind, detail) VALUES ($1, $2, $3)`, [cardId, kind, detail]);
}

export async function trackEvents(): Promise<Array<{ cardId: number; kind: string; at: string; detail: string | null }>> {
  return (await q(`SELECT card_id, kind, at, detail FROM track_events ORDER BY id`)).map((r) => ({ cardId: Number(r.card_id), kind: r.kind, at: iso(r.at)!, detail: r.detail }));
}

// -------------------------------------------------------------- daily bars

export interface DailyBarRow { symbol: string; date: string; o: number; h: number; l: number; c: number; v: number }

export async function upsertBars(bars: DailyBarRow[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < bars.length; i += 2000) {
    const c = bars.slice(i, i + 2000);
    const rows = await q(
      `INSERT INTO daily_bars (symbol, date, o, h, l, c, v) SELECT * FROM unnest($1::text[], $2::date[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::bigint[])
       ON CONFLICT (symbol, date) DO UPDATE SET o = excluded.o, h = excluded.h, l = excluded.l, c = excluded.c, v = excluded.v RETURNING 1`,
      [c.map((b) => b.symbol), c.map((b) => b.date), c.map((b) => b.o), c.map((b) => b.h), c.map((b) => b.l), c.map((b) => b.c), c.map((b) => Math.round(b.v))],
    );
    n += rows.length;
  }
  return n;
}

export async function loadBars(symbols: string[], from: string, to: string): Promise<DailyBarRow[]> {
  if (!symbols.length) return [];
  const rows = await q(`SELECT symbol, date, o, h, l, c, v FROM daily_bars WHERE symbol = ANY($1) AND date >= $2 AND date <= $3 ORDER BY symbol, date`, [symbols, from, to]);
  return rows.map((r) => ({ symbol: r.symbol, date: dstr(r.date)!, o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c), v: Number(r.v) }));
}

export async function lastBarDate(symbol: string): Promise<string | null> {
  return dstr((await q(`SELECT max(date) AS d FROM daily_bars WHERE symbol = $1`, [symbol]))[0]?.d);
}

// ---------------------------------------------------------------- feedback

export interface Feedback { id: number; at: string; target: string; vote: "up" | "down"; note: string | null }

export async function addFeedback(target: string, vote: "up" | "down", note: string | null): Promise<void> {
  await q(`INSERT INTO feedback (target, vote, note) VALUES ($1, $2, $3)`, [target, vote, note]);
}

/** Latest reaction per target. */
export async function latestFeedback(): Promise<Map<string, Feedback>> {
  const rows = await q(`SELECT DISTINCT ON (target) id, at, target, vote, note FROM feedback ORDER BY target, id DESC`);
  return new Map(rows.map((r) => [r.target, { id: Number(r.id), at: iso(r.at)!, target: r.target, vote: r.vote, note: r.note }]));
}

/** Recent reactions with what they were about, newest first, for the prompts and the Settings page. */
export async function recentFeedback(limit = 40): Promise<Array<Feedback & { about: string }>> {
  const rows = await q(
    `SELECT f.id, f.at, f.target, f.vote, f.note,
            CASE WHEN f.target LIKE 'card:%' THEN c.title || ' [' || c.kind || ', ' || c.direction || ' ' || c.primary_ticker || ']' ELSE replace(f.target, 'story:', 'story ') END AS about
     FROM (SELECT DISTINCT ON (target) * FROM feedback ORDER BY target, id DESC) f
     LEFT JOIN cards c ON f.target = 'card:' || c.id
     ORDER BY f.id DESC LIMIT $1`,
    [limit],
  );
  return rows.map((r) => ({ id: Number(r.id), at: iso(r.at)!, target: r.target, vote: r.vote, note: r.note, about: r.about ?? r.target }));
}

// ----------------------------------------------------------------- reviews

export interface StoredReview { cardId: number; createdAt: string; verdict: string; summary: string; evidence: Array<{ date: string; source: string; headline: string }>; moveSinceEntryPct: number | null }

const toReview = (r: Row): StoredReview => ({ cardId: Number(r.card_id), createdAt: iso(r.created_at)!, verdict: r.verdict, summary: r.summary, evidence: r.evidence ?? [], moveSinceEntryPct: num(r.move_since_entry_pct) });

export async function insertReview(r: { cardId: number; verdict: string; summary: string; evidence: unknown; moveSinceEntryPct: number | null; model: string }): Promise<void> {
  await q(`INSERT INTO catalyst_reviews (card_id, verdict, summary, evidence, move_since_entry_pct, model) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (card_id) DO NOTHING`, [r.cardId, r.verdict, r.summary, JSON.stringify(r.evidence ?? []), r.moveSinceEntryPct, r.model]);
}

export async function reviewedCardIds(): Promise<Set<number>> {
  return new Set((await q(`SELECT card_id FROM catalyst_reviews`)).map((r) => Number(r.card_id)));
}

export async function getReview(cardId: number): Promise<StoredReview | null> {
  const r = (await q(`SELECT * FROM catalyst_reviews WHERE card_id = $1`, [cardId]))[0];
  return r ? toReview(r) : null;
}

export async function allReviews(): Promise<Map<number, StoredReview>> {
  return new Map((await q(`SELECT * FROM catalyst_reviews`)).map((r) => [Number(r.card_id), toReview(r)]));
}

// ----------------------------------------------------------- notifications

/** Claim a push; false if it was already sent. */
export async function claimNotification(key: string, title: string): Promise<boolean> {
  return (await q(`INSERT INTO notifications (key, title) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING RETURNING 1`, [key, title])).length > 0;
}

export async function countNotifications(prefix: string): Promise<number> {
  return Number((await q(`SELECT count(*) AS n FROM notifications WHERE key LIKE $1`, [`${prefix}%`]))[0]?.n ?? 0);
}

// ------------------------------------------------------- ticker news counts

export async function saveTickerCounts(date: string, items: Array<{ symbols: string[]; source: string; url: string }>): Promise<void> {
  const { isMainstream } = await import("../sources/news");
  const by = new Map<string, { stories: number; mainstream: number }>();
  for (const n of items) {
    if (n.symbols.length > 6) continue;
    const main = isMainstream(n as never);
    for (const sym of n.symbols) {
      const c = by.get(sym) ?? { stories: 0, mainstream: 0 };
      c.stories++;
      if (main) c.mainstream++;
      by.set(sym, c);
    }
  }
  const rows = [...by.entries()];
  for (let i = 0; i < rows.length; i += 500) {
    const c = rows.slice(i, i + 500);
    await q(
      `INSERT INTO ticker_news_daily (date, symbol, stories, mainstream) SELECT $1::date, * FROM unnest($2::text[], $3::int[], $4::int[])
       ON CONFLICT (date, symbol) DO UPDATE SET stories = greatest(ticker_news_daily.stories, excluded.stories), mainstream = greatest(ticker_news_daily.mainstream, excluded.mainstream)`,
      [date, c.map(([s]) => s), c.map(([, v]) => v.stories), c.map(([, v]) => v.mainstream)],
    );
  }
}

/** Daily story counts for some tickers over [from, to]. */
export async function tickerCounts(symbols: string[], from: string, to: string): Promise<Array<{ date: string; symbol: string; stories: number; mainstream: number }>> {
  if (!symbols.length) return [];
  const rows = await q(`SELECT date, symbol, stories, mainstream FROM ticker_news_daily WHERE symbol = ANY($1::text[]) AND date >= $2 AND date <= $3 ORDER BY date`, [symbols, from, to]);
  return rows.map((r) => ({ date: dstr(r.date)!, symbol: r.symbol, stories: Number(r.stories), mainstream: Number(r.mainstream) }));
}

/** Average stories per day per ticker over [from, to), over the days with any coverage. */
export async function tickerDailyAverages(from: string, to: string): Promise<Record<string, number>> {
  const rows = await q(`SELECT symbol, avg(stories) AS avg, count(*) AS n FROM ticker_news_daily WHERE date >= $1 AND date < $2 GROUP BY symbol HAVING count(*) >= 5`, [from, to]);
  return Object.fromEntries(rows.map((r) => [r.symbol, Number(r.avg)]));
}

// --------------------------------------------------------------- llm spend

export async function logLlmCall(c: { etDate: string; model: string; purpose: string; usage: unknown; costUsd: number | null; ok: boolean }): Promise<void> {
  c = { ...c, model: modelFor(c.purpose, c.model) }; // log the model the call actually used
  await q(`INSERT INTO llm_calls (et_date, model, purpose, usage, cost_usd, ok) VALUES ($1, $2, $3, $4, $5, $6)`, [c.etDate, c.model, c.purpose, JSON.stringify(c.usage ?? null), c.costUsd, c.ok]);
}

/** One kind of model call's spend on a day (the earnings desk has its own cap so it cannot starve the rest). */
export async function spendOnPurpose(etDate: string, purpose: string): Promise<number> {
  return Number((await q(`SELECT coalesce(sum(cost_usd), 0) AS cost FROM llm_calls WHERE et_date = $1 AND purpose = $2`, [etDate, purpose]))[0].cost);
}

export async function spendOn(etDate: string): Promise<{ cost: number; calls: number }> {
  const r = (await q(`SELECT coalesce(sum(cost_usd), 0) AS cost, count(*) AS calls FROM llm_calls WHERE et_date = $1`, [etDate]))[0];
  return { cost: Number(r.cost), calls: Number(r.calls) };
}

/** AI spend by what it was for, over the last `days` days (today included), most expensive first. */
export async function spendByPurpose(days = 7): Promise<Array<{ purpose: string; cost: number; calls: number; today: number }>> {
  const rows = await q(`SELECT purpose, sum(cost_usd) AS cost, count(*) AS calls, sum(CASE WHEN et_date = (SELECT max(et_date) FROM llm_calls) THEN cost_usd ELSE 0 END) AS today
    FROM llm_calls WHERE et_date >= current_date - $1::int GROUP BY purpose ORDER BY sum(cost_usd) DESC NULLS LAST`, [days - 1]);
  return rows.map((r) => ({ purpose: String(r.purpose ?? "other"), cost: Number(r.cost ?? 0), calls: Number(r.calls), today: Number(r.today ?? 0) }));
}

export async function spendByDay(days = 30): Promise<Array<{ date: string; cost: number; calls: number }>> {
  const rows = await q(`SELECT et_date, sum(cost_usd) AS cost, count(*) AS calls FROM llm_calls WHERE et_date >= current_date - $1::int GROUP BY et_date ORDER BY et_date DESC`, [days]);
  return rows.map((r) => ({ date: dstr(r.et_date)!, cost: Number(r.cost ?? 0), calls: Number(r.calls) }));
}

// -------------------------------------------------------------------- runs

export async function startRun(action: string): Promise<number> {
  return Number((await q(`INSERT INTO runs (action, status) VALUES ($1, 'running') RETURNING id`, [action]))[0].id);
}

export async function finishRun(id: number, status: "ok" | "skipped" | "error", detail: unknown, error?: string): Promise<void> {
  await q(`UPDATE runs SET finished_at = now(), status = $2, detail = $3, error = $4 WHERE id = $1`, [id, status, JSON.stringify(detail ?? null), error ?? null]);
}

/** A function is stopped at its time limit (5 minutes) without a chance to record it: close those runs so nothing says "still running" forever. */
export async function closeStaleRuns(): Promise<void> {
  await q(`UPDATE runs SET status = 'error', finished_at = now(), error = 'did not finish: stopped at the time limit before it could record a result' WHERE status = 'running' AND started_at < now() - interval '15 minutes'`);
}

export async function recentRuns(limit = 20): Promise<Array<{ id: number; action: string; startedAt: string; finishedAt: string | null; status: string; detail: unknown; error: string | null }>> {
  await closeStaleRuns().catch(() => undefined);
  return (await q(`SELECT * FROM runs ORDER BY id DESC LIMIT $1`, [limit])).map((r) => ({ id: Number(r.id), action: r.action, startedAt: iso(r.started_at)!, finishedAt: iso(r.finished_at), status: r.status, detail: r.detail, error: r.error }));
}

export async function runsByAction(action: string, limit = 50): Promise<Array<{ id: number; startedAt: string; finishedAt: string | null; status: string; detail: unknown; error: string | null }>> {
  return (await q(`SELECT * FROM runs WHERE action = $1 ORDER BY id DESC LIMIT $2`, [action, limit])).map((r) => ({ id: Number(r.id), startedAt: iso(r.started_at)!, finishedAt: iso(r.finished_at), status: r.status, detail: r.detail, error: r.error }));
}

/** When a job last started, finished or not. */
export async function lastStarted(action: string): Promise<string | null> {
  const r = (await q(`SELECT started_at FROM runs WHERE action = $1 ORDER BY id DESC LIMIT 1`, [action]))[0];
  return r ? iso(r.started_at) : null;
}

export async function lastRun(action: string): Promise<{ startedAt: string; status: string } | null> {
  const r = (await q(`SELECT started_at, status FROM runs WHERE action = $1 AND status <> 'running' ORDER BY id DESC LIMIT 1`, [action]))[0];
  return r ? { startedAt: iso(r.started_at)!, status: r.status } : null;
}

// ------------------------------------------------------------------ emails

export async function claimEmail(key: string, subject: string): Promise<boolean> {
  return (await q(`INSERT INTO emails_sent (key, subject) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING RETURNING 1`, [key, subject])).length > 0;
}

export async function releaseEmail(key: string): Promise<void> {
  await q(`DELETE FROM emails_sent WHERE key = $1`, [key]);
}

// ------------------------------------------------------------ story timeline

export interface StoryEvent { id: number; createdAt: string; etDate: string; key: string; symbols: string[]; stage: number; summary: string; escalation: string[]; company: string | null; people: string[] }

const toStoryEvent = (r: Row): StoryEvent => ({ id: Number(r.id), createdAt: iso(r.created_at)!, etDate: dstr(r.et_date)!, key: r.key, symbols: r.symbols ?? [], stage: Number(r.stage), summary: r.summary, escalation: r.escalation ?? [], company: r.company ?? null, people: r.people ?? [] });

/** Story stages read since `from` (ET date), oldest first. */
export async function storyEventsSince(from: string): Promise<StoryEvent[]> {
  return (await q(`SELECT * FROM story_events WHERE et_date >= $1 ORDER BY et_date, id`, [from])).map(toStoryEvent);
}

/** Record that the desk read a story today; once per key per day (later reads the same day are ignored). */
export async function addStoryEvent(e: { etDate: string; key: string; symbols: string[]; stage: number; summary: string; escalation: string[]; company?: string | null; people?: string[]; labels?: unknown; /** When the desk read it (headlines after this are what a new stage needs). */ at?: string }): Promise<void> {
  await q(`INSERT INTO story_events (et_date, key, symbols, stage, summary, escalation, company, people, labels, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, now())) ON CONFLICT (key, et_date) DO NOTHING`, [e.etDate, e.key, e.symbols, e.stage, e.summary, e.escalation, e.company ?? null, e.people ?? [], e.labels ? JSON.stringify(e.labels) : null, e.at ?? null]);
}

// ------------------------------------------------------------ chatter test

export interface ChatterDay { date: string; symbol: string; measuredAt: string; perHour: number; sampled: number; spanHours: number; bullishShare: number | null; watchers: number | null; trendingRank: number | null }
export interface ChatterEvent { id: number; createdAt: string; date: string; symbol: string; kind: "spike" | "control"; z: number | null; perHour: number; baselinePerHour: number | null; bullishShare: number | null }

const toChatterDay = (r: Row): ChatterDay => ({ date: dstr(r.date)!, symbol: r.symbol, measuredAt: iso(r.measured_at)!, perHour: Number(r.per_hour), sampled: Number(r.sampled), spanHours: Number(r.span_hours), bullishShare: num(r.bullish_share), watchers: num(r.watchers), trendingRank: num(r.trending_rank) });

export async function chatterMeasuredOn(date: string): Promise<Set<string>> {
  return new Set((await q(`SELECT symbol FROM chatter_daily WHERE date = $1`, [date])).map((r) => r.symbol));
}

/** A symbol's measurements before `date`, oldest first (at most `limit`, the most recent). */
export async function chatterHistory(symbol: string, date: string, limit: number): Promise<ChatterDay[]> {
  return (await q(`SELECT * FROM (SELECT * FROM chatter_daily WHERE symbol = $1 AND date < $2 ORDER BY date DESC LIMIT $3) x ORDER BY date`, [symbol, date, limit])).map(toChatterDay);
}

export async function addChatterDay(d: Omit<ChatterDay, "measuredAt">): Promise<void> {
  await q(`INSERT INTO chatter_daily (date, symbol, per_hour, sampled, span_hours, bullish_share, watchers, trending_rank) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (date, symbol) DO NOTHING`, [d.date, d.symbol, d.perHour, d.sampled, d.spanHours, d.bullishShare, d.watchers, d.trendingRank]);
}

export async function addChatterEvent(e: Omit<ChatterEvent, "id" | "createdAt">): Promise<void> {
  await q(`INSERT INTO chatter_events (date, symbol, kind, z, per_hour, baseline_per_hour, bullish_share) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (date, symbol, kind) DO NOTHING`, [e.date, e.symbol, e.kind, e.z, e.perHour, e.baselinePerHour, e.bullishShare]);
}

export async function chatterSpikeSince(symbol: string, from: string): Promise<boolean> {
  return (await q(`SELECT 1 FROM chatter_events WHERE symbol = $1 AND kind = 'spike' AND date >= $2 LIMIT 1`, [symbol, from])).length > 0;
}

export async function chatterEvents(): Promise<ChatterEvent[]> {
  return (await q(`SELECT * FROM chatter_events ORDER BY date, symbol`)).map((r) => ({ id: Number(r.id), createdAt: iso(r.created_at)!, date: dstr(r.date)!, symbol: r.symbol, kind: r.kind, z: num(r.z), perHour: Number(r.per_hour), baselinePerHour: num(r.baseline_per_hour), bullishShare: num(r.bullish_share) }));
}

export async function chatterStatus(): Promise<{ days: number; firstDate: string | null; lastDate: string | null; rows: number; lastDayCount: number }> {
  const r = (await q(`SELECT count(DISTINCT date) AS days, min(date) AS first, max(date) AS last, count(*) AS rows FROM chatter_daily`))[0] ?? {};
  const last = dstr(r.last);
  const n = last ? Number((await q(`SELECT count(*) AS n FROM chatter_daily WHERE date = $1`, [last]))[0]?.n ?? 0) : 0;
  return { days: Number(r.days ?? 0), firstDate: dstr(r.first), lastDate: last, rows: Number(r.rows ?? 0), lastDayCount: n };
}

export async function addEarningsDates(symbol: string, dates: string[]): Promise<void> {
  if (dates.length) await q(`INSERT INTO earnings_dates (symbol, date) SELECT $1, unnest($2::date[]) ON CONFLICT DO NOTHING`, [symbol, dates]);
}

/** The earnings-release dates already on file for one stock (kept from every SEC lookup). */
export async function earningsDatesFor(symbol: string): Promise<string[]> {
  return (await q(`SELECT date FROM earnings_dates WHERE symbol = $1 ORDER BY date`, [symbol])).map((r) => dstr(r.date)!);
}

export async function earningsDatesBySymbol(): Promise<Map<string, string[]>> {
  const m = new Map<string, string[]>();
  for (const r of await q(`SELECT symbol, date FROM earnings_dates ORDER BY symbol, date`)) m.set(r.symbol, [...(m.get(r.symbol) ?? []), dstr(r.date)!]);
  return m;
}

// ------------------------------------------------------------ symbol info

export interface SymbolInfo { symbol: string; name: string | null; exchange: string | null; tradable: boolean | null; lastEarnings: string | null; nextEarnings: string | null; nextBasis: string | null; checkedAt: string }

const toSymbolInfo = (r: Row): SymbolInfo => ({ symbol: r.symbol, name: r.name ?? null, exchange: r.exchange ?? null, tradable: r.tradable ?? null, lastEarnings: dstr(r.last_earnings), nextEarnings: dstr(r.next_earnings), nextBasis: r.next_basis ?? null, checkedAt: iso(r.checked_at)! });

export async function upsertSymbolInfo(i: Omit<SymbolInfo, "checkedAt">): Promise<void> {
  await q(
    `INSERT INTO symbol_info (symbol, name, exchange, tradable, last_earnings, next_earnings, next_basis, checked_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (symbol) DO UPDATE SET name = COALESCE(excluded.name, symbol_info.name), exchange = COALESCE(excluded.exchange, symbol_info.exchange), tradable = COALESCE(excluded.tradable, symbol_info.tradable),
       last_earnings = COALESCE(excluded.last_earnings, symbol_info.last_earnings),
       next_earnings = CASE WHEN symbol_info.next_basis LIKE 'confirmed%' AND symbol_info.next_earnings >= current_date THEN symbol_info.next_earnings ELSE COALESCE(excluded.next_earnings, symbol_info.next_earnings) END,
       next_basis = CASE WHEN symbol_info.next_basis LIKE 'confirmed%' AND symbol_info.next_earnings >= current_date THEN symbol_info.next_basis ELSE COALESCE(excluded.next_basis, symbol_info.next_basis) END,
       checked_at = now()`,
    [i.symbol, i.name, i.exchange, i.tradable, i.lastEarnings, i.nextEarnings, i.nextBasis],
  );
}

export async function symbolInfo(symbols: string[]): Promise<Map<string, SymbolInfo>> {
  if (!symbols.length) return new Map();
  return new Map((await q(`SELECT * FROM symbol_info WHERE symbol = ANY($1::text[])`, [symbols])).map((r) => [r.symbol, toSymbolInfo(r)]));
}

/** Symbols checked within the last `hours`. */
export async function freshSymbols(hours: number): Promise<Set<string>> {
  return new Set((await q(`SELECT symbol FROM symbol_info WHERE checked_at >= now() - ($1::int * interval '1 hour')`, [hours])).map((r) => r.symbol));
}

/** Which symbols had stories on which days, and which days the news stream was recorded at all. */
export async function newsDays(from: string, to: string): Promise<{ bySymbol: Map<string, Set<string>>; recorded: Set<string> }> {
  const rows = await q(`SELECT date, symbol FROM ticker_news_daily WHERE date >= $1 AND date <= $2 AND stories > 0`, [from, to]);
  const bySymbol = new Map<string, Set<string>>();
  const recorded = new Set<string>();
  for (const r of rows) {
    const d = dstr(r.date)!;
    recorded.add(d);
    if (!bySymbol.has(r.symbol)) bySymbol.set(r.symbol, new Set());
    bySymbol.get(r.symbol)!.add(d);
  }
  return { bySymbol, recorded };
}

// ------------------------------------------------------------ SEC filings

export async function secIndexLoaded(dates: string[]): Promise<Set<string>> {
  if (!dates.length) return new Set();
  return new Set((await q(`SELECT date FROM sec_index_days WHERE date = ANY($1::date[])`, [dates])).map((r) => dstr(r.date)!));
}

export async function addSecIndex(date: string, entries: Array<{ accession: string; form: string; cik: string; company: string; filed: string; path: string }>): Promise<void> {
  for (let i = 0; i < entries.length; i += 500) {
    const c = entries.slice(i, i + 500);
    await q(
      `INSERT INTO sec_queue (accession, form, cik, company, filed, path) SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::date[], $6::text[]) ON CONFLICT (accession) DO NOTHING`,
      [c.map((e) => e.accession), c.map((e) => e.form), c.map((e) => e.cik), c.map((e) => e.company), c.map((e) => e.filed), c.map((e) => e.path)],
    );
  }
  await q(`INSERT INTO sec_index_days (date, entries) VALUES ($1, $2) ON CONFLICT (date) DO NOTHING`, [date, entries.length]);
}

export interface QueuedFiling { accession: string; form: string; cik: string; company: string; filed: string; path: string }

/** Filings still to look at: 13Ds first, then 8-Ks, then Form 4s; newest first. */
export async function secQueue(limit: number): Promise<QueuedFiling[]> {
  return (await q(`SELECT accession, form, cik, company, filed, path FROM sec_queue WHERE status = 'new' ORDER BY CASE WHEN form LIKE '%13D%' THEN 0 WHEN form = '8-K' THEN 1 ELSE 2 END, filed DESC LIMIT $1`, [limit]))
    .map((r) => ({ accession: r.accession, form: r.form, cik: r.cik, company: r.company, filed: dstr(r.filed)!, path: r.path }));
}

export async function secDone(accession: string, status: "done" | "error", note: string | null = null): Promise<void> {
  await q(`UPDATE sec_queue SET status = $2, note = $3, processed_at = now() WHERE accession = $1`, [accession, status, note]);
}

export async function secQueueStatus(): Promise<{ pending: number; done: number; errors: number; days: string[] }> {
  const r = (await q(`SELECT count(*) FILTER (WHERE status = 'new') AS pending, count(*) FILTER (WHERE status = 'done') AS done, count(*) FILTER (WHERE status = 'error') AS errors FROM sec_queue`))[0] ?? {};
  const days = (await q(`SELECT date FROM sec_index_days ORDER BY date DESC LIMIT 10`)).map((x) => dstr(x.date)!);
  return { pending: Number(r.pending ?? 0), done: Number(r.done ?? 0), errors: Number(r.errors ?? 0), days };
}

export interface InsiderBuyRow { accession: string; filed: string; issuerCik: string | null; symbol: string | null; issuerName: string | null; owner: string | null; ownerCik: string | null; role: string | null; txDate: string | null; shares: number | null; price: number | null; value: number | null; ownedAfter: number | null; pctIncrease: number | null; plan10b5: boolean | null; routine: boolean | null; ownerState?: string | null; issuerState?: string | null; local?: boolean | null }

export async function addInsiderBuy(b: InsiderBuyRow): Promise<void> {
  await q(`INSERT INTO insider_buys (accession, filed, issuer_cik, symbol, issuer_name, owner, owner_cik, role, tx_date, shares, price, value, owned_after, pct_increase, plan10b5, routine, owner_state, issuer_state, local) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) ON CONFLICT (accession) DO NOTHING`,
    [b.accession, b.filed, b.issuerCik, b.symbol, b.issuerName, b.owner, b.ownerCik, b.role, b.txDate, b.shares, b.price, b.value, b.ownedAfter, b.pctIncrease, b.plan10b5, b.routine, b.ownerState ?? null, b.issuerState ?? null, b.local ?? null]);
}

/** Every insider buy the scout has logged on a stock (any date). */
export async function insiderBuysFor(symbol: string): Promise<InsiderBuyRow[]> {
  return (await q(`SELECT * FROM insider_buys WHERE symbol = $1 ORDER BY filed DESC`, [symbol])).map((r) => ({
    accession: r.accession, filed: dstr(r.filed)!, issuerCik: r.issuer_cik, symbol: r.symbol, issuerName: r.issuer_name, owner: r.owner, ownerCik: r.owner_cik, role: r.role, txDate: dstr(r.tx_date),
    shares: num(r.shares), price: num(r.price), value: num(r.value), ownedAfter: num(r.owned_after), pctIncrease: num(r.pct_increase), plan10b5: r.plan10b5 ?? null, routine: r.routine ?? null,
    ownerState: r.owner_state ?? null, issuerState: r.issuer_state ?? null, local: r.local ?? null,
  }));
}

export async function insiderBuysSince(from: string): Promise<InsiderBuyRow[]> {
  return (await q(`SELECT * FROM insider_buys WHERE filed >= $1 ORDER BY filed DESC, value DESC`, [from])).map((r) => ({
    accession: r.accession, filed: dstr(r.filed)!, issuerCik: r.issuer_cik, symbol: r.symbol, issuerName: r.issuer_name, owner: r.owner, ownerCik: r.owner_cik, role: r.role, txDate: dstr(r.tx_date),
    shares: num(r.shares), price: num(r.price), value: num(r.value), ownedAfter: num(r.owned_after), pctIncrease: num(r.pct_increase), plan10b5: r.plan10b5 ?? null, routine: r.routine ?? null,
    ownerState: r.owner_state ?? null, issuerState: r.issuer_state ?? null, local: r.local ?? null,
  }));
}

export interface FilingAlert { accession: string; kind: "8-K" | "13D" | "NT 10-Q" | "NT 10-K"; filed: string; cik: string | null; symbol: string | null; company: string | null; items: string[]; filer: string | null }

export async function addFilingAlert(a: FilingAlert): Promise<void> {
  await q(`INSERT INTO filing_alerts (accession, kind, filed, cik, symbol, company, items, filer) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (accession) DO NOTHING`, [a.accession, a.kind, a.filed, a.cik, a.symbol, a.company, a.items, a.filer]);
}

export async function filingAlertsSince(from: string): Promise<FilingAlert[]> {
  return (await q(`SELECT * FROM filing_alerts WHERE filed >= $1 ORDER BY filed DESC`, [from])).map((r) => ({ accession: r.accession, kind: r.kind, filed: dstr(r.filed)!, cik: r.cik, symbol: r.symbol, company: r.company, items: r.items ?? [], filer: r.filer }));
}

// ------------------------------------------------------------ GitHub inbox

/** Inbox files read per New York day over the last `days` days (a PDF read through its text twin counts once). */
export async function inboxFilesPerDay(days = 30): Promise<Array<{ date: string; n: number }>> {
  return (await q(`SELECT (read_at AT TIME ZONE 'America/New_York')::date::text AS d, count(*) AS n FROM inbox_files
    WHERE read_at > now() - make_interval(days => $1) AND coalesce(result->>'via', '') NOT LIKE 'twin of %' GROUP BY 1 ORDER BY 1`, [days + 1])).map((r) => ({ date: String(r.d), n: Number(r.n) }));
}

/** Ideas per New York day the inbox files held (every idea of every file read, merged angles included). */
export async function inboxIdeasPerDay(days = 30): Promise<Array<{ date: string; n: number }>> {
  return (await q(`SELECT (read_at AT TIME ZONE 'America/New_York')::date::text AS d, count(*) AS n FROM inbox_ideas
    WHERE read_at > now() - make_interval(days => $1) GROUP BY 1 ORDER BY 1`, [days + 1])).map((r) => ({ date: String(r.d), n: Number(r.n) }));
}

export async function inboxSeen(): Promise<Set<string>> {
  return new Set((await q(`SELECT path, sha FROM inbox_files`)).map((r) => `${r.path}@${r.sha}`));
}

export async function markInbox(path: string, sha: string, result: unknown, text: string | null = null): Promise<void> {
  await q(`INSERT INTO inbox_files (path, sha, result, text) VALUES ($1, $2, $3, $4) ON CONFLICT (path, sha) DO NOTHING`, [path, sha, JSON.stringify(result), text]);
}

/** Documents read since `from`, newest first, with their text where it was kept. */
export async function inboxDocsSince(from: string): Promise<Array<{ path: string; sha: string; readAt: string; text: string | null; result: Record<string, unknown> | null }>> {
  return (await q(`SELECT path, sha, read_at, text, result FROM inbox_files WHERE read_at >= $1 ORDER BY read_at DESC`, [from])).map((r) => ({ path: r.path, sha: r.sha, readAt: iso(r.read_at)!, text: r.text ?? null, result: r.result ?? null }));
}

/** The newest stored copy of one inbox document. */
export async function inboxDoc(path: string, sha?: string | null): Promise<{ path: string; sha: string; readAt: string; text: string | null } | null> {
  // With a sha: that exact version of the file (the one a card came from); otherwise the newest.
  const r = (sha ? await q(`SELECT path, sha, read_at, text FROM inbox_files WHERE path = $1 AND sha = $2 LIMIT 1`, [path, sha]) : [])[0]
    ?? (await q(`SELECT path, sha, read_at, text FROM inbox_files WHERE path = $1 ORDER BY read_at DESC LIMIT 1`, [path]))[0];
  return r ? { path: r.path, sha: String(r.sha), readAt: iso(r.read_at)!, text: r.text ?? null } : null;
}

export async function setInboxText(path: string, sha: string, text: string): Promise<void> {
  await q(`UPDATE inbox_files SET text = $3 WHERE path = $1 AND sha = $2`, [path, sha, text]);
}

export async function addInboxDigest(docs: string[], digest: unknown, costUsd: number | null): Promise<void> {
  await q(`INSERT INTO inbox_digests (docs, digest, cost_usd) VALUES ($1, $2, $3)`, [docs, JSON.stringify(digest), costUsd]);
}

/** Each inbox file's most common stored source type among its ideas (youtube, reddit, news…), for the icon on its row. */
export async function inboxFileTypes(): Promise<Map<string, string>> {
  const rows = await q(`SELECT file_path, source_type, count(*)::int AS n FROM inbox_ideas WHERE source_type IS NOT NULL AND source_type <> 'other' GROUP BY 1, 2 ORDER BY 3`);
  return new Map(rows.map((r) => [String(r.file_path), String(r.source_type)]));
}

/** Every Inbox summary ever written, oldest first (for the top ideas' track record). */
export async function inboxDigests<T>(): Promise<Array<{ createdAt: string; digest: T }>> {
  return (await q(`SELECT created_at, digest FROM inbox_digests ORDER BY id`)).map((r) => ({ createdAt: iso(r.created_at)!, digest: r.digest as T }));
}

export async function latestInboxDigest<T>(): Promise<{ createdAt: string; docs: string[]; digest: T } | null> {
  const r = (await q(`SELECT created_at, docs, digest FROM inbox_digests ORDER BY id DESC LIMIT 1`))[0];
  return r ? { createdAt: iso(r.created_at)!, docs: r.docs ?? [], digest: r.digest as T } : null;
}

export async function inboxRecent(limit = 50): Promise<Array<{ path: string; readAt: string; result: Record<string, unknown> | null }>> {
  return (await q(`SELECT path, read_at, result FROM inbox_files ORDER BY read_at DESC LIMIT $1`, [limit])).map((r) => ({ path: r.path, readAt: iso(r.read_at)!, result: r.result ?? null }));
}

// ------------------------------------------------------------ dashboard cache

export async function cacheGet<T>(key: string): Promise<{ data: T; updatedAt: string } | null> {
  const r = (await q(`SELECT data, updated_at FROM dashboard_cache WHERE key = $1`, [key]))[0];
  return r ? { data: r.data as T, updatedAt: iso(r.updated_at)! } : null;
}

export async function cachePut(key: string, data: unknown): Promise<void> {
  await q(`INSERT INTO dashboard_cache (key, data, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET data = excluded.data, updated_at = now()`, [key, JSON.stringify(data)]);
}

/** A dated earnings release from a calendar replaces the estimate, for symbols the scout already shows. */
export async function confirmEarnings(symbol: string, date: string, basis: string): Promise<void> {
  await q(`UPDATE symbol_info SET next_earnings = $2, next_basis = $3 WHERE symbol = $1`, [symbol, date, basis]);
}

/** Inputs for the buzz score: the latest chatter measurement per symbol with its history, and news counts against their usual pace. */
export async function buzzInputs(): Promise<Array<{ symbol: string; perHour: number; history: number[]; trendingRank: number | null; news: number | null; newsAvg: number | null }>> {
  const last = dstr((await q(`SELECT max(date) AS d FROM chatter_daily`))[0]?.d);
  const newsDay = dstr((await q(`SELECT max(date) AS d FROM ticker_news_daily`))[0]?.d);
  const news = new Map<string, number>();
  const avg = new Map<string, number>();
  if (newsDay) {
    for (const r of await q(`SELECT symbol, stories FROM ticker_news_daily WHERE date = $1`, [newsDay])) news.set(r.symbol, Number(r.stories));
    for (const r of await q(`SELECT symbol, avg(stories) AS a FROM ticker_news_daily WHERE date < $1 AND date >= ($1::date - 30) GROUP BY symbol`, [newsDay])) avg.set(r.symbol, Number(r.a));
  }
  const out = new Map<string, { symbol: string; perHour: number; history: number[]; trendingRank: number | null; news: number | null; newsAvg: number | null }>();
  if (last) {
    for (const r of await q(`SELECT symbol, per_hour, trending_rank FROM chatter_daily WHERE date = $1`, [last])) out.set(r.symbol, { symbol: r.symbol, perHour: Number(r.per_hour), history: [], trendingRank: num(r.trending_rank), news: news.get(r.symbol) ?? null, newsAvg: avg.get(r.symbol) ?? null });
    for (const r of await q(`SELECT symbol, per_hour FROM chatter_daily WHERE date < $1 AND date >= ($1::date - 90) ORDER BY date`, [last])) out.get(r.symbol)?.history.push(Number(r.per_hour));
  }
  for (const [symbol, n] of news) if (!out.has(symbol) && n >= 3) out.set(symbol, { symbol, perHour: 0, history: [], trendingRank: null, news: n, newsAvg: avg.get(symbol) ?? null });
  return [...out.values()];
}

// ------------------------------------------------------------ Congress trades

export interface CongressTradeRow { docId: string; ord: number; chamber: string; member: string; stateDst: string | null; filed: string; owner: string; symbol: string; assetType: string; tx: string; txDate: string; notified: string | null; amountLow: number | null; amountHigh: number | null; amount: string; year?: number }

export async function congressSeen(): Promise<Set<string>> {
  return new Set((await q(`SELECT doc_id FROM congress_filings`)).map((r) => String(r.doc_id)));
}

/** One report: its trades first, then the read record (so a crash between the two re-reads the report; trades are keyed and skipped). */
export async function addCongressFiling(f: { docId: string; chamber: string; member: string; stateDst: string | null; filed: string; year: number; status: string }, trades: CongressTradeRow[]): Promise<void> {
  for (const t of trades) {
    await q(`INSERT INTO congress_trades (doc_id, ord, chamber, member, state_dst, filed, owner, symbol, asset_type, tx, tx_date, notified, amount_low, amount_high, amount) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (doc_id, ord) DO NOTHING`,
      [t.docId, t.ord, t.chamber, t.member, t.stateDst, t.filed, t.owner, t.symbol, t.assetType, t.tx, t.txDate, t.notified, t.amountLow, t.amountHigh, t.amount]);
  }
  await q(`INSERT INTO congress_filings (doc_id, chamber, member, state_dst, filed, year, status, trades) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (doc_id) DO NOTHING`, [f.docId, f.chamber, f.member, f.stateDst, f.filed, f.year, f.status, trades.length]);
}

export async function congressTradesSince(from: string): Promise<CongressTradeRow[]> {
  return (await q(`SELECT t.*, f.year FROM congress_trades t LEFT JOIN congress_filings f USING (doc_id) WHERE t.filed >= $1 ORDER BY t.filed DESC, t.doc_id DESC, t.ord`, [from])).map((r) => ({
    docId: r.doc_id, ord: Number(r.ord), chamber: r.chamber, member: r.member, stateDst: r.state_dst ?? null, filed: dstr(r.filed)!, owner: r.owner, symbol: r.symbol, assetType: r.asset_type, tx: r.tx,
    txDate: dstr(r.tx_date)!, notified: dstr(r.notified), amountLow: num(r.amount_low), amountHigh: num(r.amount_high), amount: r.amount, year: r.year === null || r.year === undefined ? undefined : Number(r.year),
  }));
}

export async function congressFilingsStatus(): Promise<{ read: number; withTrades: number; scanned: number; errors: number; latest: string | null }> {
  const r = (await q(`SELECT count(*) AS read, count(*) FILTER (WHERE trades > 0) AS with_trades, count(*) FILTER (WHERE status LIKE 'scanned%') AS scanned, count(*) FILTER (WHERE status LIKE 'error%') AS errors, max(filed) AS latest FROM congress_filings`))[0] ?? {};
  return { read: Number(r.read ?? 0), withTrades: Number(r.with_trades ?? 0), scanned: Number(r.scanned ?? 0), errors: Number(r.errors ?? 0), latest: dstr(r.latest) };
}

// ------------------------------------------------------------ locks

/** Atomic: take `key` unless someone else took it less than `ttlMin` minutes ago (a crashed holder's lock expires). */
export async function tryLock(key: string, ttlMin: number): Promise<boolean> {
  const r = await q(`INSERT INTO dashboard_cache (key, data, updated_at) VALUES ($1, '{}'::jsonb, now()) ON CONFLICT (key) DO UPDATE SET updated_at = now() WHERE dashboard_cache.updated_at < now() - make_interval(mins => $2) RETURNING key`, [key, ttlMin]);
  return r.length > 0;
}

export async function unlock(key: string): Promise<void> {
  await q(`DELETE FROM dashboard_cache WHERE key = $1`, [key]);
}

// ------------------------------------------------------------ options positioning

export async function optionsSnapshot(symbol: string): Promise<{ date: string; spot: number; oi: Record<string, number> } | null> {
  const r = (await q(`SELECT date, spot, oi FROM options_oi WHERE symbol = $1`, [symbol]))[0];
  return r ? { date: dstr(r.date)!, spot: Number(r.spot), oi: r.oi as Record<string, number> } : null;
}

export async function optionsCapturedOn(date: string): Promise<Set<string>> {
  return new Set((await q(`SELECT symbol FROM options_oi WHERE date = $1`, [date])).map((r) => String(r.symbol)));
}

export interface OptionsDay { symbol: string; date: string; prevDate: string | null; contracts: number; callOi: number; putOi: number; p95Up: number | null; maxUp: number | null }

/** One stock's day: its summary and flags (append-only), then the snapshot the next day is compared with. */
export async function saveOptionsDay(day: OptionsDay, spot: number, oi: Record<string, number>, flags: OptionsFlag[]): Promise<void> {
  if (day.prevDate) {
    await q(`INSERT INTO options_oi_days (symbol, date, prev_date, contracts, call_oi, put_oi, p95_up, max_up) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (symbol, date) DO NOTHING`,
      [day.symbol, day.date, day.prevDate, day.contracts, day.callOi, day.putOi, day.p95Up, day.maxUp]);
  }
  for (const f of flags) {
    await q(`INSERT INTO options_flags (date, contract, symbol, type, strike, expiry, prev_oi, oi, spot, mid, volume, premium_usd, notional_usd, baseline, multiple, structure) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT (date, contract) DO NOTHING`,
      [f.date, f.contract, f.symbol, f.type, f.strike, f.expiry, f.prevOi, f.oi, f.spot, f.mid, f.volume, f.premiumUsd, f.notionalUsd, f.baseline, f.multiple, f.structure]);
  }
  await q(`INSERT INTO options_oi (symbol, date, spot, oi, updated_at) VALUES ($1,$2,$3,$4, now()) ON CONFLICT (symbol) DO UPDATE SET date = excluded.date, spot = excluded.spot, oi = excluded.oi, updated_at = now()`, [day.symbol, day.date, spot, JSON.stringify(oi)]);
}

/** The stock's own normal: the median of its daily 95th-percentile OI increase over the last `days` captured days. */
export async function optionsBaseline(symbol: string, before: string, days = 20): Promise<{ median: number | null; n: number }> {
  const rows = (await q(`SELECT p95_up FROM options_oi_days WHERE symbol = $1 AND date < $2 AND p95_up IS NOT NULL ORDER BY date DESC LIMIT $3`, [symbol, before, days])).map((r) => Number(r.p95_up)).sort((a, b) => a - b);
  return { median: rows.length ? rows[Math.floor(rows.length / 2)] : null, n: rows.length };
}

export interface OptionsFlag { date: string; contract: string; symbol: string; type: "call" | "put"; strike: number; expiry: string; prevOi: number; oi: number; spot: number; mid: number | null; volume: number | null; premiumUsd: number | null; notionalUsd: number; baseline: number | null; multiple: number | null; structure: string | null }

export async function optionsFlagsSince(from: string): Promise<OptionsFlag[]> {
  return (await q(`SELECT * FROM options_flags WHERE date >= $1 ORDER BY date DESC, premium_usd DESC NULLS LAST`, [from])).map((r) => ({
    date: dstr(r.date)!, contract: r.contract, symbol: r.symbol, type: r.type, strike: Number(r.strike), expiry: dstr(r.expiry)!, prevOi: Number(r.prev_oi), oi: Number(r.oi), spot: Number(r.spot),
    mid: num(r.mid), volume: num(r.volume), premiumUsd: num(r.premium_usd), notionalUsd: Number(r.notional_usd), baseline: num(r.baseline), multiple: num(r.multiple), structure: r.structure ?? null,
  }));
}

export async function optionsLogStatus(): Promise<{ stocks: number; latest: string | null; days: number }> {
  const r = (await q(`SELECT count(*) AS stocks, max(date) AS latest FROM options_oi`))[0] ?? {};
  const d = (await q(`SELECT count(DISTINCT date) AS days FROM options_oi_days`))[0] ?? {};
  return { stocks: Number(r.stocks ?? 0), latest: dstr(r.latest), days: Number(d.days ?? 0) };
}

// ------------------------------------------------------------ chat

export interface ChatMessage { role: "user" | "assistant"; content: string; at: string }
export interface ChatThread { id: number; createdAt: string; briefing: string; messages: ChatMessage[] }

/** Chats belong to the login that started them (1 the owner, 2 the second login): each lists and opens only its own. */
export async function createChatThread(briefing: string, owner: 1 | 2 = 1): Promise<number> {
  return Number((await q(`INSERT INTO chat_threads (briefing, owner) VALUES ($1, $2) RETURNING id`, [briefing, owner]))[0].id);
}

export async function getChatThread(id: number, owner: 1 | 2 = 1): Promise<ChatThread | null> {
  const r = (await q(`SELECT id, created_at, briefing, messages FROM chat_threads WHERE id = $1 AND owner = $2`, [id, owner]))[0];
  return r ? { id: Number(r.id), createdAt: iso(r.created_at)!, briefing: r.briefing, messages: (r.messages ?? []) as ChatMessage[] } : null;
}

export async function appendChat(id: number, msgs: ChatMessage[]): Promise<void> {
  await q(`UPDATE chat_threads SET messages = messages || $2::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify(msgs)]);
}

export async function recentChatThreads(limit = 15, owner: 1 | 2 = 1): Promise<Array<{ id: number; createdAt: string; first: string | null; turns: number }>> {
  return (await q(`SELECT id, created_at, messages->0->>'content' AS first, jsonb_array_length(messages) AS n FROM chat_threads WHERE owner = $2 ORDER BY updated_at DESC LIMIT $1`, [limit, owner]))
    .map((r) => ({ id: Number(r.id), createdAt: iso(r.created_at)!, first: r.first ?? null, turns: Math.floor(Number(r.n ?? 0) / 2) }));
}

// ------------------------------------------------------------ Trump's posts

export interface StoredTruth { id: string; at: string; url: string; text: string; repost: boolean; read: import("./truth").TruthRead | null }

export async function truthSeen(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  return new Set((await q(`SELECT id FROM truth_posts WHERE id = ANY($1)`, [ids])).map((r) => String(r.id)));
}

export async function addTruthPost(p: { id: string; at: string; url: string; text: string; repost: boolean }, read: unknown): Promise<void> {
  await q(`INSERT INTO truth_posts (id, at, url, text, repost, read) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`, [p.id, p.at, p.url, p.text, p.repost, read ? JSON.stringify(read) : null]);
}

/** Posts since `fromIso`, newest first; with `relevantOnly`, only those the model judged market-relevant. */
export async function truthPostsSince(fromIso: string, relevantOnly = false): Promise<StoredTruth[]> {
  return (await q(`SELECT * FROM truth_posts WHERE at >= $1 ${relevantOnly ? "AND (read->>'relevant')::boolean" : ""} ORDER BY at DESC LIMIT 200`, [fromIso]))
    .map((r) => ({ id: String(r.id), at: iso(r.at)!, url: r.url, text: r.text, repost: !!r.repost, read: r.read ?? null }));
}


/** Watch-list upkeep when auto-approve is on: the scout's waiting proposals go live, and its terms with no card in 30 days are retired. Terms you added are never touched. */
/**
 * Watch-list upkeep (see watch-terms.ts): the scout's terms that are not terms (over four words, or a card's title)
 * and its quiet ones retire, and the active list is held to its cap. Nothing is approved here: proposals wait for
 * the user. Seed terms and the user's own are never touched.
 */
export async function watchlistUpkeep(): Promise<{ before: { active: number; proposed: number }; after: { active: number; proposed: number }; retired: number; why: Record<string, number> }> {
  const { upkeepPlan, WATCH } = await import("./watch-terms");
  const items = await watchlist();
  const titles = new Set((await q(`SELECT lower(title) AS t FROM cards WHERE created_at > now() - interval '240 days'`)).map((r) => String(r.t)));
  const stale = new Set((await q(`SELECT w.id FROM watchlist w WHERE w.status = 'active' AND w.added_by = 'scout' AND w.added_at < now() - make_interval(days => $1)
    AND NOT EXISTS (SELECT 1 FROM candidates c WHERE lower(c.term) = lower(w.term) AND c.outcome = 'card' AND c.created_at > now() - make_interval(days => $1))`, [WATCH.staleDays])).map((r) => Number(r.id)));
  const plan = upkeepPlan(items, titles, stale);
  const why: Record<string, number> = {};
  for (const r of plan.retire) {
    await q(`UPDATE watchlist SET status = 'retired', note = left(coalesce(note || ' · ', '') || $2, 400) WHERE id = $1`, [r.id, `retired: ${r.why}`]);
    why[r.why] = (why[r.why] ?? 0) + 1;
  }
  return { before: plan.before, after: plan.after, retired: plan.retire.length, why };
}

// ------------------------------------------------------------ ticker lookup

/** Cards on a stock, newest first: as the tracked ticker or anywhere in the card's ticker list. */
export async function cardsForSymbol(symbol: string, limit = 25): Promise<StoredCard[]> {
  return (await q(`SELECT ${CARD_COLS} FROM cards WHERE primary_ticker = $1 OR card->'tickers' @> jsonb_build_array(jsonb_build_object('symbol', $1::text)) ORDER BY created_at DESC LIMIT $2`, [symbol, limit])).map(toCard);
}

// ------------------------------------------------------------ your websites

export interface Site { id: number; url: string; label: string; kind: "ideas" | "rumors"; feedUrl: string | null; via: string | null; active: boolean; addedAt: string; checkedAt: string | null; status: string | null; detail: string | null }
export interface SiteArticle { url: string; siteId: number; title: string; published: string | null; seenAt: string; baseline: boolean; outcome: string | null }

const toSite = (r: Row): Site => ({ id: Number(r.id), url: String(r.url), label: String(r.label), kind: r.kind === "rumors" ? "rumors" : "ideas", feedUrl: (r.feed_url as string) ?? null, via: (r.via as string) ?? null, active: !!r.active, addedAt: iso(r.added_at)!, checkedAt: iso(r.checked_at), status: (r.status as string) ?? null, detail: (r.detail as string) ?? null });

export async function listSites(activeOnly = false): Promise<Site[]> {
  return (await q(`SELECT * FROM sites ${activeOnly ? "WHERE active" : ""} ORDER BY added_at`)).map(toSite);
}

export async function getSite(id: number): Promise<Site | null> {
  const r = (await q(`SELECT * FROM sites WHERE id = $1`, [id]))[0];
  return r ? toSite(r) : null;
}

export async function insertSite(s: { url: string; label: string; kind?: "ideas" | "rumors"; feedUrl: string | null; via: string; status: string; detail: string }): Promise<Site> {
  return toSite((await q(`INSERT INTO sites (url, label, kind, feed_url, via, checked_at, status, detail) VALUES ($1, $2, $3, $4, $5, now(), $6, $7) RETURNING *`, [s.url, s.label, s.kind ?? "ideas", s.feedUrl, s.via, s.status, s.detail]))[0]);
}

export async function setSiteKind(id: number, kind: "ideas" | "rumors"): Promise<void> {
  await q(`UPDATE sites SET kind = $2 WHERE id = $1`, [id, kind]);
}

export async function siteChecked(id: number, status: string, detail: string, feed?: { feedUrl: string | null; via: string }): Promise<void> {
  if (feed) await q(`UPDATE sites SET checked_at = now(), status = $2, detail = $3, feed_url = $4, via = $5 WHERE id = $1`, [id, status, detail.slice(0, 500), feed.feedUrl, feed.via]);
  else await q(`UPDATE sites SET checked_at = now(), status = $2, detail = $3 WHERE id = $1`, [id, status, detail.slice(0, 500)]);
}

export async function setSiteActive(id: number, active: boolean): Promise<void> {
  await q(`UPDATE sites SET active = $2 WHERE id = $1`, [id, active]);
}

/** Removing a site removes its reading list; cards already written from it stay. */
export async function deleteSite(id: number): Promise<void> {
  await q(`DELETE FROM site_articles WHERE site_id = $1`, [id]);
  await q(`DELETE FROM sites WHERE id = $1`, [id]);
}

/** Insert the articles not seen before; returns the new ones. */
export async function addSiteArticles(siteId: number, articles: Array<{ url: string; title: string; published: string | null }>, baseline: boolean): Promise<string[]> {
  if (!articles.length) return [];
  const known = new Set((await q(`SELECT url FROM site_articles WHERE url = ANY($1)`, [articles.map((a) => a.url)])).map((r) => String(r.url)));
  const fresh = articles.filter((a, i) => !known.has(a.url) && articles.findIndex((b) => b.url === a.url) === i);
  for (const a of fresh) await q(`INSERT INTO site_articles (url, site_id, title, published, baseline, outcome) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (url) DO NOTHING`, [a.url, siteId, a.title.slice(0, 300), a.published, baseline, baseline ? "already there when added" : null]);
  return fresh.map((a) => a.url);
}

/**
 * Sites followed for at least `days` days whose articles were read in that time and led to no idea (or rumor):
 * candidates for removal. `read` is how many of their articles were read.
 */
export async function quietSites(days: number): Promise<Array<{ id: number; label: string; read: number }>> {
  return (await q(
    `SELECT s.id, s.label, count(*) FILTER (WHERE a.outcome LIKE 'read%' OR a.outcome LIKE 'rumors:%') AS read,
            count(*) FILTER (WHERE (a.outcome LIKE 'read%' AND a.outcome NOT LIKE '%no tradeable idea' AND a.outcome NOT LIKE '%: 0 rumor(s)') OR (a.outcome LIKE 'rumors:%' AND a.outcome NOT LIKE 'rumors: 0 %')) AS ideas
     FROM sites s JOIN site_articles a ON a.site_id = s.id AND a.seen_at > now() - make_interval(days => $1) AND NOT a.baseline
     WHERE s.active AND s.added_at < now() - make_interval(days => $1) GROUP BY s.id, s.label
     HAVING count(*) FILTER (WHERE a.outcome LIKE 'read%' OR a.outcome LIKE 'rumors:%') > 0`, [days]))
    .filter((r) => Number(r.ideas) === 0).map((r) => ({ id: Number(r.id), label: String(r.label), read: Number(r.read) }));
}

export async function setArticleOutcome(urls: string[], outcome: string): Promise<void> {
  if (urls.length) await q(`UPDATE site_articles SET outcome = $2 WHERE url = ANY($1)`, [urls, outcome.slice(0, 300)]);
}

/** The latest articles per site (newest first), for Settings. */
export async function recentSiteArticles(perSite = 5): Promise<SiteArticle[]> {
  return (await q(`SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY site_id ORDER BY baseline, seen_at DESC, published DESC NULLS LAST) AS n FROM site_articles) x WHERE n <= $1 ORDER BY site_id, n`, [perSite]))
    .map((r) => ({ url: String(r.url), siteId: Number(r.site_id), title: String(r.title), published: iso(r.published), seenAt: iso(r.seen_at)!, baseline: !!r.baseline, outcome: (r.outcome as string) ?? null }));
}

/** The newest card per stock (as the tracked ticker), for linking tickers in AI replies to their card. */
export async function latestCardIds(symbols: string[]): Promise<Map<string, number>> {
  if (!symbols.length) return new Map();
  const rows = await q(`SELECT DISTINCT ON (primary_ticker) primary_ticker, id FROM cards WHERE primary_ticker = ANY($1) ORDER BY primary_ticker, created_at DESC`, [symbols]);
  return new Map(rows.map((r) => [String(r.primary_ticker), Number(r.id)]));
}

// ------------------------------------------------------------ live accounts and real fills (never paper)

export interface LiveAccount { id: number; name: string; broker: string | null; createdAt: string }
export interface Fill {
  id: number; accountId: number; cardId: number | null; symbol: string; side: "buy" | "sell" | "short" | "cover"; qty: number; price: number; fees: number;
  orderAt: string; filledAt: string; borrow: "easy" | "hard" | "not_shortable" | null; accountValue: number | null; note: string | null; recordedAt: string;
}

export async function liveAccounts(): Promise<LiveAccount[]> {
  return (await q(`SELECT id, name, broker, created_at FROM live_accounts ORDER BY id`)).map((r) => ({ id: Number(r.id), name: r.name, broker: r.broker ?? null, createdAt: iso(r.created_at)! }));
}

export async function addLiveAccount(name: string, broker: string | null): Promise<number> {
  const r = await q(`INSERT INTO live_accounts (name, broker) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET name = excluded.name RETURNING id`, [name, broker]);
  return Number(r[0].id);
}

export async function allFills(): Promise<Fill[]> {
  return (await q(`SELECT * FROM fills ORDER BY filled_at, id`)).map((r) => ({
    id: Number(r.id), accountId: Number(r.account_id), cardId: r.card_id === null ? null : Number(r.card_id), symbol: r.symbol, side: r.side, qty: Number(r.qty), price: Number(r.price), fees: Number(r.fees),
    orderAt: iso(r.order_at)!, filledAt: iso(r.filled_at)!, borrow: r.borrow ?? null, accountValue: r.account_value === null ? null : Number(r.account_value), note: r.note ?? null, recordedAt: iso(r.recorded_at)!,
  }));
}

export async function addFill(f: Omit<Fill, "id" | "recordedAt">): Promise<number> {
  const r = await q(`INSERT INTO fills (account_id, card_id, symbol, side, qty, price, fees, order_at, filled_at, borrow, account_value, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [f.accountId, f.cardId, f.symbol, f.side, f.qty, f.price, f.fees, f.orderAt, f.filledAt, f.borrow, f.accountValue, f.note]);
  return Number(r[0].id);
}

// ------------------------------------------------------------ frozen rules

export interface Freeze { id: number; versionId: number; frozenAt: string; note: string }

export async function freezes(): Promise<Freeze[]> {
  return (await q(`SELECT id, version_id, frozen_at, note FROM version_freezes ORDER BY id`)).map((r) => ({ id: Number(r.id), versionId: Number(r.version_id), frozenAt: iso(r.frozen_at)!, note: r.note }));
}

export async function addFreeze(versionId: number, note: string): Promise<void> {
  await q(`INSERT INTO version_freezes (version_id, note) VALUES ($1, $2)`, [versionId, note]);
}
