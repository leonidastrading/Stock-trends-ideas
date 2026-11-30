/**
 * The paper portfolio on the Scoreboard: one row per book position (open or closed), the filters the page applies to
 * them, and the equity curve of whatever the filters keep. Pure and free of server imports, so the page can filter
 * and redraw in the browser.
 */

export interface TradeRow {
  cardId: number; title: string;
  /** When the card was first published, in ET ("2026-11-24 08:12 ET"), and its ISO time for sorting. */
  cardAtEt: string; cardAt: string;
  desk: string; source: string; symbol: string; direction: "long" | "short";
  /** The paper entry: the open (9:30 AM ET) of this session, at this price as recorded. */
  entryDate: string; entryPrice: number;
  /** On today's split-adjusted prices (what the curve marks against). */
  entryPriceToday: number; shares: number; sharesToday: number; dollars: number;
  exitDate: string | null; exitPrice: number | null; exitReason: string | null; dueDate: string | null;
  closed: boolean; ret: number; pnl: number; pnlVsSpy: number | null; note: string | null;
}

/** Closes per session from the first entry: `closes[symbol][i]` is the close on `sessions[i]` (null: no bar). */
export interface Marks { sessions: string[]; closes: Record<string, Array<number | null>>; spy: Array<number | null> }

export interface CurvePoint { date: string; value: number; spy: number | null; open: number }

export interface TradeFilters {
  days: string;            // entry within the last N days ("all": any)
  status: string[];        // open | closed
  side: string[];          // long | short
  desk: string[];
  source: string[];
  result: string[];        // up | down
  symbol: string;          // any part, any case
  order: "latest" | "oldest";
}

export const NO_FILTERS: TradeFilters = { days: "all", status: [], side: [], desk: [], source: [], result: [], symbol: "", order: "latest" };

const DAY = 86400_000;
const valueOf = (t: TradeRow, group: keyof TradeFilters): string =>
  group === "status" ? (t.closed ? "closed" : "open") : group === "side" ? t.direction : group === "desk" ? t.desk : group === "source" ? t.source : group === "result" ? (t.pnl >= 0 ? "up" : "down") : "";

/** Does a trade pass the filters, leaving one group out (for the counts beside that group's choices)? */
function passes(t: TradeRow, f: TradeFilters, today: string, skip?: keyof TradeFilters): boolean {
  if (skip !== "days" && f.days !== "all" && Date.parse(`${today}T12:00:00Z`) - Date.parse(`${t.entryDate}T12:00:00Z`) > Number(f.days) * DAY) return false;
  for (const g of ["status", "side", "desk", "source", "result"] as const) if (g !== skip && f[g].length && !f[g].includes(valueOf(t, g))) return false;
  if (skip !== "symbol" && f.symbol.trim() && !t.symbol.toLowerCase().includes(f.symbol.trim().toLowerCase())) return false;
  return true;
}

/** The trades the filters keep, latest (or oldest) entry first, then the latest-published card first. */
export function filterTrades(rows: TradeRow[], f: TradeFilters, today: string): TradeRow[] {
  const out = rows.filter((t) => passes(t, f, today));
  const sign = f.order === "oldest" ? -1 : 1;
  return out.sort((a, b) => sign * (b.entryDate.localeCompare(a.entryDate) || b.cardAt.localeCompare(a.cardAt) || b.cardId - a.cardId));
}

/** Each choice in a group with how many trades it would show, given the other groups' filters. */
export function choiceCounts(rows: TradeRow[], f: TradeFilters, today: string, group: "status" | "side" | "desk" | "source" | "result"): Array<{ value: string; count: number }> {
  const all = [...new Set(rows.map((t) => valueOf(t, group)))].sort();
  const kept = rows.filter((t) => passes(t, f, today, group));
  return all.map((value) => ({ value, count: kept.filter((t) => valueOf(t, group) === value).length }));
}

/**
 * The account value at each close for the given trades: closed trades count their P&L from the exit date, open ones
 * (and closed ones before their exit) are marked at that close; the same start money in SPY beside it.
 */
export function equityCurve(trades: TradeRow[], marks: Marks, start: number): CurvePoint[] {
  const last = new Map<string, number>();
  const spy0 = marks.spy.find((x) => x !== null) ?? null;
  return marks.sessions.map((d, i) => {
    let value = start, open = 0;
    for (const t of trades) {
      const c = marks.closes[t.symbol]?.[i];
      if (c !== null && c !== undefined) last.set(t.symbol, c);
      if (t.closed && t.exitDate !== null && t.exitDate <= d) { value += t.pnl; continue; }
      if (t.entryDate > d) continue;
      open++;
      const px = last.get(t.symbol) ?? t.entryPriceToday;
      value += (t.direction === "long" ? 1 : -1) * t.sharesToday * (px - t.entryPriceToday);
    }
    const s = marks.spy[i];
    return { date: d, value: Math.round(value * 100) / 100, open, spy: spy0 && s ? Math.round(start * (s / spy0) * 100) / 100 : null };
  });
}

/** Filters to and from the page address (pf_ prefix, so they do not collide with the Scoreboard's own). */
export function filtersFromQuery(q: URLSearchParams): TradeFilters {
  const list = (k: string) => (q.get(k) ?? "").split(",").filter((x) => x);
  const days = q.get("pf_days") ?? "all";
  return { days: ["7", "30", "90", "365"].includes(days) ? days : "all", status: list("pf_status"), side: list("pf_side"), desk: list("pf_desk"), source: list("pf_source"), result: list("pf_result"), symbol: q.get("pf_symbol") ?? "", order: q.get("pf_order") === "oldest" ? "oldest" : "latest" };
}

export function filtersToQuery(f: TradeFilters, q: URLSearchParams): URLSearchParams {
  for (const k of [...q.keys()]) if (k.startsWith("pf_")) q.delete(k);
  if (f.days !== "all") q.set("pf_days", f.days);
  for (const g of ["status", "side", "desk", "source", "result"] as const) if (f[g].length) q.set(`pf_${g}`, f[g].join(","));
  if (f.symbol.trim()) q.set("pf_symbol", f.symbol.trim());
  if (f.order === "oldest") q.set("pf_order", "oldest");
  return q;
}
