/**
 * Gap fade: on the list vs not on the list (Vadim, 30 Dec 2026). Does being on Stocktwits' trending ten make a gapped
 * stock more likely to fade than a stock that gapped the same way but was not on it? Paper only, forward only (no
 * backfill), no cards, never scored. Separate from the 9:29 fade and the join study, which are unchanged.
 *
 * Each trading day at 9:29 AM ET, every US common stock or ADR (no ETFs, funds, warrants, units, rights, preferreds or
 * notes) whose pre-market price is 5% or more above or below the split-adjusted last close, priced $5 to under $15,
 * with an average dollar volume of $5M or more over the last 20 sessions, goes into one of two groups fixed then and
 * never changed: ON THE LIST (in the trending ten at the last reading before 9:29, with its rank) or NOT ON THE LIST.
 * Gap up: short; gap down: long; in at the official 9:30 open, out at the official 4:00 close, no stop or target.
 * A day with no list reading in the 10 minutes before the scan is logged "no reading" and left out of the results.
 *
 * The rules are frozen from the first day logged (GAP_FADE.version). A rule that must change starts a new log
 * (a new version, shown apart), and the old one is kept.
 */
import type { MarketData, MinuteBar, NewsItem } from "../alpaca";
import { query as q } from "../db";
import { addDays, etToIso, toEt } from "../time";
import type { DtItem, DtSnap } from "./daytrade";

export const GAP_FADE = {
  version: 1,
  name: "Gap fade: on the list vs not on the list",
  /** The scan: 9:29 AM ET. */
  scanMin: 9 * 60 + 29,
  /** The morning's candidate list is built from 7:30 AM ET. */
  prepFromMin: 7 * 60 + 30,
  /** A job that starts from 9:24 waits for 9:29:00 and scans. */
  waitFromMin: 9 * 60 + 24,
  /** Quotes at 9:30 and the pre-market volume are read once the whole market's data is 15 minutes old. */
  fillFromMin: 9 * 60 + 47,
  settleFromMin: 16 * 60 + 20,
  minGapPct: 5,
  minPrice: 5,
  maxPrice: 15,
  minAdvUsd: 5_000_000,
  advSessions: 20,
  /** The list reading used must be from the 10 minutes before the scan. */
  listFreshMin: 10,
  /** "Too early to judge" until the on-the-list group has this many trades. */
  judgeAt: 50,
} as const;

/** The rules as frozen, word for word (shown on the page; a change is a new version and a new log). */
export const GAP_FADE_RULES = [
  "Each trading day at 9:29 AM ET: US common stocks and ADRs listed on NYSE, Nasdaq, NYSE American, NYSE Arca or Cboe BZX; no ETFs, funds, warrants, units, rights, preferreds or notes (by the listed name).",
  "Pre-market price at 9:29 (the 9:29 fade's rule: the latest IEX trade today, else the whole market's latest pre-market minute bar) 5% or more above or below the last close; the last close split-adjusted (whole-market daily bars).",
  "Pre-market price from $5 to under $15. Average dollar volume (close × volume) over the last 20 sessions of $5M or more; a stock with fewer than 20 sessions is left out.",
  "Two groups, fixed at 9:29 and never changed: ON THE LIST, in the trending ten at the last reading before 9:29 (rank stored, and whether in the top five); NOT ON THE LIST, every other stock that passes, flagged if it was on the list earlier that morning.",
  "No list reading in the 10 minutes before 9:29: the day is logged \"no reading\" and left out of the results.",
  "Gap up: short. Gap down: long. In at the official 9:30 open, out at the official 4:00 close (the whole market's daily bar). No stop, no target.",
  "Best and worst after entry: the whole market's minute highs and lows from 9:30 to the close. Bid and ask: the last whole-market quote at or before 9:30:00 (IEX's, labelled \"IEX only\", when there is none). Pre-market dollar volume: the whole market's minute bars from 4:00 to 9:29 AM, volume × VWAP.",
  "Borrow fee and shares available: \"not available\" (no feed the scout has gives them; the broker's shortable and hard-to-borrow flag is stored with its source and time). News: any headline tagged with the stock since the last close, up to 9:29.",
  "A missing field stays blank with the reason. Forward only: no earlier day is filled in.",
] as const;

