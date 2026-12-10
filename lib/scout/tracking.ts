/**
 * Paper tracking. Entry is the next open after the card is written: the same day's open for a card written before
 * 9:30 AM ET on a trading day, otherwise the next session's.
 * Exit is the open of the first session at or after the earlier of: the day
 * after the catalyst, the time limit, or the day after Vadim marked the
 * invalidation. Nothing here talks to a broker. Pure helpers are exported.
 */
import { SECTOR_KEYS, SECTORS } from "@/config/scout";
import { UNIVERSE } from "@/config/universe";
import type { DailyBar, MarketData } from "../alpaca";
import { addDays, etToIso, toEt } from "../time";
import { DEADLINE_FROM_ENTRY_SINCE, FULL_MARKET_FROM } from "./version";
import { agree, entryVerdict, jumped, sanityBars, splitFactorSince, splitWords } from "./price-sanity";
import * as store from "./store";
import type { DailyBarRow, Track } from "./store";

export type BarsBySymbol = Map<string, DailyBarRow[]>;

export function groupBars(bars: DailyBarRow[]): BarsBySymbol {
  const m: BarsBySymbol = new Map();
  for (const b of bars) {
    const arr = m.get(b.symbol) ?? [];
    arr.push(b);
    m.set(b.symbol, arr);
  }
  for (const arr of m.values()) arr.sort((a, b) => a.date.localeCompare(b.date));
  return m;
}

/** First bar strictly after `date`. */
export const firstBarAfter = (bars: DailyBarRow[] | undefined, date: string) => bars?.find((b) => b.date > date);
/** First bar at or after `date`. */
export const firstBarFrom = (bars: DailyBarRow[] | undefined, date: string) => bars?.find((b) => b.date >= date);
export const barOn = (bars: DailyBarRow[] | undefined, date: string) => bars?.find((b) => b.date === date);

/**
 * Splits and bad prices, before anything is measured (see price-sanity.ts). For each track that has entered, the
 * whole market's bars on its entry day are read as traded and as adjusted for splits today:
 * - a split since the entry sets the track's factor (the recorded entry is kept) and rewrites the stock's stored
 *   history on the adjusted prices;
 * - an entry outside the range the stock traded in that day marks the track "price unverified";
 * - a stored close more than 40% from the one before it has to agree with the whole market's close that day, or the
 *   track is marked "price unverified".
 * A marked track is left out of the points until it passes. A closed track is measured on its exit day's prices.
 */
