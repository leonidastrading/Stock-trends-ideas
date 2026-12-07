/**
 * What day it is for the market: the weekday, whether the US stock market is open, and the last and next sessions.
 * Research and the still-valid check read it, so a Sunday is not mistaken for a trading day: news from the weekend is
 * not in the price yet, and "the stock has not moved" means nothing until the next session has traded.
 */
import type { MarketData } from "../alpaca";
import { addDays, toEt, type Session } from "../time";

const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const name = (date: string) => { const d = new Date(`${date}T12:00:00Z`); return `${DAY[d.getUTCDay()]}, ${MON[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const clock = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

/** Weekdays at 9:30 to 4:00, for when the exchange calendar cannot be read (holidays then show as sessions). */
function weekdaySessions(from: string, to: string): Session[] {
  const out: Session[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); if (w > 0 && w < 6) out.push({ date: d, open: "09:30", close: "16:00" }); }
  return out;
}

/** Pure: the market-day block for this moment, from the exchange's sessions around it. */
export function marketDayText(now: Date, sessions: Session[]): string {
  const et = toEt(now);
  const today = sessions.find((s) => s.date === et.date);
  const prev = [...sessions].reverse().find((s) => s.date < et.date || (s.date === et.date && et.minutes >= mins(s.close)));
  const next = sessions.find((s) => s.date > et.date || (s.date === et.date && et.minutes < mins(s.open)));
  const open = !!today && et.minutes >= mins(today.open) && et.minutes < mins(today.close);
  const state = open ? `open now (regular session until ${clock(today!.close)} ET)`
    : today && et.minutes < mins(today.open) ? `not open yet today (opens ${clock(today.open)} ET)`
    : today ? "closed for the day (after hours)"
    : et.weekday === 0 || et.weekday === 6 ? "closed (weekend)" : "closed (market holiday)";
  // The weekday of each date ahead, so a date in the card is never given the wrong day ("Thursday's report" for Tue Dec 8).
  const ahead = Array.from({ length: 14 }, (_, i) => addDays(et.date, i + 1)).map((d) => `${name(d).replace(/^(\w{3})\w*, /, "$1 ")}${sessions.some((s) => s.date === d) || d > (sessions.at(-1)?.date ?? "") ? "" : " (no session)"}`);
  return [
    `MARKET DAY: ${name(et.date)}, ${et.date.slice(0, 4)}, ${clock(et.hhmm)} ET. The US stock market is ${state}.`,
    `Days ahead: ${ahead.join(", ")}.`,
    open ? "" : `Last session: ${prev ? `${name(prev.date)} (the latest close and daily move are from that day)` : "unknown"}. Next session: ${next ? `${name(next.date)}, opens ${clock(next.open)} ET` : "unknown"}.`,
    open ? "" : "News published since the last close has not traded yet: a stock that has not moved on it has had no session to move in. Judge whether the market has priced the news from what traded after it came out, not from the calendar date.",
  ].filter(Boolean).join("\n");
}

/** The market-day block now, from the exchange calendar (weekdays as a fallback). */
export async function marketDay(data: MarketData | null, now: Date): Promise<string> {
  const d = toEt(now).date, from = addDays(d, -10), to = addDays(d, 10);
  const sessions = data ? await data.getCalendar(from, to).catch(() => null) : null;
  return marketDayText(now, sessions?.length ? sessions : weekdaySessions(from, to));
}
