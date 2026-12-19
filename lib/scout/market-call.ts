/**
 * Market call (Vadim, 19 Dec 2026): about 10 AM ET each trading day the AI reads the market news, SPY's intraday chart
 * and its daily chart, and calls whether SPY closes above or below its price at that moment. Recorded, then scored on
 * the official close after 4:20 PM ET. SPY stands in for the S&P 500: the free feeds have no live index quote, and SPY
 * is live (IEX). A study only: no cards, no orders, never part of the scout's scores.
 */
import type { MarketData, MinuteBar } from "../alpaca";
import { query as q } from "../db";
import { addDays, etToIso, toEt } from "../time";
import type { CallModel } from "./llm";
import * as store from "./store";

export const MARKET_CALL = { symbol: "SPY", fromMin: 10 * 60, toMin: 10 * 60 + 30, settleFromMin: 16 * 60 + 20, since: "2026-12-21" } as const;

export const MARKET_CALL_PROMPT = `You make one call a day on the US stock market: will SPY (the S&P 500 fund) close today above or below its price right now (about 10 AM New York time)? You get today's intraday chart (5-minute bars from the open, with pre-market), the daily chart (closes and moving averages), and the market news of the last day.

Weigh: the overnight and morning news (macro data, the Fed, earnings of index heavyweights, geopolitics) and whether it is already in the price; the gap and the first half hour (gap and go, gap fill, opening range); the trend and where SPY sits against its moving averages and recent highs and lows; known events still to come today (a 2 PM Fed decision, a speech, an auction, options expiry); and how often the market drifts from its 10 AM price into the close. Do not hedge: pick above or below, and say how sure you are (50 = a coin flip, 70 = clearly more likely than not; above 80 only with a strong reason).

What the price data says (SPX, May 2022 to Dec 2026, 1,154 days), to judge your own call:
- You are calling the close against the price right now, not against yesterday's close or the open. From 10 AM, simply guessing that the day keeps the side it is on gets the rest of the day right only about 51% of the time: price alone says almost nothing about what is still to come. Anything reliably above about 54% is new information.
- Momentum inside the day is weak: the move still to come follows the move so far only 48-54% of the time. One mild exception: when SPX is already up or down 1% or more around noon to 1 PM, the rest of the day continued 59-63% of the time.
- The size of the move matters more than the time of day. On flat days (within about 0.15% of yesterday's close) price is close to a coin flip, so the news matters most there.
- With a true 55% hit rate it takes a few hundred calls to tell it from 50%, so do not overstate your confidence: most days should sit between 50 and 65.

Write in plain English for a non-expert. No trader jargon without a short explanation.`;

export const MARKET_CALL_SCHEMA = {
  type: "object", additionalProperties: false, required: ["call", "confidence", "summary", "reasons", "key_news", "risks", "events_today"],
  properties: {
    call: { type: "string", enum: ["above", "below"] },
    confidence: { type: "integer", description: "50 to 100" },
    summary: { type: "string", description: "one sentence: the call and the main reason" },
    reasons: { type: "array", items: { type: "string" }, description: "2 to 5 reasons, each with the fact or number behind it" },
    key_news: { type: "array", items: { type: "string" }, description: "the one or two news items the call rests on most (headlines as given); empty if it rests on price alone" },
    risks: { type: "string", description: "what would make the call wrong" },
    events_today: { type: "array", items: { type: "string" }, description: "scheduled events later today that matter, with times ET; empty if none" },
  },
} as const;

export interface MarketCall { tradeDate: string; calledAt: string; price: number; call: "above" | "below"; confidence: number; summary: string; reasons: string[]; keyNews: string[]; risks: string; eventsToday: string[]; model: string;
  /** Yesterday's close, the day's move at the call, and what price alone said: the side the day is on (null on an unchanged day). */
  prevClose: number | null; moveAtCall: number | null; priceCall: "above" | "below" | null;
  close: number | null; movePct: number | null; right: boolean | null; priceRight: boolean | null }

/** A day within this much of yesterday's close at the call is flat: price says little, so the news should matter most. */
export const FLAT_PCT = 0.15;

/** Pure: what price alone says at the call: the close stays on the side of yesterday's close the day is on now. */
export const priceOnly = (price: number, prevClose: number): "above" | "below" | null => (price > prevClose ? "above" : price < prevClose ? "below" : null);

const fmt = (x: number) => x.toFixed(2);
const pctS = (a: number, b: number) => `${b >= a ? "+" : ""}${((b / a - 1) * 100).toFixed(2)}%`;

/** Pure: minute bars into 5-minute bars (open of the first, high, low, close of the last, volume). */
export function fiveMinute(bars: MinuteBar[]): MinuteBar[] {
  const by = new Map<number, MinuteBar[]>();
  for (const b of bars) { const k = Math.floor(Date.parse(b.t) / 300_000); by.set(k, [...(by.get(k) ?? []), b]); }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([k, bs]) => ({ t: new Date(k * 300_000).toISOString(), o: bs[0].o, h: Math.max(...bs.map((x) => x.h)), l: Math.min(...bs.map((x) => x.l)), c: bs.at(-1)!.c, v: bs.reduce((s, x) => s + x.v, 0) }));
}