export async function reconcileSplits(data: MarketData, tracks: Track[], today: string): Promise<string[]> {
  const notes: string[] = [];
  const entered = tracks.filter((t) => t.entryDate && (t.entryPriceRaw ?? t.entryPrice) && !t.excluded);
  if (!entered.length) return notes;
  const syms = [...new Set(entered.map((t) => t.symbol))];
  const earliest = entered.map((t) => t.entryDate!).sort()[0];
  const fresh = await sanityBars(data, syms, earliest, today).catch(() => null);
  if (!fresh) return notes;
  const stored = groupBars(await store.loadBars(syms, addDays(earliest, -7), today));
  const rewritten = new Set<string>();
  for (const t of entered) {
    const raw = fresh.raw.get(t.symbol), adj = fresh.adj.get(t.symbol);
    const on = (bars: typeof raw, d: string) => bars?.find((b) => b.date === d);
    const exitRaw = t.exitDate ? on(raw, t.exitDate) : undefined, exitAdj = t.exitDate ? on(adj, t.exitDate) : undefined;
    const basis = exitRaw && exitAdj ? splitFactorSince(exitRaw.c, exitAdj.c) : 1;
    // Today's bar is still being made (and the whole market's is 15 minutes behind): an entry made today is checked tomorrow.
    if (t.entryDate === today) continue;
    const recorded = t.entryPriceRaw ?? t.entryPrice!;
    const v = entryVerdict(recorded, on(raw, t.entryDate!), on(adj, t.entryDate!), basis);
    if (!v) continue;
    let problem: string | null = v.kind === "unverified" ? `${t.symbol}: ${v.note}` : null;
    if (v.kind === "ok" && Math.abs(v.factor / (t.splitFactor ?? 1) - 1) > 0.02) {
      // Finished days only: today's bar is still being made.
      if (!rewritten.has(t.symbol) && adj) { await store.upsertBars(adj.filter((b) => b.date < today)); rewritten.add(t.symbol); }
      await store.setSplitFactor(t.cardId, v.factor);
      const now$ = Math.round(recorded * v.factor * 100) / 100;
      // The worst point so far, measured again on the adjusted prices (it had been measured against the old entry).
      if (adj) await store.setDrawdown(t.cardId, maxDrawdownPct(t.direction, v.asTraded ? recorded * splitFactorSince(on(raw, t.entryDate!)!.c, on(adj, t.entryDate!)!.c) : recorded, adj.filter((b) => b.date < today), t.entryDate!, t.exitDate ?? null));
      await store.addTrackEvent(t.cardId, "split", `${t.symbol}: a ${splitWords(v.factor)} split since the entry on ${t.entryDate}; the entry of $${recorded} as traded is $${now$} on ${t.exitDate ? "the exit day's" : "today's"} prices (the recorded entry is kept)`);
      notes.push(`card #${t.cardId} ${t.symbol}: ${splitWords(v.factor)} split, entry $${recorded} -> $${now$}`);
    }
    // An open call's latest stored close: a move of more than 40% in a day has to agree with the whole market's close.
    if (!problem && !t.exitDate && !rewritten.has(t.symbol)) {
      const mine = stored.get(t.symbol) ?? [];
      const last = mine.at(-1), prev = mine.at(-2);
      if (last && prev && jumped(prev.c, last.c)) {
        const tape = on(adj, last.date);
        if (!tape) problem = `${t.symbol}: the close of $${last.c} on ${last.date} is ${Math.round((last.c / prev.c - 1) * 100)}% from the close before it and is not confirmed yet`;
        else if (!agree(last.c, tape.c)) problem = `${t.symbol}: the stored close of $${last.c} on ${last.date} is ${Math.round((last.c / prev.c - 1) * 100)}% from the close before it, and the whole market closed at $${tape.c}`;
      }
    }
    if (problem && problem !== t.priceCheck) { await store.setPriceCheck(t.cardId, problem); notes.push(`card #${t.cardId} price unverified: ${problem}`); }
    else if (!problem && t.priceCheck) { await store.setPriceCheck(t.cardId, null); notes.push(`card #${t.cardId} ${t.symbol}: price confirmed`); }
  }
  return notes;
}

/** The calls to check now (open ones, those closed in the last week, and every closed call once), checked; one log line. */
async function priceCheckNotes(data: MarketData, tracks: Track[], today: string): Promise<string[]> {
  const everyClosed = await store.tryLock("price-sanity:closed:1", 60 * 24 * 3650).catch(() => false);
  const toCheck = tracks.filter((t) => !t.exitDate || everyClosed || t.exitDate >= addDays(today, -7));
  const notes = await reconcileSplits(data, toCheck, today).catch((e) => [`split check failed: ${e instanceof Error ? e.message : e}`]);
  console.log(`price check: ${toCheck.length} calls checked (${toCheck.filter((t) => !t.exitDate).length} open)${everyClosed ? ", every closed call included" : ""}: ${notes.length ? notes.join("; ").slice(0, 1800) : "nothing to adjust"}`);
  return notes;
}

/** The hourly job: a split takes effect at the open, hours before the evening tracker runs; cards would show a false loss until then. */
export async function runPriceCheck(data: MarketData, now: Date): Promise<string> {
  const tracks = await store.allTracks();
  const notes = await priceCheckNotes(data, tracks, toEt(now).date);
  // Whether each new short could have been borrowed, read on the day it was entered.
  const borrow = await import("./price-sanity").then(({ recordBorrow }) => recordBorrow(data, toEt(now).date)).catch((e) => `borrow: failed (${e instanceof Error ? e.message.slice(0, 80) : e})`);
  // The industry of every stock with an open call, kept on file for the "opposite call on a peer" check.
  await import("./peers").then(({ fillIndustries }) => fillIndustries(tracks.filter((t) => !t.exitDate).map((t) => t.symbol))).catch(() => 0);
  const flagged = (await store.allTracks()).filter((t) => t.priceCheck);
  return `price check: ${tracks.filter((t) => !t.exitDate && t.entryDate).length} open calls, ${notes.length} adjusted or flagged${notes.length ? ` (${notes.join("; ").slice(0, 600)})` : ""}; ${flagged.length} price unverified${flagged.length ? `: ${flagged.map((t) => `#${t.cardId} ${t.symbol}`).join(", ").slice(0, 300)}` : ""}; ${borrow}`;
}