export type Group = "on" | "off";
export interface UniverseRow { symbol: string; name: string | null; exchange: string | null; lastClose: number; closeDate: string; adv20: number }
export interface Candidate extends UniverseRow { premarket: number; premarketSource: "IEX trade" | "SIP minute bar"; premarketAt: string; gapPct: number; direction: "short" | "long" }
export interface Placed extends Candidate { group: Group; rank: number | null; topFive: boolean | null; earlierOnList: boolean | null; earlierSeenAt: string | null }

export interface GapRow {
  tradeDate: string; symbol: string; rulesVersion: number; group: Group; rank: number | null; topFive: boolean | null; earlierOnList: boolean | null; earlierSeenAt: string | null;
  name: string | null; exchange: string | null; direction: "short" | "long"; lastClose: number; closeDate: string | null; premarket: number; premarketSource: string | null; premarketAt: string | null;
  gapPct: number; adv20: number | null; open: number | null; close: number | null; retPct: number | null; best: number | null; worst: number | null; premarketDollarVol: number | null;
  bid: number | null; ask: number | null; spreadPct: number | null; quoteSource: string | null; quoteAt: string | null;
  borrowFee: string | null; borrowShares: string | null; borrowSource: string | null; borrowAt: string | null; borrowFlag: string | null;
  news: boolean | null; newsHeadline: string | null; newsUrl: string | null; newsAt: string | null; blanks: Record<string, string>;
}
export interface GapDay { tradeDate: string; rulesVersion: number; status: string; scannedAt: string | null; readingAt: string | null; listSymbols: string | null; universe: number | null; priced: number | null; onList: number | null; offList: number | null; note: string | null }

const EXCHANGES = new Set(["NYSE", "NASDAQ", "AMEX", "ARCA", "BATS"]);
const NOT_COMMON = /\b(warrants?|units|rights|preferred|pfd|notes|debentures?|subordinated)\b|\bunit,|%/i;

/** Pure: a US common stock or ADR by its listing (exchange and listed name); funds, warrants, units, rights, preferreds and notes are not. */
export function isCommonListing(name: string | null | undefined, exchange: string | null | undefined, symbol: string, isFund: (n: string) => boolean): boolean {
  if (!name?.trim() || !exchange || !EXCHANGES.has(exchange.toUpperCase())) return false;
  if (/\.(WS|W|U|R|RT|WT)$|\.PR?[A-Z]?$|\$/.test(symbol)) return false;
  return !isFund(name) && !NOT_COMMON.test(name);
}

/** Pure: from daily bars (split-adjusted, sessions before `today`), each symbol's last close and its average dollar volume over the last 20 sessions; fewer than 20 sessions, left out. */
export function universeFrom(bars: Array<{ symbol: string; date: string; c: number; v: number }>, today: string, sessions = GAP_FADE.advSessions): Map<string, { lastClose: number; closeDate: string; adv20: number }> {
  const by = new Map<string, Array<{ date: string; c: number; v: number }>>();
  for (const b of bars) if (b.date < today && b.c > 0) (by.get(b.symbol) ?? by.set(b.symbol, []).get(b.symbol)!).push(b);
  const out = new Map<string, { lastClose: number; closeDate: string; adv20: number }>();
  for (const [s, rows] of by) {
    const last = rows.sort((a, b) => a.date.localeCompare(b.date)).slice(-sessions);
    if (last.length < sessions) continue;
    out.set(s, { lastClose: last.at(-1)!.c, closeDate: last.at(-1)!.date, adv20: last.reduce((a, b) => a + b.c * b.v, 0) / sessions });
  }
  return out;
}

/** Pure: the 9:29 fade's pre-market price: the latest IEX trade today, else the whole market's latest pre-market minute bar today. */
export function premarketOf(trade: { p: number; t: string } | undefined, sipBars: Array<{ t: string; c: number }> | undefined, today: string): { price: number; source: "IEX trade" | "SIP minute bar"; at: string } | null {
  if (trade && trade.p > 0 && toEt(new Date(trade.t)).date === today) return { price: trade.p, source: "IEX trade", at: trade.t };
  const b = (sipBars ?? []).filter((x) => x.c > 0 && toEt(new Date(x.t)).date === today).sort((a, c) => a.t.localeCompare(c.t)).at(-1);
  return b ? { price: b.c, source: "SIP minute bar", at: b.t } : null;
}

