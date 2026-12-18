/**
 * Daytrade: Stocktwits' trending ten, read every five minutes and kept, so the tab can show the list as it stands,
 * how each name moved up or down it, when it joined today and what the stock has done since. No AI, no cards.
 */
import type { MarketData } from "../alpaca";
import { query as q } from "../db";
import { getJson } from "../http";
import { ST_HOST, ST_UA, type StTrending } from "../sources/stocktwits";
import { toEt } from "../time";
import { listingOf } from "./company-match";
import * as store from "./store";

export const DAYTRADE = { size: 10, everyMin: 5, keepDays: 14 };

export interface DtItem { rank: number; symbol: string; name: string | null; exchange: string | null; watchers: number | null; score: number | null; summary: string | null; price: number | null; prevClose: number | null }
export interface DtSnap { id: number; takenAt: string; items: DtItem[] }
/** A name on the list now, with its history today. `rankBefore` is its place in the reading before this one (null: it was not on it). */
export interface DtRow extends DtItem { rankBefore: number | null; firstSeen: string; firstPrice: number | null; firstPrev: number | null; bestRank: number; reads: number }
/** A name that was on today's list and is not on it now. */
export interface DtGone { symbol: string; name: string | null; exchange: string | null; firstSeen: string; lastSeen: string; firstPrice: number | null; firstPrev: number | null; bestRank: number; reads: number }
export interface DtBoard { latest: DtSnap | null; readsToday: number; rows: DtRow[]; gone: DtGone[] }

/** Pure: the board from the kept readings: the latest list, and for each name its history on the latest reading's New York day. */
export function daytradeBoard(snaps: DtSnap[]): DtBoard {
  const sorted = [...snaps].sort((a, b) => a.takenAt.localeCompare(b.takenAt));
  const latest = sorted[sorted.length - 1] ?? null;
  if (!latest) return { latest: null, readsToday: 0, rows: [], gone: [] };
  const day = toEt(new Date(latest.takenAt)).date;
  const today = sorted.filter((s) => toEt(new Date(s.takenAt)).date === day);
  const before = sorted[sorted.length - 2] ?? null;
  const seen = new Map<string, { first: DtSnap; firstItem: DtItem; last: DtSnap; lastItem: DtItem; best: number; reads: number; firstPrice: number | null; firstPrev: number | null }>();
  for (const s of today) for (const i of s.items) {
    if (listingOf(i.symbol, i.exchange).kind === "crypto" && !/tokeni[sz]ed/i.test(i.name ?? "")) continue; // crypto is not shown (a tokenized stock is)
    const h = seen.get(i.symbol);
    if (!h) seen.set(i.symbol, { first: s, firstItem: i, last: s, lastItem: i, best: i.rank, reads: 1, firstPrice: i.price, firstPrev: i.prevClose });
    // The first reading may have had no price (before the first trade of the day): the first one with a price stands in.
    else { h.last = s; h.lastItem = i; h.best = Math.min(h.best, i.rank); h.reads++; h.firstPrice ??= i.price; h.firstPrev ??= i.prevClose; }
  }
  const rows = latest.items.filter((i) => seen.has(i.symbol)).map((i) => {
    const h = seen.get(i.symbol)!;
    return { ...i, rankBefore: before?.items.find((x) => x.symbol === i.symbol)?.rank ?? null, firstSeen: h.first.takenAt, firstPrice: h.firstPrice, firstPrev: h.firstPrev, bestRank: h.best, reads: h.reads };
  });
  const on = new Set(latest.items.map((i) => i.symbol));
  const gone = [...seen].filter(([sym]) => !on.has(sym)).map(([symbol, h]) => ({ symbol, name: h.lastItem.name, exchange: h.lastItem.exchange, firstSeen: h.first.takenAt, lastSeen: h.last.takenAt, firstPrice: h.firstPrice, firstPrev: h.firstPrev, bestRank: h.best, reads: h.reads }))
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || a.bestRank - b.bestRank);
  return { latest, readsToday: today.length, rows, gone };
}

/** Pure: how a name moved since the reading before ("new", "▲2", "▼1", "" when unchanged or there is no reading before). */
export function rankMove(rank: number, rankBefore: number | null, hasBefore: boolean): { text: string; dir: "up" | "down" | "new" | "same" } {
  if (!hasBefore) return { text: "", dir: "same" };
  if (rankBefore === null) return { text: "new", dir: "new" };
  const d = rankBefore - rank;
  return d > 0 ? { text: `▲${d}`, dir: "up" } : d < 0 ? { text: `▼${-d}`, dir: "down" } : { text: "", dir: "same" };
}