/** Pure: is the card written before that day's 9:30 AM ET open? */
export function beforeOpen(cardDate: string, cardAt: string | null | undefined): boolean {
  if (!cardAt) return false;
  const e = toEt(new Date(cardAt));
  return e.date === cardDate && e.minutes < 9 * 60 + 30;
}

/**
 * One-off, on Vadim's instruction: the Anthropic credit was out from 6:52 to 9:32 AM ET on 10 Dec 2026, so no card
 * could be written before the open. Cards written that day until 9:52 AM ET (ten minutes from when the held-up cards
 * began to arrive) enter at that day's open, as if on time.
 */
export const LATE_OPEN: Record<string, number> = { "2026-12-10": 9 * 60 + 52 };

/** Pure: is the card written in a late-open window (see LATE_OPEN)? */
export function inLateOpen(cardAt: string | Date | null | undefined): boolean {
  if (!cardAt) return false;
  const e = toEt(new Date(cardAt)), until = LATE_OPEN[e.date];
  return until !== undefined && e.minutes >= 9 * 60 + 30 && e.minutes < until;
}

/** Live entries taken in a late-open window before the skip was deployed are cleared (the tracker then enters them at the open). Never throws. */
export async function fixLateOpenEntries(): Promise<number[]> {
  const out: number[] = [];
  for (const [date, until] of Object.entries(LATE_OPEN)) {
    const hhmm = `${String(Math.floor(until / 60)).padStart(2, "0")}:${String(until % 60).padStart(2, "0")}`;
    out.push(...await store.clearLateOpenLiveEntries(etToIso(date, "09:30"), etToIso(date, hhmm)).catch((e) => { console.error(`late-open fix failed: ${e instanceof Error ? e.message : e}`); return []; }));
  }
  if (out.length) console.log(`late-open fix: live entries cleared for cards ${out.join(", ")}; they enter at the day's open`);
  await enterLateOpenNow().catch((e) => console.error(`late-open entry failed: ${e instanceof Error ? e.message : e}`));
  return out;
}

/**
 * Cards written in today's late-open window that have no entry yet get today's open now, from the same daily bar the
 * evening tracker reads (its open is fixed once the session has started), so the entry shows without waiting for the close.
 */
async function enterLateOpenNow(now = new Date()): Promise<void> {
  const today = toEt(now).date;
  if (LATE_OPEN[today] === undefined) return;
  const waiting = (await store.allTracks()).filter((t) => !t.entryDate && !t.exitDate && t.cardDate === today && inLateOpen(t.cardAt));
  if (!waiting.length) return;
  const data = (await import("../alpaca")).marketDataFromEnv();
  if (!data) return;
  const open = new Map((await data.getDailyBars([...new Set(waiting.flatMap((t) => [t.symbol, "SPY", t.sectorEtf]))], today, today)).filter((b) => b.date === today && b.o > 0).map((b) => [b.symbol, b.o]));
  const done: string[] = [];
  for (const t of waiting) {
    const o = open.get(t.symbol);
    if (!o) continue; // no trade on this feed yet: the evening tracker enters it
    const limit = (await store.getCard(t.cardId))?.timeLimitDays;
    await store.setEntry(t.cardId, { entryDate: today, entryPrice: o, spyEntry: open.get("SPY") ?? null, sectorEntry: open.get(t.sectorEtf) ?? null, entryAt: etToIso(today, "09:30"), entryBasis: "open", ...(limit ? { deadlineDate: addDays(today, limit) } : {}) });
    done.push(`#${t.cardId} ${t.symbol} $${o}`);
  }
  if (done.length) console.log(`late-open entry at today's open: ${done.join(", ")}`);
}