/** Pure: the stocks that pass at 9:29: a gap of 5% or more either way, a pre-market price from $5 to under $15. */
export function gapCandidates(universe: UniverseRow[], pre: Map<string, { price: number; source: "IEX trade" | "SIP minute bar"; at: string }>): Candidate[] {
  return universe.flatMap((u) => {
    const p = pre.get(u.symbol);
    if (!p || !(u.lastClose > 0)) return [];
    const gapPct = (p.price / u.lastClose - 1) * 100;
    if (Math.abs(gapPct) < GAP_FADE.minGapPct || p.price < GAP_FADE.minPrice || p.price >= GAP_FADE.maxPrice) return [];
    return [{ ...u, premarket: p.price, premarketSource: p.source, premarketAt: p.at, gapPct, direction: gapPct > 0 ? "short" as const : "long" as const }];
  });
}

/**
 * Pure: the two groups. `reading` is the last list reading before the scan; `earlier` every reading that morning before
 * it. On the list: in the reading's ten (rank, top five). Not on the list: every other candidate, flagged when it was
 * in an earlier reading that morning (with when it was first seen).
 */
export function placeGroups(cands: Candidate[], reading: DtSnap, earlier: DtSnap[]): Placed[] {
  const onList = new Map(reading.items.map((i: DtItem) => [i.symbol.toUpperCase(), i.rank]));
  const firstSeen = new Map<string, string>();
  for (const s of [...earlier].sort((a, b) => a.takenAt.localeCompare(b.takenAt))) for (const i of s.items) if (!firstSeen.has(i.symbol.toUpperCase())) firstSeen.set(i.symbol.toUpperCase(), s.takenAt);
  return cands.map((c) => {
    const rank = onList.get(c.symbol.toUpperCase()) ?? null;
    if (rank !== null) return { ...c, group: "on" as const, rank, topFive: rank <= 5, earlierOnList: null, earlierSeenAt: null };
    const seen = firstSeen.get(c.symbol.toUpperCase()) ?? null;
    return { ...c, group: "off" as const, rank: null, topFive: null, earlierOnList: seen !== null, earlierSeenAt: seen };
  });
}

/** Pure: the last reading at or before the scan, if it is from the 10 minutes before it. */
export function readingFor(snaps: DtSnap[], scanAt: Date): DtSnap | null {
  const last = snaps.filter((s) => Date.parse(s.takenAt) <= scanAt.getTime()).sort((a, b) => a.takenAt.localeCompare(b.takenAt)).at(-1);
  return last && scanAt.getTime() - Date.parse(last.takenAt) <= GAP_FADE.listFreshMin * 60000 ? last : null;
}

/** Pure: the spread as a % of the midpoint; null when there is no real bid and ask. */
export const spreadPct = (bid: number | null, ask: number | null): number | null => (bid && ask && bid > 0 && ask >= bid ? ((ask - bid) / ((ask + bid) / 2)) * 100 : null);

/** Pure: pre-market dollar volume from 4:00 to 9:29 AM ET: volume × VWAP (the close when a bar has no VWAP). */
export function premarketDollars(bars: Array<MinuteBar & { vw?: number }>, open930: Date): number {
  return bars.filter((b) => Date.parse(b.t) < open930.getTime()).reduce((a, b) => a + b.v * (b.vw && b.vw > 0 ? b.vw : b.c), 0);
}

const signed = (dir: "short" | "long", open: number, px: number) => (dir === "long" ? 1 : -1) * (px / open - 1) * 100;
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Pure: best and worst after entry, signed, over minute highs and lows. */
export function rangeAfter(dir: "short" | "long", entry: number, bars: Array<{ h: number; l: number }>): { best: number; worst: number } | null {
  if (!bars.length) return null;
  const a = signed(dir, entry, Math.max(...bars.map((b) => b.h))), b = signed(dir, entry, Math.min(...bars.map((x) => x.l)));
  return { best: r2(Math.max(a, b)), worst: r2(Math.min(a, b)) };
}

// ------------------------------------------------------------ results

export interface SideStat { n: number; mean: number | null; right: number | null }
export interface GroupStats {
  trades: number; days: number; mean: number | null; median: number | null; right: number | null; meanWithoutBest3: number | null; meanByDay: number | null;
  afterCosts: number | null; afterCostsN: number; noSpread: number; shorts: SideStat; longs: SideStat; news: SideStat; noNews: SideStat;
}
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const side = (rs: GapRow[]): SideStat => { const x = rs.map((r) => r.retPct!); return { n: x.length, mean: avg(x), right: x.length ? x.filter((v) => v > 0).length / x.length : null }; };