const toSnap = (r: Record<string, unknown>): DtSnap => ({ id: Number(r.id), takenAt: new Date(r.taken_at as string).toISOString(), items: (r.items as DtItem[]) ?? [] });

/** The readings of the last `hours` hours, oldest first. */
export async function daytradeSnaps(hours = 30): Promise<DtSnap[]> {
  return (await q(`SELECT id, taken_at, items FROM daytrade_snaps WHERE taken_at > now() - make_interval(hours => $1) ORDER BY taken_at`, [hours])).map(toSnap);
}

/** Read the trending ten and keep it, unless a reading was kept in the last three minutes. */
export async function runDaytrade(deps: { data: MarketData | null; fetchImpl?: typeof fetch; now?: Date }): Promise<string> {
  if (!(await store.tryLock("lock:daytrade:read", 3))) return "daytrade: read in the last 3 minutes";
  const trending = ((await getJson<{ symbols?: Array<StTrending & { exchange?: string }> }>(`${ST_HOST}/trending/symbols/equities.json`, { headers: ST_UA, fetchImpl: deps.fetchImpl, cacheMs: 0 })).symbols ?? []).slice(0, DAYTRADE.size);
  if (!trending.length) return "daytrade failed: Stocktwits' trending list came back empty";
  const snaps = (deps.data?.getSnapshots ? await deps.data.getSnapshots(trending.map((t) => t.symbol)).catch(() => ({})) : {}) as Record<string, { price: number; prevClose: number | null }>;
  const items: DtItem[] = trending.map((t, i) => ({
    rank: i + 1, symbol: t.symbol, name: t.title ?? null, exchange: t.exchange ?? null, watchers: t.watchlist_count ?? null, score: t.trending_score ?? null,
    summary: t.trends?.summary?.trim() || null, price: snaps[t.symbol]?.price ?? null, prevClose: snaps[t.symbol]?.prevClose ?? null,
  }));
  await q(`INSERT INTO daytrade_snaps (items) VALUES ($1)`, [JSON.stringify(items)]);
  await q(`DELETE FROM daytrade_snaps WHERE taken_at < now() - make_interval(days => $1)`, [DAYTRADE.keepDays]);
  const fade = await runFade(deps.data, items, deps.now ?? new Date()).catch((err) => ` · fade failed: ${err instanceof Error ? err.message : String(err)}`);
  const joins = await settleJoins(deps.data, deps.now ?? new Date()).catch((err) => ` · joins failed: ${err instanceof Error ? err.message : String(err)}`);
  return `daytrade: ${items.map((i) => i.symbol).join(", ")}${fade}${joins}`;
}

// ------------------------------------------------------------ the 9:29 fade (paper study)

/**
 * Vadim, 15 Dec 2026: "checking top 5 tickers on stocktwits at like 9:29 am and recording day trades, so if the stock
 * is up we short it if its down we buy it and collect that data for a few weeks". The last reading from 9:24 to 9:29 AM
 * ET picks the first five US stocks on the list; each is faded against its pre-market move from the last close (the latest IEX trade today, else the whole
 * market's latest pre-market minute bar), in at
 * the official open and out at the official close, settled after 4:20 PM ET. A stock with no trade yet today has no
 * move, so it gets no trade (the next one on the list does not take its place). Paper only; no cards, never scored.
 */
export const FADE = { picks: 5, pickFromMin: 9 * 60 + 24, pickToMin: 9 * 60 + 30, settleFromMin: 16 * 60 + 20, since: "2026-12-15" } as const;

export interface FadePick { symbol: string; rank: number; side: "long" | "short"; premarket: number; prevClose: number; gapPct: number; watchers: number | null; summary: string | null }
export interface FadeRow extends FadePick { tradeDate: string; pickedAt: string; entry: number | null; exit: number | null; retPct: number | null; note: string | null; last: number | null; lastAt: string | null; best: number | null; worst: number | null }