/** Pure: the session a card enters at: the next open after it was written. */
export const entryBar = (bars: DailyBarRow[] | undefined, cardDate: string, cardAt: string | null | undefined) =>
  beforeOpen(cardDate, cardAt) || inLateOpen(cardAt) ? firstBarFrom(bars, cardDate) : firstBarAfter(bars, cardDate);

export const signedReturn = (direction: "long" | "short", entry: number, exit: number) => (direction === "long" ? 1 : -1) * (exit / entry - 1);

/**
 * Pure: the trade's return beyond the benchmark (SPY or the sector fund) over the same days. A long beats it by rising
 * more; a short beats it by falling more, so its excess is the benchmark's move minus the stock's move, which is the
 * short's return plus the benchmark's move. (Until Nov 2026 shorts used return minus benchmark, which counted a
 * falling market as the short's own edge, and a rising one twice against it.)
 */
export const excessReturn = (direction: "long" | "short", signedRet: number, benchRet: number) => (direction === "short" ? signedRet + benchRet : signedRet - benchRet);

/** Worst close-to-entry drawdown while held, as a negative percentage (0 if never under water). */
export function maxDrawdownPct(direction: "long" | "short", entry: number, bars: DailyBarRow[], from: string, to: string | null): number {
  let worst = 0;
  for (const b of bars) {
    if (b.date < from || (to && b.date > to)) continue;
    const r = signedReturn(direction, entry, direction === "long" ? b.l : b.h);
    if (r < worst) worst = r;
  }
  return Math.round(worst * 1000) / 10;
}

export interface Exit { date: string; price: number; reason: "catalyst" | "time_limit" | "invalidated" }

/** Pure: where a track exits given the bars so far and any invalidation date (ET date it was marked). */
export function findExit(t: Track, bars: DailyBarRow[] | undefined, invalidatedOn: string | null, catalystDate: string | null): Exit | null {
  if (!t.entryDate || !bars) return null;
  const options: Array<{ date: string; reason: Exit["reason"] }> = [{ date: t.deadlineDate, reason: catalystDate && addDays(catalystDate, 1) === t.deadlineDate ? "catalyst" : "time_limit" }];
  if (invalidatedOn) options.push({ date: addDays(invalidatedOn, 1), reason: "invalidated" });
  options.sort((a, b) => a.date.localeCompare(b.date));
  for (const o of options) {
    // A due date at or before the entry (old catalyst rule: a weekend card whose catalyst was the Friday before) has
    // already passed: the trade ends at the first open after its entry, instead of never.
    const bar = o.date <= t.entryDate ? firstBarAfter(bars, t.entryDate) : firstBarFrom(bars, o.date);
    if (bar) return { date: bar.date, price: bar.o, reason: o.reason };
  }
  return null;
}

/** Daily bars for tracking: the whole market's from FULL_MARKET_FROM, the one exchange they were recorded from before it. */
export async function trackerBars(data: Pick<MarketData, "getDailyBars">, symbols: readonly string[], from: string, to: string): Promise<DailyBar[]> {
  const out: DailyBar[] = [];
  if (from < FULL_MARKET_FROM) out.push(...(await data.getDailyBars(symbols, from, to < FULL_MARKET_FROM ? to : addDays(FULL_MARKET_FROM, -1))));
  if (to >= FULL_MARKET_FROM) out.push(...(await data.getDailyBars(symbols, from > FULL_MARKET_FROM ? from : FULL_MARKET_FROM, to, { feed: "sip" })));
  return out;
}

/**
 * Pure: a split seen in freshly fetched bars. They are adjusted for splits as of today; the stored ones as of the day
 * they were fetched. When the days both have differ by one ratio (more than 10%, on two days or more), a split has
 * happened since: the ratio is the new price over the old (0.5 after a 2-for-1). Days already stored on the new
 * prices (ratio 1) do not hide it. Null when there is none.
 */