/** Pure: whether a call was right, and SPY's move from the call to the close. */
export function scoreCall(call: "above" | "below", price: number, close: number): { right: boolean; movePct: number } {
  return { right: call === "above" ? close > price : close < price, movePct: Math.round((close / price - 1) * 10000) / 100 };
}

const toCall = (r: Record<string, unknown>): MarketCall => ({
  tradeDate: (r.trade_date instanceof Date ? r.trade_date.toISOString() : String(r.trade_date)).slice(0, 10), calledAt: new Date(r.called_at as string).toISOString(),
  price: Number(r.price), call: r.call as "above" | "below", confidence: Number(r.confidence), summary: String(r.summary ?? ""), reasons: (r.reasons as string[]) ?? [], keyNews: (r.key_news as string[]) ?? [], risks: String(r.risks ?? ""),
  prevClose: r.prev_close === null || r.prev_close === undefined ? null : Number(r.prev_close), moveAtCall: r.move_at_call_pct === null || r.move_at_call_pct === undefined ? null : Number(r.move_at_call_pct), priceCall: (r.price_call as "above" | "below" | null) ?? null, priceRight: (r.price_right as boolean | null) ?? null,
  eventsToday: (r.events_today as string[]) ?? [], model: String(r.model ?? ""), close: r.close_price === null ? null : Number(r.close_price), movePct: r.move_pct === null ? null : Number(r.move_pct), right: (r.right_call as boolean | null) ?? null,
});

export async function marketCalls(days = 365): Promise<MarketCall[]> {
  return (await q(`SELECT * FROM market_calls WHERE trade_date > now() - make_interval(days => $1) ORDER BY trade_date DESC`, [days])).map(toCall);
}