/** Pure: the picks from one reading: the first five US stocks, each with today's pre-market price and the last close. */
export function fadePicks(items: DtItem[], pre: Record<string, number | null>, prevClose: Record<string, number | null>, isStock: (i: DtItem) => boolean): FadePick[] {
  return items.filter(isStock).slice(0, FADE.picks).flatMap((i) => {
    const p = pre[i.symbol], c = prevClose[i.symbol];
    if (!p || !c || p === c) return [];
    const gapPct = (p / c - 1) * 100;
    return [{ symbol: i.symbol, rank: i.rank, side: gapPct > 0 ? "short" as const : "long" as const, premarket: p, prevClose: c, gapPct, watchers: i.watchers, summary: i.summary }];
  });
}

/** Pure: a fade's result, signed (a short gains when the stock falls), in %. */
export const fadeReturn = (side: "long" | "short", open: number, close: number): number => (side === "long" ? 1 : -1) * (close / open - 1) * 100;

/** Pure: count, mean, share right, and the total of the per-trade returns, for the settled rows. */
export function fadeStats(rows: FadeRow[]): { n: number; mean: number | null; right: number | null; sum: number } {
  const r = rows.filter((x) => x.retPct !== null).map((x) => x.retPct!);
  return { n: r.length, mean: r.length ? r.reduce((a, b) => a + b, 0) / r.length : null, right: r.length ? r.filter((x) => x > 0).length / r.length : null, sum: r.reduce((a, b) => a + b, 0) };
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const toFade = (r: Record<string, unknown>): FadeRow => ({
  tradeDate: (r.trade_date instanceof Date ? r.trade_date.toISOString() : String(r.trade_date)).slice(0, 10), symbol: String(r.symbol), rank: Number(r.rank), side: r.side as "long" | "short",
  pickedAt: new Date(r.picked_at as string).toISOString(), premarket: Number(r.premarket_price), prevClose: Number(r.prev_close), gapPct: Number(r.gap_pct),
  watchers: num(r.watchers), summary: (r.summary as string) ?? null, entry: num(r.entry_price), exit: num(r.exit_price), retPct: num(r.ret_pct), note: (r.note as string) ?? null,
  last: num(r.last_price), lastAt: r.last_at ? new Date(r.last_at as string).toISOString() : null, best: num(r.best_pct), worst: num(r.worst_pct),
});

/** Pure: the best and worst a fade has been from its entry, signed (a short gains when the stock falls), over minute highs and lows. */
export function fadeRange(side: "long" | "short", entry: number, bars: Array<{ h: number; l: number }>): { best: number; worst: number } | null {
  if (!bars.length) return null;
  const hi = Math.max(...bars.map((b) => b.h)), lo = Math.min(...bars.map((b) => b.l));
  const a = fadeReturn(side, entry, hi), b = fadeReturn(side, entry, lo);
  return { best: Math.round(Math.max(a, b) * 100) / 100, worst: Math.round(Math.min(a, b) * 100) / 100 };
}

export async function fadeRows(days = 60): Promise<FadeRow[]> {
  return (await q(`SELECT * FROM daytrade_fades WHERE trade_date > now() - make_interval(days => $1) ORDER BY trade_date DESC, rank`, [days])).map(toFade);
}

/** The fade's two steps, run with each reading: pick from 9:24 to 9:29 AM ET (a later reading replaces an earlier one), settle after 4:20 PM. */
export async function runFade(data: MarketData | null, items: DtItem[], now: Date): Promise<string> {
  const et = toEt(now);
  if (!data || et.weekday < 1 || et.weekday > 5) return "";
  const { addDays } = await import("../time");
  const { notStock } = await import("./st-trending");
  if (et.minutes >= FADE.pickFromMin && et.minutes < FADE.pickToMin) {
    const stocks = items.filter((i) => !notStock(i)).slice(0, FADE.picks);
    const syms = stocks.map((i) => i.symbol);
    const snaps = (data.getSnapshots ? await data.getSnapshots(syms).catch(() => ({})) : {}) as Record<string, { price: number; at: string | null }>;
    const pre: Record<string, number | null> = Object.fromEntries(syms.map((s) => [s, snaps[s]?.at && toEt(new Date(snaps[s].at!)).date === et.date ? snaps[s].price : null]));
    // No IEX trade yet today (IEX sees a few percent of trading; NVAX and VKTX on 15 Dec): the whole market's latest
    // pre-market minute bar since 4 AM ET (free once 15 minutes old).
    if (data.getMinuteBars) for (const s of syms.filter((x) => pre[x] === null)) {
      const from = new Date(now.getTime() - (et.minutes - 4 * 60) * 60000);
      pre[s] = (await data.getMinuteBars(s, from, new Date(now.getTime() - 15 * 60000), "sip").catch(() => [])).filter((b) => b.c > 0).at(-1)?.c ?? null;
    }
    const bars = await data.getDailyBars(syms, addDays(et.date, -10), addDays(et.date, -1)).catch(() => []);
    const prev = Object.fromEntries(syms.map((s) => [s, bars.filter((b) => b.symbol === s && b.date < et.date).sort((a, b) => a.date.localeCompare(b.date)).at(-1)?.c ?? null]));
    const picks = fadePicks(stocks, pre, prev, () => true);
    await q(`DELETE FROM daytrade_fades WHERE trade_date = $1 AND entry_price IS NULL`, [et.date]);
    for (const p of picks) await q(`INSERT INTO daytrade_fades (trade_date, symbol, rank, side, premarket_price, prev_close, gap_pct, watchers, summary) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (trade_date, symbol) DO NOTHING`, [et.date, p.symbol, p.rank, p.side, p.premarket, p.prevClose, Math.round(p.gapPct * 100) / 100, p.watchers, p.summary]);
    const none = syms.filter((s) => !picks.some((p) => p.symbol === s));
    return ` · fade: ${picks.map((p) => `${p.side} ${p.symbol} (${p.gapPct >= 0 ? "+" : ""}${p.gapPct.toFixed(1)}% pre-market)`).join(", ") || "no picks"}${none.length ? `; no pre-market trade: ${none.join(", ")}` : ""}`;
  }
  // While today's fades run: the 9:30 entry once the whole market's first minute is free (15 minutes old), then each
  // reading's latest price and the best and worst so far (IEX minutes, real time).
  const at930 = new Date(Math.floor((now.getTime() - (et.minutes - (9 * 60 + 30)) * 60000) / 60000) * 60000);
  if (data.getMinuteBars && et.minutes >= 9 * 60 + 30 && et.minutes < FADE.settleFromMin) {
    const running = (await q(`SELECT * FROM daytrade_fades WHERE trade_date = $1 AND exit_price IS NULL AND note IS NULL`, [et.date])).map(toFade);
    const cut = new Date(Math.min(now.getTime(), at930.getTime() + 390 * 60000));
    for (const r of running) {
      let entry = r.entry;
      if (entry === null && et.minutes >= 9 * 60 + 47) {
        const first = (await data.getMinuteBars(r.symbol, at930, new Date(at930.getTime() + 60000), "sip").catch(() => [])).find((b) => Date.parse(b.t) === at930.getTime());
        if (first && first.o > 0) { entry = first.o; await q(`UPDATE daytrade_fades SET entry_price = $3, entered_at = $4 WHERE trade_date = $1 AND symbol = $2 AND entry_price IS NULL`, [et.date, r.symbol, entry, at930.toISOString()]); }
      }
      if (entry === null) continue;
      const bars = (await data.getMinuteBars(r.symbol, at930, cut, "iex").catch(() => [])).filter((b) => b.c > 0);
      const range = fadeRange(r.side, entry, bars);
      if (!range) continue;
      await q(`UPDATE daytrade_fades SET last_price = $3, last_at = $4, best_pct = $5, worst_pct = $6 WHERE trade_date = $1 AND symbol = $2`, [et.date, r.symbol, bars.at(-1)!.c, bars.at(-1)!.t, range.best, range.worst]);
    }
  }
  // Settle every unsettled day whose close is in (today after 4:20 PM, or an earlier day missed).
  const open = (await q(`SELECT * FROM daytrade_fades WHERE exit_price IS NULL AND note IS NULL AND (trade_date < $1 OR $2::boolean) ORDER BY trade_date`, [et.date, et.minutes >= FADE.settleFromMin])).map(toFade);
  if (!open.length) return "";
  let settled = 0;
  for (const day of [...new Set(open.map((r) => r.tradeDate))]) {
    const rows = open.filter((r) => r.tradeDate === day);
    // The whole market's (SIP) daily bar: its open is the official 9:30 opening print. IEX's open is IEX's own
    // first trade, which on thinner names lands minutes later.
    const bars = await data.getDailyBars(rows.map((r) => r.symbol), day, day, { feed: "sip" }).catch(() => null);
    if (!bars) continue;
    for (const r of rows) {
      const b = bars.find((x) => x.symbol === r.symbol && x.date === day);
      if (b && b.o > 0 && b.c > 0) {
        // The entry stored at 9:30 stands; else the official open. Best and worst over the whole market's minutes.
        const entry = r.entry ?? b.o;
        const open930 = Date.parse(`${day}T14:30:00Z`) - (toEt(new Date(`${day}T14:30:00Z`)).minutes - 570) * 60000;
        const mins = data.getMinuteBars ? await data.getMinuteBars(r.symbol, new Date(open930), new Date(open930 + 390 * 60000), "sip").catch(() => []) : [];
        const range = fadeRange(r.side, entry, mins.filter((m) => m.c > 0)) ?? { best: r.best, worst: r.worst };
        await q(`UPDATE daytrade_fades SET entry_price = $3, exit_price = $4, ret_pct = $5, last_price = $4, best_pct = $6, worst_pct = $7 WHERE trade_date = $1 AND symbol = $2`, [day, r.symbol, entry, b.c, Math.round(fadeReturn(r.side, entry, b.c) * 100) / 100, range.best, range.worst]);
        settled++;
      }
      else if (day < et.date) await q(`UPDATE daytrade_fades SET note = $3 WHERE trade_date = $1 AND symbol = $2`, [day, r.symbol, "no trades that day (halted or no session)"]);
    }
  }
  return settled ? ` · fade: ${settled} settled` : "";
}

// ------------------------------------------------------------ the join study (paper study)

/**
 * Vadim, 18 Dec 2026: "would be nice to know what happens if held to end of day, so you exit at the close but also
 * figuring out in which direction stocktwits is taking it". For every US stock that joined the trending ten on a day:
 * the price when it joined (the whole market's last minute at or before that reading, pre-market included), the day's
 * move at that moment against the last close (the way the crowd is pushing it), and the result if bought then and sold
 * at the 4:00 close. "With the move" signs that result by the move at join: above zero, the stock kept going the way it
 * was going when it joined. Settled after 4:20 PM ET from the kept readings; a stock that joined after the close has no
 * hold that day. Paper only; no cards, never scored.
 */
export const JOINS = { settleFromMin: 16 * 60 + 20 } as const;

export interface JoinRow { tradeDate: string; symbol: string; joinedAt: string; rank: number; bestRank: number; readings: number; lastSeen: string; prevClose: number | null; joinPrice: number | null; moveAtJoin: number | null; close: number | null; retClose: number | null; note: string | null }

/** Pure: a held-to-the-close result signed by the move at join (above zero: the move carried on). Null without a move. */
export const withMove = (r: Pick<JoinRow, "moveAtJoin" | "retClose">): number | null =>
  r.moveAtJoin === null || r.retClose === null || r.moveAtJoin === 0 ? null : Math.sign(r.moveAtJoin) * r.retClose;

/** Pure: count, mean held to the close (bought), mean and share with the move, for the settled rows. */
export function joinStats(rows: JoinRow[]): { n: number; meanLong: number | null; meanWith: number | null; carried: number | null } {
  const s = rows.filter((r) => r.retClose !== null);
  const w = s.map(withMove).filter((x): x is number => x !== null);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  return { n: s.length, meanLong: avg(s.map((r) => r.retClose!)), meanWith: avg(w), carried: w.length ? w.filter((x) => x > 0).length / w.length : null };
}

/** Pure: each US stock's first appearance on one New York day's readings, with its best rank, readings and last sighting. */
export function joinsOfDay(snaps: DtSnap[], day: string, isStock: (i: DtItem) => boolean): Array<{ symbol: string; joinedAt: string; rank: number; bestRank: number; readings: number; lastSeen: string; price: number | null; prevClose: number | null }> {
  const by = new Map<string, { symbol: string; joinedAt: string; rank: number; bestRank: number; readings: number; lastSeen: string; price: number | null; prevClose: number | null }>();
  for (const s of [...snaps].sort((a, b) => a.takenAt.localeCompare(b.takenAt))) {
    if (toEt(new Date(s.takenAt)).date !== day) continue;
    for (const i of s.items) {
      if (!isStock(i)) continue;
      const h = by.get(i.symbol);
      if (!h) by.set(i.symbol, { symbol: i.symbol, joinedAt: s.takenAt, rank: i.rank, bestRank: i.rank, readings: 1, lastSeen: s.takenAt, price: i.price, prevClose: i.prevClose });
      else { h.bestRank = Math.min(h.bestRank, i.rank); h.readings++; h.lastSeen = s.takenAt; h.price ??= i.price; h.prevClose ??= i.prevClose; }
    }
  }
  return [...by.values()];
}

export async function joinRows(days = 90): Promise<JoinRow[]> {
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return (await q(`SELECT * FROM daytrade_joins WHERE trade_date > now() - make_interval(days => $1) ORDER BY trade_date DESC, joined_at`, [days])).map((r) => ({
    tradeDate: (r.trade_date instanceof Date ? r.trade_date.toISOString() : String(r.trade_date)).slice(0, 10), symbol: String(r.symbol), joinedAt: new Date(r.joined_at as string).toISOString(),
    rank: Number(r.rank), bestRank: Number(r.best_rank), readings: Number(r.readings), lastSeen: new Date(r.last_seen as string).toISOString(),
    prevClose: n(r.prev_close), joinPrice: n(r.join_price), moveAtJoin: n(r.move_at_join_pct), close: n(r.close_price), retClose: n(r.ret_close_pct), note: (r.note as string) ?? null,
  }));
}

/** Settle each kept day not settled yet (today only after 4:20 PM ET), a minute bar per stock, until the deadline. */
export async function settleJoins(data: MarketData | null, now: Date, deadline = Date.now() + 90_000): Promise<string> {
  const et = toEt(now);
  if (!data?.getMinuteBars) return "";
  const { addDays, etToIso } = await import("../time");
  const { notStock } = await import("./st-trending");
  const isStock = (i: DtItem) => !notStock(i) && !(listingOf(i.symbol, i.exchange).kind === "crypto");
  const snaps = await daytradeSnaps(DAYTRADE.keepDays * 24);
  const days = [...new Set(snaps.map((s) => toEt(new Date(s.takenAt)).date))].filter((d) => d < et.date || et.minutes >= JOINS.settleFromMin).sort();
  let settled = 0;
  for (const day of days) {
    const done = new Set((await q(`SELECT symbol FROM daytrade_joins WHERE trade_date = $1`, [day])).map((r) => String(r.symbol)));
    const todo = joinsOfDay(snaps, day, isStock).filter((j) => !done.has(j.symbol));
    if (!todo.length) continue;
    const bars = await data.getDailyBars(todo.map((j) => j.symbol), addDays(day, -10), day, { feed: "sip", adjustment: "raw" }).catch(() => null);
    if (!bars) continue;
    const from = new Date(etToIso(day, "04:00")), close = new Date(etToIso(day, "16:00"));
    for (const j of todo) {
      if (Date.now() > deadline) return settled ? ` · joins: ${settled} settled (more next run)` : "";
      const mine = bars.filter((b) => b.symbol === j.symbol).sort((a, b) => a.date.localeCompare(b.date));
      const dayBar = mine.find((b) => b.date === day);
      const prev = mine.filter((b) => b.date < day).at(-1)?.c ?? j.prevClose;
      const after = Date.parse(j.joinedAt) >= close.getTime();
      let joinPrice: number | null = null, note: string | null = null;
      if (after) note = "joined after the close: no hold that day";
      else if (!dayBar) note = "no trades that day";
      else {
        // The whole market's last minute at or before the reading (pre-market included); else the first one after it.
        const mins = (await data.getMinuteBars(j.symbol, from, close, "sip").catch(() => [])).filter((b) => b.c > 0);
        const at = Date.parse(j.joinedAt);
        joinPrice = mins.filter((b) => Date.parse(b.t) + 60_000 <= at).at(-1)?.c ?? mins.find((b) => Date.parse(b.t) >= at - 60_000)?.o ?? j.price;
      }
      const r2 = (x: number) => Math.round(x * 100) / 100;
      const move = joinPrice && prev ? r2((joinPrice / prev - 1) * 100) : null;
      const ret = joinPrice && dayBar ? r2((dayBar.c / joinPrice - 1) * 100) : null;
      await q(`INSERT INTO daytrade_joins (trade_date, symbol, joined_at, rank, best_rank, readings, last_seen, prev_close, join_price, move_at_join_pct, close_price, ret_close_pct, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (trade_date, symbol) DO NOTHING`,
        [day, j.symbol, j.joinedAt, j.rank, j.bestRank, j.readings, j.lastSeen, prev ?? null, joinPrice, move, after ? null : dayBar?.c ?? null, ret, note]);
      settled++;
    }
  }
  return settled ? ` · joins: ${settled} settled` : "";
}
