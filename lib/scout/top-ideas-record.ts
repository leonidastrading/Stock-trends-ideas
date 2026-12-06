/**
 * Track record of the Inbox summary's top ideas. Every summary is kept (inbox_digests); this reads them all and asks
 * one question: after an idea first appeared in the top list, how did its stock do, in the idea's direction, against SPY?
 *
 * Measured from the open of the next trading day after the summary that first listed it, never from the card's own
 * entry: an idea often reaches the top list because the stock has already moved, and counting that move would flatter it.
 * Read-only: it changes no card, track or score.
 */
import { toEt } from "../time";
import { shortSource, type DigestIdea } from "./inbox-digest";

/** The same stock and side listed again after this many days is a new call, not the old one still in the list. */
export const RELIST_DAYS = 10;
/** The fixed look-ahead, in trading sessions counted from the entry day. */
export const HORIZON = 5;

export interface Listing {
  ticker: string; direction: "long" | "short"; title: string;
  /** When the summary that first listed it was written, and that day in New York. */
  firstAt: string; firstDay: string; lastDay: string;
  /** How many summaries listed it. */
  times: number;
  importance: number; breaking: boolean;
  /** The distinct sources named across those summaries. */
  sources: string[];
  cardId: number | null;
}

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
const sourcesOf = (s: string) => s.split(/\s*[,;]\s*/).map((x) => shortSource(x).replace(/\s*\([^)]*\)\s*$/, "").trim()).filter(Boolean);

/**
 * Pure: every top idea with a direction, once, from the first summary that listed it (summaries oldest first).
 * The stock is the idea's first ticker. Ideas with no direction are not calls and are left out.
 */
export function listings(digests: Array<{ createdAt: string; ideas: DigestIdea[] }>): { listings: Listing[]; noDirection: number } {
  const open = new Map<string, Listing>();
  const out: Listing[] = [];
  let noDirection = 0;
  for (const d of [...digests].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const day = toEt(new Date(d.createdAt)).date;
    const seen = new Set<string>();
    for (const x of d.ideas ?? []) {
      const ticker = String(x.tickers?.[0] ?? "").toUpperCase();
      if (!/^[A-Z]{1,5}(\.[A-Z])?$/.test(ticker)) continue;
      if (x.direction !== "long" && x.direction !== "short") { noDirection++; continue; }
      const key = `${ticker}:${x.direction}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const cur = open.get(key);
      if (cur && days(cur.lastDay, day) <= RELIST_DAYS) {
        cur.times++;
        cur.lastDay = day;
        cur.importance = Math.max(cur.importance, x.importance);
        cur.breaking = cur.breaking || !!x.breaking;
        cur.sources = [...new Set([...cur.sources, ...sourcesOf(x.source ?? "")])];
        cur.cardId = cur.cardId ?? (x.card_id || null);
        continue;
      }
      const l: Listing = { ticker, direction: x.direction, title: x.title, firstAt: d.createdAt, firstDay: day, lastDay: day, times: 1, importance: x.importance, breaking: !!x.breaking, sources: [...new Set(sourcesOf(x.source ?? ""))], cardId: x.card_id || null };
      open.set(key, l);
      out.push(l);
    }
  }
  return { listings: out, noDirection };
}

export interface Bar { date: string; o: number; c: number }
export interface Score {
  entryDate: string; entry: number; lastDate: string; last: number; sessions: number;
  /** In the idea's direction (a short gains when the stock falls), and against SPY over the same days. */
  ret: number; vs: number | null;
  /** The same at the fixed horizon, once reached. */
  retH: number | null; vsH: number | null;
}

/** Pure: one listing's result from daily bars (oldest first). Null until a trading day has opened after the listing. */
export function score(l: Pick<Listing, "direction" | "firstDay">, bars: Bar[], spy: Bar[]): Score | null {
  const i = bars.findIndex((b) => b.date > l.firstDay);
  if (i < 0 || !(bars[i].o > 0)) return null;
  const sign = l.direction === "short" ? -1 : 1;
  const spyOn = new Map(spy.map((b) => [b.date, b]));
  const entry = bars[i], last = bars[bars.length - 1];
  const measure = (end: Bar) => {
    const ret = sign * (end.c / entry.o - 1);
    const s0 = spyOn.get(entry.date), s1 = spyOn.get(end.date);
    const spyRet = s0 && s1 && s0.o > 0 ? s1.c / s0.o - 1 : null;
    return { ret, vs: spyRet === null ? null : ret - sign * spyRet };
  };
  const now = measure(last);
  const h = bars[i + HORIZON - 1] ? measure(bars[i + HORIZON - 1]) : null;
  return { entryDate: entry.date, entry: entry.o, lastDate: last.date, last: last.c, sessions: bars.length - i, ret: now.ret, vs: now.vs, retH: h?.ret ?? null, vsH: h?.vs ?? null };
}

export interface Summary { n: number; avg: number | null; avgVs: number | null; beat: number | null; nH: number; avgVsH: number | null; beatH: number | null }

/** Pure: a group's average result, its average against SPY and how many beat SPY, so far and at the fixed horizon. */
export function summarise(scores: Array<Score | null>): Summary {
  const xs = scores.filter((s): s is Score => !!s);
  const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
  const vs = xs.map((s) => s.vs).filter((v): v is number => v !== null);
  const vsH = xs.map((s) => s.vsH).filter((v): v is number => v !== null);
  return {
    n: xs.length, avg: mean(xs.map((s) => s.ret)), avgVs: mean(vs), beat: vs.length ? vs.filter((v) => v > 0).length / vs.length : null,
    nH: vsH.length, avgVsH: mean(vsH), beatH: vsH.length ? vsH.filter((v) => v > 0).length / vsH.length : null,
  };
}
