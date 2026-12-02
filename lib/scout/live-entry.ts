/**
 * Entry at the time of the card (ENTRY_RULE "live_when_open", lib/scout/version.ts):
 * - a card written while the regular session is open enters that same minute at the live price (the stock's last
 *   trade, with SPY and the sector fund at theirs, so the comparison starts at the same moment);
 * - a card written outside the session (before the open, after the close, weekends, holidays, after an early close)
 *   enters at the next open (the evening tracker; before the open on a trading day, that day's open).
 * The price used is the last trade (IEX, or the whole market's 1-minute bar when IEX has had no trade for 20 minutes),
 * never the midpoint; the bid and ask at that moment and the age of the trade are recorded beside it.
 * When no live price can be used the card enters at the next open, and the reason is logged with the card and symbol.
 */
import type { MarketData } from "../alpaca";
import { etToIso, toEt, type Session } from "../time";

/** A live price older than this is not used (the trade then enters at the next open). */
export const LIVE_MAX_AGE_MIN = 20;

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Pure: is the regular session open at this ET date and minute (holidays and half days from the calendar)? */
export function sessionOpen(sessions: Session[], date: string, minutes: number): boolean {
  const s = sessions.find((x) => x.date === date);
  return !!s && minutes >= mins(s.open) && minutes < mins(s.close);
}

/** What a live entry used for the stock itself: the price, the quote beside it and how old the trade was. */
export interface LiveQuote { price: number; bid: number | null; ask: number | null; tradeAt: string | null; ageSeconds: number | null; basis: "last trade" | "last 1-minute bar" }

export type LiveResult =
  | { ok: true; at: string; prices: Record<string, number>; quote: LiveQuote }
  /** `closed`: the market was shut (the normal path to the next open), as opposed to a failure while it was open. */
  | { ok: false; closed: boolean; reason: string };

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** Live prices for these symbols (the first is the stock) when the market is open now, with the reason when not. */
export async function liveEntryDetail(data: MarketData | null, symbols: string[], now: Date): Promise<LiveResult> {
  try {
    if (!data?.getSnapshots) return { ok: false, closed: false, reason: "no market data client (Alpaca keys missing)" };
    const et = toEt(now);
    let sessions: Session[];
    // 1. The calendar.
    try { sessions = await data.getCalendar(et.date, et.date); } catch (e) { return { ok: false, closed: false, reason: `calendar request failed: ${msg(e)}` }; }
    if (!sessionOpen(sessions, et.date, et.minutes)) {
      const s = sessions.find((x) => x.date === et.date);
      return { ok: false, closed: true, reason: s ? `market closed at ${et.hhmm} ET (session ${s.open} to ${s.close})` : `market closed: no session on ${et.date}` };
    }
    // 2. The prices.
    let snaps: Awaited<ReturnType<NonNullable<MarketData["getSnapshots"]>>>;
    try { snaps = await data.getSnapshots([...new Set(symbols)]); } catch (e) { return { ok: false, closed: false, reason: `price request failed: ${msg(e)}` }; }
    const out: Record<string, number> = {};
    for (const s of symbols) {
      const x = snaps?.[s];
      const fresh = x?.at ? now.getTime() - Date.parse(x.at) < LIVE_MAX_AGE_MIN * 60_000 : false;
      if (x?.price && fresh) out[s] = x.price;
    }
    // 3. The stock's own price must be recent.
    const sym = symbols[0], x = snaps?.[sym];
    if (!out[sym]) {
      const age = x?.at ? Math.round((now.getTime() - Date.parse(x.at)) / 60_000) : null;
      return { ok: false, closed: false, reason: !x ? `no price returned for ${sym}` : `last trade for ${sym} is ${age === null ? "of unknown age" : `${age} min old`} (limit ${LIVE_MAX_AGE_MIN} min), no newer 1-minute bar` };
    }
    const quote: LiveQuote = {
      price: out[sym], bid: x?.bid ?? null, ask: x?.ask ?? null, tradeAt: x?.at ?? null,
      ageSeconds: x?.at ? Math.max(0, Math.round((now.getTime() - Date.parse(x.at)) / 1000)) : null, basis: x?.delayed ? "last 1-minute bar" : "last trade",
    };
    return { ok: true, at: now.toISOString(), prices: out, quote };
  } catch (e) {
    // 4. Anything else.
    return { ok: false, closed: false, reason: `live entry failed: ${msg(e)}` };
  }
}