/** Pure: one group's results over its settled trades. */
export function groupStats(rows: GapRow[]): GroupStats {
  const s = rows.filter((r) => r.retPct !== null);
  const x = s.map((r) => r.retPct!);
  const sorted = [...x].sort((a, b) => a - b);
  const median = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;
  const byDay = new Map<string, number[]>();
  for (const r of s) (byDay.get(r.tradeDate) ?? byDay.set(r.tradeDate, []).get(r.tradeDate)!).push(r.retPct!);
  const costed = s.filter((r) => r.spreadPct !== null);
  return {
    trades: s.length, days: byDay.size, mean: avg(x), median, right: x.length ? x.filter((v) => v > 0).length / x.length : null,
    meanWithoutBest3: x.length > 3 ? avg(sorted.slice(0, -3)) : null, meanByDay: avg([...byDay.values()].map((d) => avg(d)!)),
    afterCosts: avg(costed.map((r) => r.retPct! - r.spreadPct!)), afterCostsN: costed.length, noSpread: s.length - costed.length,
    shorts: side(s.filter((r) => r.direction === "short")), longs: side(s.filter((r) => r.direction === "long")),
    news: side(s.filter((r) => r.news === true)), noNews: side(s.filter((r) => r.news === false)),
  };
}

/** Pure: both groups for one rules version, from the days logged "ok" only; and whether it is too early to judge. */
export function gapResults(rows: GapRow[], days: GapDay[], version: number = GAP_FADE.version): { on: GroupStats; off: GroupStats; early: boolean } {
  const ok = new Set(days.filter((d) => d.status === "ok" && d.rulesVersion === version).map((d) => d.tradeDate));
  const mine = rows.filter((r) => r.rulesVersion === version && ok.has(r.tradeDate));
  const on = groupStats(mine.filter((r) => r.group === "on"));
  return { on, off: groupStats(mine.filter((r) => r.group === "off")), early: on.trades < GAP_FADE.judgeAt };
}

// ------------------------------------------------------------ storage

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const day = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
const toRow = (r: Record<string, unknown>): GapRow => ({
  tradeDate: day(r.trade_date), symbol: String(r.symbol), rulesVersion: Number(r.rules_version), group: r.grp as Group, rank: num(r.rank), topFive: (r.top_five as boolean) ?? null,
  earlierOnList: (r.earlier_on_list as boolean) ?? null, earlierSeenAt: iso(r.earlier_seen_at), name: (r.name as string) ?? null, exchange: (r.exchange as string) ?? null,
  direction: r.direction as "short" | "long", lastClose: Number(r.last_close), closeDate: r.close_date ? day(r.close_date) : null, premarket: Number(r.premarket_price),
  premarketSource: (r.premarket_source as string) ?? null, premarketAt: iso(r.premarket_at), gapPct: Number(r.gap_pct), adv20: num(r.adv20), open: num(r.open_price), close: num(r.close_price),
  retPct: num(r.ret_pct), best: num(r.best_pct), worst: num(r.worst_pct), premarketDollarVol: num(r.premarket_dollar_vol), bid: num(r.bid), ask: num(r.ask), spreadPct: num(r.spread_pct),
  quoteSource: (r.quote_source as string) ?? null, quoteAt: iso(r.quote_at), borrowFee: (r.borrow_fee as string) ?? null, borrowShares: (r.borrow_shares as string) ?? null,
  borrowSource: (r.borrow_source as string) ?? null, borrowAt: iso(r.borrow_at), borrowFlag: (r.borrow_flag as string) ?? null, news: (r.news as boolean) ?? null,
  newsHeadline: (r.news_headline as string) ?? null, newsUrl: (r.news_url as string) ?? null, newsAt: iso(r.news_at), blanks: (r.blanks as Record<string, string>) ?? {},
});
const toDay = (r: Record<string, unknown>): GapDay => ({
  tradeDate: day(r.trade_date), rulesVersion: Number(r.rules_version), status: String(r.status), scannedAt: iso(r.scanned_at), readingAt: iso(r.reading_at), listSymbols: (r.list_symbols as string) ?? null,
  universe: num(r.universe), priced: num(r.priced), onList: num(r.on_list), offList: num(r.off_list), note: (r.note as string) ?? null,
});