export function splitSeen(stored: Array<Pick<DailyBarRow, "date" | "c">> | undefined, fetched: Array<Pick<DailyBarRow, "date" | "c">>): number | null {
  const was = new Map((stored ?? []).map((b) => [b.date, b.c]));
  const ratios = fetched.slice().sort((a, b) => a.date.localeCompare(b.date)).filter((b) => (was.get(b.date) ?? 0) > 0 && b.c > 0).map((b) => b.c / was.get(b.date)!);
  const r = ratios[0];
  if (r === undefined || Math.abs(r - 1) <= 0.1) return null;
  const same = (x: number, y: number) => Math.abs(x / y - 1) <= 0.02;
  if (ratios.filter((x) => same(x, r)).length < 2 || ratios.some((x) => !same(x, r) && !same(x, 1))) return null;
  return Math.round(r * 1e6) / 1e6;
}

/**
 * Fetch and store daily bars from `from` to today. A split in any of the symbols (a sector fund, a baseline stock, a
 * held-back card's stock) puts its older stored days on today's prices first, and open calls measured against a
 * split sector fund carry the factor beside their recorded sector entry. Today's bar is kept once the session is over.
 */
export async function ingestBars(data: Pick<MarketData, "getDailyBars">, symbols: readonly string[], from: string, now: Date): Promise<{ written: number; notes: string[] }> {
  const et = toEt(now);
  const bars = await trackerBars(data, symbols, from, et.date);
  const stored = groupBars(await store.loadBars([...symbols], from, et.date));
  const notes: string[] = [];
  for (const [sym, fetched] of groupBars(bars)) {
    const ratio = splitSeen(stored.get(sym), fetched);
    if (!ratio) continue;
    const days = await store.rescaleBars(sym, ratio, from);
    const cards = await store.scaleSectorEntry(sym, ratio);
    for (const id of cards) await store.addTrackEvent(id, "split", `${sym}, the sector fund this call is measured against: a ${splitWords(ratio)} split since the entry; the recorded sector entry is kept and read on today's prices`);
    notes.push(`${sym}: ${splitWords(ratio)} split, ${days} older stored days put on today's prices${cards.length ? `; sector entry of ${cards.length} open calls adjusted` : ""}`);
  }
  return { written: await store.upsertBars(bars.filter((b) => b.date < et.date || et.minutes >= 16 * 60 + 15)), notes };
}

/** Symbols the tracker needs bars for: tracked stocks, SPY, sector funds, and the baseline universe of each tracked sector. */
export function symbolsNeeded(tracks: Track[], sectorsUsed: string[]): string[] {
  const s = new Set<string>(["SPY", ...Object.values(SECTORS)]);
  for (const t of tracks) s.add(t.symbol);
  for (const sec of sectorsUsed) if ((SECTOR_KEYS as string[]).includes(sec)) for (const sym of UNIVERSE[sec as keyof typeof UNIVERSE]) s.add(sym);
  return [...s];
}

export interface TrackReport { barsWritten: number; entered: number[]; exited: number[]; exits: Array<{ cardId: number; symbol: string; date: string; price: number; reason: string }>; open: number; notes: string[] }