/** Live prices when the market is open now, else null (enter at the next open). Kept for callers that need only the prices. */
export async function liveEntry(data: MarketData | null, symbols: string[], now: Date): Promise<Record<string, number> | null> {
  const r = await liveEntryDetail(data, symbols, now);
  return r.ok ? r.prices : null;
}

/** One log line for a card that could not enter live: the card, the symbol and why (a closed market is not logged as a miss). */
export function logLiveMiss(cardId: number, symbol: string, r: LiveResult): void {
  if (r.ok) return;
  console.log(`live entry: card #${cardId} ${symbol}: ${r.closed ? "" : "missed, "}${r.reason}; enters at the next open`);
}

/** The track fields a live entry records beside the price: the moment, how it was priced, the bid, ask and trade age. */
export function liveEntryFields(r: Extract<LiveResult, { ok: true }>): { entryAt: string; entryBasis: string; entryBid: number | null; entryAsk: number | null; entryTradeAgeS: number | null; entryQuoteSource: string } {
  // The snapshot's quote is IEX's own book (the free feed): one exchange, often far wider than the whole market.
  return { entryAt: r.at, entryBasis: `live: ${r.quote.basis}`, entryBid: r.quote.bid, entryAsk: r.quote.ask, entryTradeAgeS: r.quote.ageSeconds, entryQuoteSource: "IEX" };
}

/**
 * Pure: when and how a track entered. Recorded since 1 Dec 2026 (entry_at, entry_basis); for older tracks it follows
 * from the rule: an entry on the day the card was written, by a card written inside the regular session, was live at
 * the card's own minute (the live entry is taken as the card is logged); every other entry was at a session's open.
 */
export function entryTimeOf(t: { entryDate: string | null; entryAt?: string | null; entryBasis?: string | null; cardAt?: string | null }): { at: string; basis: string; label: string } | null {
  if (!t.entryDate) return null;
  const label = (iso: string) => { const e = toEt(new Date(iso)); return `${e.date} ${e.hhmm} ET`; };
  if (t.entryAt) return { at: t.entryAt, basis: t.entryBasis ?? "recorded", label: label(t.entryAt) };
  if (t.cardAt) {
    const c = toEt(new Date(t.cardAt));
    if (c.date === t.entryDate && c.weekday >= 1 && c.weekday <= 5 && c.minutes >= 9 * 60 + 30 && c.minutes < 16 * 60) return { at: t.cardAt, basis: "live (the card's minute)", label: label(t.cardAt) };
  }
  const open = etToIso(t.entryDate, "09:30");
  return { at: open, basis: "open", label: `${t.entryDate} 09:30 ET` };
}

/**
 * The quote at the broker Vadim trades with (Schwab, real time: the whole market's best bid and offer), read at the
 * moment of a live entry, replacing IEX's own book in the recorded bid and ask, with Schwab's last trade beside the
 * price used. The price used is not changed (the frozen entry rule: the IEX last trade). Null when Schwab is not
 * connected or sends no quote; the whole market's quote at that minute is then filled in later from Alpaca.
 */
export async function brokerQuoteFields(symbol: string): Promise<{ entryBid: number | null; entryAsk: number | null; entryQuoteSource: string; entryBrokerLast: number | null } | null> {
  try {
    const { schwabQuotes } = await import("../sources/schwab");
    const q = (await schwabQuotes([symbol])).get(symbol);
    if (!q || (q.bid === null && q.ask === null)) return null;
    return { entryBid: q.bid, entryAsk: q.ask, entryQuoteSource: "Schwab", entryBrokerLast: q.last };
  } catch {
    return null;
  }
}