/** What the model reads: the intraday and daily charts as numbers, and the news. */
async function briefing(data: MarketData, now: Date, fetchImpl?: typeof fetch): Promise<{ text: string; price: number; prev: number } | null> {
  const day = toEt(now).date;
  const sym = MARKET_CALL.symbol;
  const mins = data.getMinuteBars ? (await data.getMinuteBars(sym, new Date(etToIso(day, "04:00")), now, "iex").catch(() => [])).filter((b) => b.c > 0) : [];
  const open = new Date(etToIso(day, "09:30")).getTime();
  const session = mins.filter((b) => Date.parse(b.t) >= open);
  if (!session.length) return null; // no session today (a holiday) or no data yet
  const pre = mins.filter((b) => Date.parse(b.t) < open);
  const daily = (await data.getDailyBars([sym], addDays(day, -300), addDays(day, -1), { feed: "sip" }).catch(() => [])).filter((b) => b.symbol === sym && b.date < day).sort((a, b) => a.date.localeCompare(b.date));
  if (daily.length < 50) return null;
  const prev = daily.at(-1)!.c, price = session.at(-1)!.c;
  const ma = (n: number) => daily.slice(-n).reduce((s, b) => s + b.c, 0) / Math.min(n, daily.length);
  const ret = (n: number) => pctS(daily.at(-1 - n)?.c ?? daily[0].c, prev);
  const hi20 = Math.max(...daily.slice(-20).map((b) => b.h)), lo20 = Math.min(...daily.slice(-20).map((b) => b.l));
  const hi250 = Math.max(...daily.map((b) => b.h));
  const et = (t: string) => toEt(new Date(t)).hhmm;
  const lines = [
    `Today is ${day} (${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][toEt(now).weekday]}), ${toEt(now).hhmm} ET. SPY now ${fmt(price)} (IEX last trade).`,
    `Yesterday's close ${fmt(prev)}. Today's open ${fmt(session[0].o)} (${pctS(prev, session[0].o)} gap). Now ${pctS(prev, price)} on the day, ${pctS(session[0].o, price)} from the open. Session high ${fmt(Math.max(...session.map((b) => b.h)))}, low ${fmt(Math.min(...session.map((b) => b.l)))}.`,
    pre.length ? `Pre-market: from ${fmt(pre[0].o)} to ${fmt(pre.at(-1)!.c)}, high ${fmt(Math.max(...pre.map((b) => b.h)))}, low ${fmt(Math.min(...pre.map((b) => b.l)))} (IEX, thin).` : "Pre-market: no IEX trades.",
    `\nINTRADAY, 5-minute bars since the open (time ET, open, high, low, close, IEX volume):\n${fiveMinute(session).map((b) => `${et(b.t)} ${fmt(b.o)} ${fmt(b.h)} ${fmt(b.l)} ${fmt(b.c)} ${b.v}`).join("\n")}`,
    `\nDAILY (whole market): returns ${ret(1)} 1 day, ${ret(5)} 5 days, ${ret(20)} 20 days, ${ret(60)} 60 days. Moving averages: 20-day ${fmt(ma(20))}, 50-day ${fmt(ma(50))}, 200-day ${fmt(ma(200))}. 20-day range ${fmt(lo20)}-${fmt(hi20)}; 52-week high ${fmt(hi250)} (${pctS(hi250, prev)} from it).`,
    `Last 15 sessions (date, open, high, low, close, volume):\n${daily.slice(-15).map((b) => `${b.date} ${fmt(b.o)} ${fmt(b.h)} ${fmt(b.l)} ${fmt(b.c)} ${b.v}`).join("\n")}`,
  ];
  // The news: wire stories on the market and its biggest names since yesterday's open, and the general headlines.
  const since = new Date(etToIso(addDays(day, -1), "09:30"));
  const wire = await data.getNews(["SPY", "QQQ", "DIA", "NVDA", "MSFT", "AAPL", "AMZN", "GOOGL", "META", "AVGO", "TSLA", "JPM"], since, now, 120).catch(() => []);
  const general = await import("./top-news").then(({ generalNews }) => generalNews(now, fetchImpl)).catch(() => []);
  const seen = new Set<string>();
  const news = [...wire.map((n) => ({ at: n.ts, headline: n.headline, source: n.source })), ...general.map((g) => ({ at: g.at, headline: g.headline, source: g.source }))]
    .filter((n) => { const k = n.headline.toLowerCase().slice(0, 60); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 80);
  lines.push(`\nNEWS since yesterday's open, newest first (ET time, source, headline):\n${news.map((n) => `${toEt(new Date(n.at)).date.slice(5)} ${toEt(new Date(n.at)).hhmm} [${n.source}] ${n.headline}`).join("\n") || "(none)"}`);
  return { text: lines.join("\n"), price, prev };
}

/** The job: the call once in its window on a trading day, and the score after the close. */
export async function runMarketCall(deps: { data: MarketData | null; callModel: CallModel; now: Date; fetchImpl?: typeof fetch }): Promise<string> {
  const et = toEt(deps.now);
  if (!deps.data) return "market call: waiting for market data (Alpaca keys)";
  const out: string[] = [];
  // Score every call with a close in.
  const open = (await q(`SELECT * FROM market_calls WHERE close_price IS NULL AND (trade_date < $1 OR $2::boolean)`, [et.date, et.minutes >= MARKET_CALL.settleFromMin])).map(toCall);
  for (const c of open) {
    const bar = (await deps.data.getDailyBars([MARKET_CALL.symbol], c.tradeDate, c.tradeDate, { feed: "sip" }).catch(() => [])).find((b) => b.date === c.tradeDate);
    if (!bar) continue;
    const s = scoreCall(c.call, c.price, bar.c);
    const p = c.priceCall ? scoreCall(c.priceCall, c.price, bar.c).right : null;
    await q(`UPDATE market_calls SET close_price = $2, move_pct = $3, right_call = $4, price_right = $5 WHERE trade_date = $1`, [c.tradeDate, bar.c, s.movePct, s.right, p]);
    out.push(`${c.tradeDate} ${c.call} ${s.right ? "right" : "wrong"} (${s.movePct >= 0 ? "+" : ""}${s.movePct}%)`);
  }
  if (et.weekday >= 1 && et.weekday <= 5 && et.minutes >= MARKET_CALL.fromMin && et.minutes < MARKET_CALL.toMin) {
    const have = await q(`SELECT 1 FROM market_calls WHERE trade_date = $1`, [et.date]);
    if (!have.length && (await store.tryLock(`market-call:${et.date}`, 30))) {
      const b = await briefing(deps.data, deps.now, deps.fetchImpl);
      if (!b) out.push("no session data today (a holiday?)");
      else {
        const settings = await store.loadSettings();
        const r = await deps.callModel({ model: settings.model, effort: "medium", purpose: "market_call", user: `${b.text}\n\nReply with the JSON object.` });
        await store.logLlmCall({ etDate: et.date, model: settings.model, purpose: "market_call", usage: r.usage, costUsd: r.costUsd, ok: true });
        const j = JSON.parse(r.text) as { call: "above" | "below"; confidence: number; summary: string; reasons: string[]; key_news?: string[]; risks: string; events_today: string[] };
        const move = Math.round((b.price / b.prev - 1) * 10000) / 100;
        await q(`INSERT INTO market_calls (trade_date, called_at, price, call, confidence, summary, reasons, risks, events_today, model, briefing, cost_usd, key_news, prev_close, move_at_call_pct, price_call, definition)
          VALUES ($1, now(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'close vs the price at the call') ON CONFLICT (trade_date) DO NOTHING`,
          [et.date, b.price, j.call, Math.max(50, Math.min(100, Math.round(j.confidence))), j.summary, JSON.stringify(j.reasons ?? []), j.risks ?? "", JSON.stringify(j.events_today ?? []), r.modelServed || settings.model, b.text, r.costUsd,
            JSON.stringify(j.key_news ?? []), b.prev, move, priceOnly(b.price, b.prev)]);
        out.push(`called ${j.call} from ${fmt(b.price)} (${j.confidence})`);
      }
    }
  }
  return `market call: ${out.join("; ") || "nothing due"}`;
}
