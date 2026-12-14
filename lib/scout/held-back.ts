/**
 * A card held back by the gates has no paper track, but it has a recorded entry (call_entries: the open after it was
 * written, lib/scout/excursion.ts). Its result is read the way a track's time limit reads it: the close on the last
 * session on or before entry + the card's time limit (calendar days), or the latest close while that day is still
 * ahead. Shown on the card, its chart and the Scoreboard as "held back"; never scored and never in the book. Pure.
 */
import { addDays } from "../time";
import type { DailyBarRow } from "./store";
import { signedReturn } from "./tracking";

export interface HeldBackResult {
  entryDate: string; entryPrice: number; deadlineDate: string;
  /** The time-limit close once the deadline has passed, else the latest close (null with no bar since entry). */
  exitDate: string | null; exitPrice: number | null; closed: boolean;
  /** Signed return (a short gains when the stock falls), as a fraction; null with no bar since entry. */
  ret: number | null;
}

export function heldBackResult(entry: { entryDate: string; entryPrice: number; direction: "long" | "short" }, timeLimitDays: number, bars: Array<Pick<DailyBarRow, "date" | "c">>, today: string): HeldBackResult {
  const deadlineDate = addDays(entry.entryDate, Math.max(1, timeLimitDays || 0));
  const closed = today > deadlineDate;
  const upTo = closed ? deadlineDate : today;
  const last = [...bars].filter((b) => b.date >= entry.entryDate && b.date <= upTo && b.c > 0).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  return {
    entryDate: entry.entryDate, entryPrice: entry.entryPrice, deadlineDate,
    exitDate: last?.date ?? null, exitPrice: last?.c ?? null, closed: closed && !!last,
    ret: last && entry.entryPrice > 0 ? signedReturn(entry.direction, entry.entryPrice, last.c) : null,
  };
}

/** Pure: per player and side, the held-back calls with a result: count, closed, mean return, share right (closed only for the last two). */
export function heldBackStats(rows: Array<{ player: string; direction: "long" | "short"; r: HeldBackResult }>): Array<{ player: string; side: "long" | "short"; calls: number; closed: number; meanClosed: number | null; shareRight: number | null; meanOpen: number | null }> {
  const by = new Map<string, typeof rows>();
  for (const x of rows) if (x.r.ret !== null) by.set(`${x.player}|${x.direction}`, [...(by.get(`${x.player}|${x.direction}`) ?? []), x]);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  return [...by.entries()].map(([k, xs]) => {
    const [player, side] = k.split("|") as [string, "long" | "short"];
    const closed = xs.filter((x) => x.r.closed).map((x) => x.r.ret!), open = xs.filter((x) => !x.r.closed).map((x) => x.r.ret!);
    return { player, side, calls: xs.length, closed: closed.length, meanClosed: mean(closed), shareRight: closed.length ? closed.filter((r) => r > 0).length / closed.length : null, meanOpen: mean(open) };
  }).sort((a, b) => b.calls - a.calls);
}