export async function gapRows(days = 400): Promise<GapRow[]> {
  return (await q(`SELECT * FROM gapfade_trades WHERE trade_date > now() - make_interval(days => $1) ORDER BY trade_date DESC, grp, gap_pct DESC`, [days])).map(toRow);
}
export async function gapDays(days = 400): Promise<GapDay[]> {
  return (await q(`SELECT * FROM gapfade_days WHERE trade_date > now() - make_interval(days => $1) ORDER BY trade_date DESC`, [days])).map(toDay);
}
async function blank(date: string, symbol: string, field: string, reason: string) {
  await q(`UPDATE gapfade_trades SET blanks = blanks || jsonb_build_object($3::text, $4::text) WHERE trade_date = $1 AND symbol = $2`, [date, symbol, field, reason]);
}

// ------------------------------------------------------------ the job

export interface GapDeps { data: MarketData | null; now?: Date; clock?: () => number; snaps?: (hours: number) => Promise<DtSnap[]>; sleep?: (ms: number) => Promise<void>; isFund?: (n: string) => boolean; borrow?: (symbols: string[]) => Promise<Map<string, { reading: string; detail: string } | null>> }

/** Build the morning's candidate list: US common stocks and ADRs with 20 sessions of $5M+ average dollar volume. */
export async function buildUniverse(data: MarketData, today: string, isFund: (n: string) => boolean): Promise<number> {
  if (!data.listAssets) throw new Error("no asset list (Alpaca keys)");
  const assets = (await data.listAssets()).filter((a) => isCommonListing(a.name, a.exchange, a.symbol, isFund));
  const bars = await data.getDailyBars(assets.map((a) => a.symbol), addDays(today, -45), addDays(today, -1), { feed: "sip", adjustment: "split" });
  const u = universeFrom(bars, today);
  const rows = assets.flatMap((a) => { const x = u.get(a.symbol); return x && x.adv20 >= GAP_FADE.minAdvUsd ? [{ symbol: a.symbol, name: a.name, exchange: a.exchange, last_close: x.lastClose, close_date: x.closeDate, adv20: Math.round(x.adv20) }] : []; });
  await q(`DELETE FROM gapfade_universe WHERE day = $1 OR day < $2`, [today, addDays(today, -10)]);
  for (let i = 0; i < rows.length; i += 1000) {
    await q(`INSERT INTO gapfade_universe (day, symbol, name, exchange, last_close, close_date, adv20) SELECT $1::date, x.symbol, x.name, x.exchange, x.last_close, x.close_date, x.adv20 FROM jsonb_to_recordset($2::jsonb) AS x(symbol text, name text, exchange text, last_close numeric, close_date date, adv20 numeric) ON CONFLICT DO NOTHING`, [today, JSON.stringify(rows.slice(i, i + 1000))]);
  }
  return rows.length;
}

async function universeOf(today: string): Promise<UniverseRow[]> {
  return (await q(`SELECT * FROM gapfade_universe WHERE day = $1`, [today])).map((r) => ({ symbol: String(r.symbol), name: (r.name as string) ?? null, exchange: (r.exchange as string) ?? null, lastClose: Number(r.last_close), closeDate: day(r.close_date), adv20: Number(r.adv20) }));
}