/** Ingest daily bars and move every track forward. Idempotent. */
export async function updateTracks(data: MarketData, now: Date): Promise<TrackReport> {
  const report: TrackReport = { barsWritten: 0, entered: [], exited: [], exits: [], open: 0, notes: [] };
  const et = toEt(now);
  await fixLateOpenEntries();
  const [tracks, cards] = await Promise.all([store.allTracks(), store.allCards()]);
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const sectors = [...new Set(tracks.map((t) => cardById.get(t.cardId)?.sector).filter((x): x is string => !!x))];
  const symbols = symbolsNeeded(tracks, sectors);

  // Incremental: re-fetch the last few days so late corrections land; the first run reaches back to the first card.
  const last = await store.lastBarDate("SPY");
  const earliest = tracks.map((t) => t.cardDate).sort()[0] ?? et.date;
  const from = last ? addDays(last, -4) : addDays(earliest, -7);
  let benchmarkSplit = false;
  if (from <= et.date) {
    const got = await ingestBars(data, symbols, from, now);
    report.barsWritten = got.written;
    report.notes.push(...got.notes);
    benchmarkSplit = got.notes.length > 0;
  }

  // A reused ticker: an open track whose symbol now trades as a preferred, warrant or note (or not at all) is excluded.
  if (data.getAsset) {
    const { notCommon } = await import("./identity");
    for (const t of tracks.filter((x) => !x.exitDate && !x.excluded)) {
      const asset = await data.getAsset(t.symbol).catch(() => undefined);
      if (asset === undefined) continue;
      const nc = asset ? notCommon(asset.name) : null;
      if (asset && asset.tradable && !nc) continue;
      const why = asset ? `${t.symbol} now trades as "${asset.name}"${nc ? `, a ${nc} security` : ", not tradable"}, not the company the card is about` : `${t.symbol} is no longer a listed symbol`;
      await store.addTrackEvent(t.cardId, "excluded", `automatic: ${why}`);
      t.excluded = why;
      report.notes.push(`card #${t.cardId} excluded: ${why}`);
    }
  }

  let open = tracks.filter((t) => !t.exitDate);
  if (!open.length) return report;
  // Splits since entry and prices that fail the check, before anything is measured (the hourly job does the same between runs).
  const splitNotes = await priceCheckNotes(data, tracks, et.date);
  if (splitNotes.length || benchmarkSplit) {
    report.notes.push(...splitNotes);
    const fresh = new Map((await store.allTracks()).map((t) => [t.cardId, t]));
    open = open.map((t) => fresh.get(t.cardId) ?? t);
  }
  const need = [...new Set(open.flatMap((t) => [t.symbol, "SPY", t.sectorEtf]))];
  const bars = groupBars(await store.loadBars(need, addDays(earliest, -7), et.date));
  const events = await store.trackEvents();
  const invalidatedOn = new Map<number, string>();
  for (const e of events) if (e.kind === "invalidated" && !invalidatedOn.has(e.cardId)) invalidatedOn.set(e.cardId, toEt(new Date(e.at)).date);

  for (const t of open) {
    let track = t;
    if (!track.entryDate) {
      const bar = entryBar(bars.get(t.symbol), t.cardDate, t.cardAt);
      if (!bar) continue;
      const e = { entryDate: bar.date, entryPrice: bar.o, spyEntry: barOn(bars.get("SPY"), bar.date)?.o ?? null, sectorEntry: barOn(bars.get(t.sectorEtf), bar.date)?.o ?? null, entryAt: etToIso(bar.date, "09:30"), entryBasis: "open" };
      // EXIT_RULE "time_limit_from_entry": the time limit counts from the entry, not the day the card was written (a
      // weekend card would otherwise lose up to three days).
      const limit = cardById.get(t.cardId)?.timeLimitDays;
      const deadlineDate = t.cardDate >= DEADLINE_FROM_ENTRY_SINCE && limit ? addDays(bar.date, limit) : undefined;
      await store.setEntry(t.cardId, { ...e, deadlineDate });
      track = { ...t, ...e, ...(deadlineDate ? { deadlineDate } : {}) };
      report.entered.push(t.cardId);
    }
    const sym = bars.get(t.symbol) ?? [];
    const exit = findExit(track, sym, invalidatedOn.get(t.cardId) ?? null, cardById.get(t.cardId)?.catalystDate ?? null);
    const dd = maxDrawdownPct(track.direction, track.entryPrice!, sym, track.entryDate!, exit?.date ?? null);
    if (exit) {
      await store.setExit(t.cardId, { exitDate: exit.date, exitPrice: exit.price, spyExit: barOn(bars.get("SPY"), exit.date)?.o ?? null, sectorExit: barOn(bars.get(t.sectorEtf), exit.date)?.o ?? null, reason: exit.reason, maxDrawdownPct: dd });
      report.exited.push(t.cardId);
      report.exits.push({ cardId: t.cardId, symbol: t.symbol, date: exit.date, price: exit.price, reason: exit.reason });
    } else {
      await store.setDrawdown(t.cardId, dd);
      report.open++;
    }
  }
  return report;
}