/** The 9:29 scan: price every candidate, keep those that pass, fix the two groups. Returns the day's line. */
export async function scanGaps(data: MarketData, today: string, scanAt: Date, snaps: DtSnap[]): Promise<string> {
  const universe = await universeOf(today);
  const syms = universe.map((u) => u.symbol);
  const trades = data.getLatestTrades ? await data.getLatestTrades(syms, "iex") : {};
  const need = syms.filter((s) => !trades[s] || toEt(new Date(trades[s].t)).date !== today);
  const sip = need.length && data.getMinuteBarsMany ? await data.getMinuteBarsMany(need, new Date(etToIso(today, "04:00")), scanAt, "sip") : {};
  const pre = new Map<string, { price: number; source: "IEX trade" | "SIP minute bar"; at: string }>();
  for (const s of syms) { const p = premarketOf(trades[s], sip[s], today); if (p) pre.set(s, p); }
  const reading = readingFor(snaps, scanAt);
  const base = { universe: universe.length, priced: pre.size };
  if (!reading) {
    await q(`INSERT INTO gapfade_days (trade_date, rules_version, status, scanned_at, universe, priced, note) VALUES ($1,$2,'no reading',$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [today, GAP_FADE.version, scanAt.toISOString(), base.universe, base.priced, `no trending-list reading in the ${GAP_FADE.listFreshMin} minutes before 9:29`]);
    return `gap fade: no list reading in the ${GAP_FADE.listFreshMin} minutes before 9:29; day logged "no reading"`;
  }
  const morning = snaps.filter((s) => toEt(new Date(s.takenAt)).date === today && Date.parse(s.takenAt) < Date.parse(reading.takenAt));
  const placed = placeGroups(gapCandidates(universe, pre), reading, morning);
  const ins = await q(`INSERT INTO gapfade_days (trade_date, rules_version, status, scanned_at, reading_at, list_symbols, universe, priced, on_list, off_list) VALUES ($1,$2,'ok',$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING trade_date`,
    [today, GAP_FADE.version, scanAt.toISOString(), reading.takenAt, reading.items.map((i) => `${i.rank}:${i.symbol}`).join(" "), base.universe, base.priced, placed.filter((p) => p.group === "on").length, placed.filter((p) => p.group === "off").length]);
  if (!ins.length) return "gap fade: today already logged";
  for (const p of placed) {
    await q(`INSERT INTO gapfade_trades (trade_date, symbol, rules_version, grp, rank, top_five, earlier_on_list, earlier_seen_at, name, exchange, direction, last_close, close_date, premarket_price, premarket_source, premarket_at, gap_pct, adv20)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT DO NOTHING`,
      [today, p.symbol, GAP_FADE.version, p.group, p.rank, p.topFive, p.earlierOnList, p.earlierSeenAt, p.name, p.exchange, p.direction, p.lastClose, p.closeDate, p.premarket, p.premarketSource, p.premarketAt, r2(p.gapPct), p.adv20]);
  }
  const on = placed.filter((p) => p.group === "on");
  return `gap fade: ${universe.length} candidates, ${pre.size} priced; on the list ${on.length}${on.length ? ` (${on.map((p) => p.symbol).join(", ")})` : ""}, not on the list ${placed.length - on.length}`;
}

/** After the scan: news since the last close up to 9:29, and for shorts the borrow reading (fee and shares: not available). */
async function addNewsAndBorrow(data: MarketData, today: string, deps: GapDeps): Promise<void> {
  const d = (await q(`SELECT scanned_at FROM gapfade_days WHERE trade_date = $1`, [today]))[0];
  if (!d) return;
  const scanAt = new Date(d.scanned_at as string);
  const rows = (await q(`SELECT * FROM gapfade_trades WHERE trade_date = $1`, [today])).map(toRow);
  const noNews = rows.filter((r) => r.news === null && !r.blanks.news);
  if (noNews.length) {
    const closeAt = (r: GapRow) => new Date(etToIso(r.closeDate ?? addDays(today, -1), "16:00"));
    const from = new Date(Math.min(...noNews.map((r) => closeAt(r).getTime())));
    for (let i = 0; i < noNews.length; i += 20) {
      const chunk = noNews.slice(i, i + 20);
      const items: NewsItem[] | null = await data.getNews(chunk.map((r) => r.symbol), from, scanAt, 500).catch(() => null);
      for (const r of chunk) {
        if (!items) { await blank(today, r.symbol, "news", "the news feed (Alpaca) did not answer"); continue; }
        const mine = items.filter((n) => n.symbols.map((s) => s.toUpperCase()).includes(r.symbol.toUpperCase()) && Date.parse(n.ts) >= closeAt(r).getTime() && Date.parse(n.ts) <= scanAt.getTime()).sort((a, b) => b.ts.localeCompare(a.ts));
        await q(`UPDATE gapfade_trades SET news = $3, news_headline = $4, news_url = $5, news_at = $6 WHERE trade_date = $1 AND symbol = $2`, [today, r.symbol, mine.length > 0, mine[0]?.headline ?? null, mine[0]?.url || null, mine[0]?.ts ?? null]);
      }
    }
  }
  const shorts = rows.filter((r) => r.direction === "short" && r.borrowAt === null);
  if (shorts.length) {
    const readings = deps.borrow ? await deps.borrow(shorts.map((r) => r.symbol)).catch(() => null) : null;
    const at = new Date().toISOString();
    for (const r of shorts) {
      const b = readings?.get(r.symbol) ?? null;
      await q(`UPDATE gapfade_trades SET borrow_fee = 'not available', borrow_shares = 'not available', borrow_source = $3, borrow_at = $4, borrow_flag = $5 WHERE trade_date = $1 AND symbol = $2`,
        [today, r.symbol, "no source: no feed the scout has gives borrow fees or shares available (Alpaca and Schwab give only shortable / hard-to-borrow flags)", at, b ? `${b.reading} (${b.detail})` : null]);
      if (!b) await blank(today, r.symbol, "borrow_flag", readings ? "neither Schwab nor Alpaca said whether it is shortable" : "the borrow check did not answer");
    }
  }
}

/** Quotes at 9:30 and the pre-market dollar volume, once the whole market's data is 15 minutes old. */
async function addQuotesAndVolume(data: MarketData, date: string, deadline: number, clock: () => number = Date.now): Promise<number> {
  const rows = (await q(`SELECT * FROM gapfade_trades WHERE trade_date = $1 AND ((quote_at IS NULL AND (blanks->>'quote') IS NULL) OR (premarket_dollar_vol IS NULL AND (blanks->>'premarket_dollar_vol') IS NULL))`, [date])).map(toRow);
  if (!rows.length) return 0;
  const open930 = new Date(etToIso(date, "09:30"));
  const needVol = rows.filter((r) => r.premarketDollarVol === null && !r.blanks.premarket_dollar_vol);
  if (needVol.length && data.getMinuteBarsMany) {
    const bars = await data.getMinuteBarsMany(needVol.map((r) => r.symbol), new Date(etToIso(date, "04:00")), open930, "sip").catch(() => null);
    for (const r of needVol) {
      if (!bars) continue;
      await q(`UPDATE gapfade_trades SET premarket_dollar_vol = $3 WHERE trade_date = $1 AND symbol = $2`, [date, r.symbol, Math.round(premarketDollars(bars[r.symbol] ?? [], open930))]);
    }
  }
  let n = 0;
  for (const r of rows.filter((x) => x.quoteAt === null && !x.blanks.quote)) {
    if (clock() > deadline || !data.getQuoteOn) break;
    const sip = await data.getQuoteOn(r.symbol, open930, "sip").catch(() => undefined);
    const iex = sip ? null : await data.getQuoteOn(r.symbol, open930, "iex").catch(() => undefined);
    const qt = sip ?? iex ?? null;
    if (qt) {
      await q(`UPDATE gapfade_trades SET bid = $3, ask = $4, spread_pct = $5, quote_source = $6, quote_at = $7 WHERE trade_date = $1 AND symbol = $2`, [date, r.symbol, qt.bid, qt.ask, spreadPct(qt.bid, qt.ask) === null ? null : Math.round(spreadPct(qt.bid, qt.ask)! * 1000) / 1000, sip ? "SIP" : "IEX only", qt.t]);
      n++;
    } else if (sip !== undefined && iex !== undefined) await blank(date, r.symbol, "quote", "no bid and ask in the minute before 9:30 on the whole market or IEX");
  }
  return n;
}

/** Settle every unsettled day whose close is in: the official open and close, best and worst over the whole market's minutes. */
async function settle(data: MarketData, today: string, afterClose: boolean, deadline: number, clock: () => number = Date.now): Promise<number> {
  const open = (await q(`SELECT * FROM gapfade_trades WHERE ret_pct IS NULL AND (blanks->>'result') IS NULL AND (trade_date < $1 OR $2::boolean) ORDER BY trade_date`, [today, afterClose])).map(toRow);
  let n = 0;
  for (const date of [...new Set(open.map((r) => r.tradeDate))]) {
    if (clock() > deadline) break;
    await addQuotesAndVolume(data, date, deadline, clock);
    const rows = open.filter((r) => r.tradeDate === date);
    const bars = await data.getDailyBars(rows.map((r) => r.symbol), date, date, { feed: "sip", adjustment: "raw" }).catch(() => null);
    if (!bars) continue;
    const cal = await data.getCalendar(date, date).catch(() => []);
    const from = new Date(etToIso(date, cal[0]?.open ?? "09:30")), to = new Date(etToIso(date, cal[0]?.close ?? "16:00"));
    const mins = data.getMinuteBarsMany ? await data.getMinuteBarsMany(rows.map((r) => r.symbol), from, to, "sip").catch(() => null) : null;
    for (const r of rows) {
      const b = bars.find((x) => x.symbol === r.symbol && x.date === date);
      if (b && b.o > 0 && b.c > 0) {
        const range = rangeAfter(r.direction, b.o, (mins?.[r.symbol] ?? []).filter((m) => Date.parse(m.t) >= from.getTime() && Date.parse(m.t) < to.getTime() && m.c > 0));
        await q(`UPDATE gapfade_trades SET open_price = $3, close_price = $4, ret_pct = $5, best_pct = $6, worst_pct = $7 WHERE trade_date = $1 AND symbol = $2`, [date, r.symbol, b.o, b.c, r2(signed(r.direction, b.o, b.c)), range?.best ?? null, range?.worst ?? null]);
        if (!range) await blank(date, r.symbol, "best_worst", mins ? "no whole-market minute bars in the session" : "the minute bars (Alpaca) did not answer");
        n++;
      } else if (date < today) await blank(date, r.symbol, "result", "no whole-market daily bar that day (halted or no trades)");
    }
  }
  return n;
}

/**
 * The job (every few minutes): build the candidate list in the morning, wait for 9:29:00 and scan, add news and borrow
 * after the scan, quotes at 9:30 and pre-market volume after 9:47, settle after 4:20 PM. A day whose 9:29 scan did not
 * run is logged "missed".
 */
export async function runGapFade(deps: GapDeps): Promise<string> {
  const data = deps.data;
  if (!data) return "gap fade: waiting for market data (Alpaca keys)";
  const now = deps.now ?? new Date();
  const clock = deps.clock ?? Date.now;
  const et = toEt(now);
  const today = et.date;
  // The job's time limit is 5 minutes; a 9:25 start sleeps to 9:29:00, so later steps go to the next run when short of time.
  const deadline = clock() + 270_000;
  const store = await import("./store");
  const out: string[] = [];
  const session = et.weekday >= 1 && et.weekday <= 5 ? (await data.getCalendar(today, today).catch(() => [])).find((s) => s.date === today) : undefined;
  if (session) {
    const logged = (await q(`SELECT 1 FROM gapfade_days WHERE trade_date = $1`, [today])).length > 0;
    const built = Number((await q(`SELECT count(*) AS n FROM gapfade_universe WHERE day = $1`, [today]))[0]?.n ?? 0);
    if (!logged && !built && et.minutes >= GAP_FADE.prepFromMin && et.minutes < GAP_FADE.scanMin && (await store.tryLock(`lock:gapfade:build:${today}`, 8))) {
      const isFund = deps.isFund ?? (await import("./funds")).isFund;
      out.push(`candidates: ${await buildUniverse(data, today, isFund)}`);
    }
    if (!logged && et.minutes >= GAP_FADE.waitFromMin && et.minutes <= GAP_FADE.scanMin && (await store.tryLock(`lock:gapfade:scan:${today}`, 10))) {
      const scanAt = new Date(etToIso(today, "09:29"));
      const wait = scanAt.getTime() - now.getTime();
      if (wait > 0) await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(wait);
      const at = new Date(Math.max(clock(), scanAt.getTime()));
      if (toEt(at).minutes === GAP_FADE.scanMin) {
        if (!(await universeOf(today)).length) {
          await q(`INSERT INTO gapfade_days (trade_date, rules_version, status, scanned_at, note) VALUES ($1,$2,'missed',$3,$4) ON CONFLICT DO NOTHING`, [today, GAP_FADE.version, at.toISOString(), "the morning's candidate list was not built"]);
          out.push("missed: no candidate list");
        } else out.push(await scanGaps(data, today, at, await (deps.snaps ?? (await import("./daytrade")).daytradeSnaps)(14)));
      }
    }
    // From 9:35, so a scan still running when the 9:30 run starts is not logged "missed" under it.
    if (!logged && et.minutes >= GAP_FADE.scanMin + 6 && (await q(`SELECT 1 FROM gapfade_days WHERE trade_date = $1`, [today])).length === 0) {
      await q(`INSERT INTO gapfade_days (trade_date, rules_version, status, note) VALUES ($1,$2,'missed',$3) ON CONFLICT DO NOTHING`, [today, GAP_FADE.version, "the 9:29 scan did not run"]);
      out.push("missed: the 9:29 scan did not run");
    }
    if (et.minutes >= GAP_FADE.scanMin && clock() < deadline) {
      const { borrowReadings } = await import("./price-sanity");
      await addNewsAndBorrow(data, today, { ...deps, borrow: deps.borrow ?? ((s) => borrowReadings(data, s)) });
    }
    if (et.minutes >= GAP_FADE.fillFromMin && clock() < deadline) { const n = await addQuotesAndVolume(data, today, deadline, clock); if (n) out.push(`${n} quotes at 9:30`); }
  }
  const settled = await settle(data, today, !!session && et.minutes >= GAP_FADE.settleFromMin, deadline, clock);
  if (settled) out.push(`${settled} settled`);
  return `gap fade: ${out.join(" · ") || "nothing to do"}`;
}
