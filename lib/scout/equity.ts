/**
 * The paper portfolio on the Scoreboard: one row per book position (open or closed), the filters the page applies to
 * them (the same groups and bands as the Ideas filters, plus the trade's own: status, result, return, days held, exit),
 * and the equity curve of whatever the filters keep. Pure and free of server imports, so the page filters and redraws
 * in the browser as each choice is ticked.
 */
import { DEAL_OPTIONS } from "./deal-filter";

export interface TradeRow {
  cardId: number; title: string;
  /** When the card was first published, in ET ("2026-11-24 08:12 ET"), and its ISO time for sorting. */
  cardAtEt: string; cardAt: string;
  desk: string; source: string; symbol: string; direction: "long" | "short";
  /** The paper entry: its session, price as recorded, and its true moment ("2026-11-24 10:41 ET": live at the card's minute, or 09:30 at an open) and how. */
  entryDate: string; entryPrice: number; entryTimeEt?: string; entryBasis?: string;
  /** Calendar days from the entry to the stock's next earnings report (null: none on file), and that report's date. */
  daysToEarnings?: number | null; earningsReport?: string | null;
  /** Whether the card's own catalyst was the report (its wording, or a catalyst date within 3 days of it). */
  earningsPlay?: boolean | null;
  /** On today's split-adjusted prices (what the curve marks against). */
  entryPriceToday: number; shares: number; sharesToday: number; dollars: number;
  exitDate: string | null; exitPrice: number | null; exitReason: string | null; dueDate: string | null;
  closed: boolean; ret: number; pnl: number; pnlVsSpy: number | null; note: string | null;
  /** The best the trade reached since entry (intraday high for a long, low for a short), % signed, and its date: from call_excursions. */
  maxGainPct?: number | null; maxGainDate?: string | null; maxLossPct?: number | null; maxLossDate?: string | null;
  /** Up 10% before down 10% (or the reverse, both on one day, or neither yet), since entry, ignoring exits (excursion.ts firstTouch). */
  firstTen?: { hit: "gain" | "loss" | "both" | null; date: string | null };
  /** The card's own filter values (filled by the page): card status, sector, kind, and the Ideas bands (conf, cap, short, nov, mat, evi, early, rank). */
  keys?: Record<string, string>;
}

/** Closes per session from the first entry: `closes[symbol][i]` is the close on `sessions[i]` (null: no bar). */
export interface Marks { sessions: string[]; closes: Record<string, Array<number | null>>; spy: Array<number | null> }

export interface CurvePoint { date: string; value: number; spy: number | null; open: number }

/** A filter group: the trade value it reads (`of`), its choices, and whether ticked choices are kept or left out. */
export interface GroupDef { param: string; of: string; title: string; options: Array<{ value: string; label: string }>; exclude?: boolean; scores?: boolean; /** Known only from how the trade went (open/closed, result, return, days held, exit): never used by the optimizer. */ outcome?: boolean }

export type SortKey = "entry" | "published" | "ret" | "pnl";
export const SORTS: Array<{ value: SortKey; label: string; fwd: string; rev: string }> = [
  { value: "entry", label: "Entry date", fwd: "Latest first", rev: "Oldest first" },
  { value: "published", label: "Published", fwd: "Latest first", rev: "Oldest first" },
  { value: "ret", label: "Return", fwd: "Best first", rev: "Worst first" },
  { value: "pnl", label: "P&L", fwd: "Best first", rev: "Worst first" },
];

export interface TradeFilters { days: string; sel: Record<string, string[]>; symbol: string; sort: SortKey; rev: boolean }
export const NO_FILTERS: TradeFilters = { days: "all", sel: {}, symbol: "", sort: "entry", rev: false };
export const PERIODS: Array<[string, string]> = [["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["365", "1 year"], ["all", "All dates"]];

const DAY = 86400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);

/** A trade's value for a filter (its own fields first, then the card's keys). */
export function valueOf(t: TradeRow, of: string, today: string): string {
  switch (of) {
    case "status": return t.closed ? "closed" : "open";
    case "side": return t.direction;
    case "result": return t.pnl >= 0 ? "up" : "down";
    case "ret": return t.ret <= -0.1 ? "dn10" : t.ret < 0 ? "dn0" : t.ret < 0.1 ? "up0" : "up10";
    case "held": { const d = daysBetween(t.entryDate, t.exitDate ?? today); return d < 7 ? "lt7" : d < 15 ? "7" : d <= 30 ? "15" : "30"; }
    case "exit": return t.closed ? t.exitReason ?? "unknown" : "open";
    case "desk": return t.desk;
    case "channel": return t.source || "unknown";
    case "eplay": return t.earningsPlay === true ? "yes" : t.earningsPlay === false ? "no" : "none";
    case "earn": return t.daysToEarnings === null || t.daysToEarnings === undefined ? "none known" : t.daysToEarnings <= 2 ? "0-2" : t.daysToEarnings <= 7 ? "3-7" : t.daysToEarnings <= 30 ? "8-30" : "31+";
    default: return t.keys?.[of] ?? "unknown";
  }
}

/** The filter groups, in the order shown; a group's choices are the values that occur, in its own order. */
export function tradeGroups(rows: TradeRow[], bands: { conf: Array<{ key: string; label: string }>; cap: Array<{ key: string; label: string }>; short: Array<{ key: string; label: string }>; scores: Array<{ param: string; label: string; bands: Array<{ key: string; label: string }> }>; kind: Record<string, string> }, today: string): GroupDef[] {
  const present = (of: string) => new Set(rows.map((t) => valueOf(t, of, today)));
  const fixed = (param: string, of: string, title: string, opts: Array<[string, string]>, extra: Partial<GroupDef> = {}): GroupDef => {
    const p = present(of);
    return { param, of, title, options: opts.filter(([v]) => p.has(v)).map(([value, label]) => ({ value, label })), ...extra };
  };
  const seen = (param: string, of: string, title: string, label: (v: string) => string = (v) => v, extra: Partial<GroupDef> = {}): GroupDef =>
    ({ param, of, title, options: [...present(of)].sort((a, b) => label(a).localeCompare(label(b))).map((value) => ({ value, label: label(value) })), ...extra });
  const exits = [...present("exit")].filter((v) => v !== "open").sort();
  return [
    // In the Ideas filters' order first (side, card status, confidence, size, short interest, sources), then the trade's own.
    fixed("side", "side", "Side", [["long", "▲ Long"], ["short", "▼ Short"]]),
    fixed("card", "card", "Card status", [["promoted", "Promoted"], ["late", "Late"], ["not_promoted", "Not promoted"], ...[...present("card")].filter((v) => !["promoted", "late", "not_promoted"].includes(v)).map((v) => [v, v.replace(/_/g, " ")] as [string, string])]),
    fixed("conf", "conf", "Confidence", [...bands.conf.map((b) => [b.key, b.label.replace(/^Confidence /, "")] as [string, string]), ["unknown", "unknown"]]),
    fixed("cap", "cap", "Size", [...bands.cap.map((b) => [b.key, b.label] as [string, string]), ["unknown", "unknown"]]),
    fixed("short", "short", "Short interest", bands.short.map((b) => [b.key, b.label.replace(/^Short /, "")] as [string, string])),
    fixed("deal", "deal", "Takeover", DEAL_OPTIONS.map((o) => [o.value, o.label] as [string, string])),
    seen("desk", "desk", "Desk", (v) => v.replace(/^Scout · /, "")),
    seen("hdesk", "desk", "Hide desk", (v) => v.replace(/^Scout · /, ""), { exclude: true }),
    seen("channel", "channel", "Channel"),
    seen("hchannel", "channel", "Hide channel", (v) => v, { exclude: true }),
    seen("sector", "sector", "Sector"),
    seen("kind", "kind", "Kind", (v) => bands.kind[v] ?? v),
    fixed("eplay", "eplay", "Earnings play", [["yes", "yes: the report is the catalyst"], ["no", "no: a report falls in the trade by the way"], ["none", "no report on file"]]),
    fixed("earn", "earn", "Earnings after the card", [["0-2", "0–2 days"], ["3-7", "3–7 days"], ["8-30", "8–30 days"], ["31+", "over 30 days"], ["none known", "none on file"]]),
    fixed("pub", "pub", "Published", [["pre", "before the open"], ["market", "market hours"], ["after", "after the close"], ["weekend", "weekend"]]),
    fixed("wd", "wd", "Weekday published", [["1", "Mon"], ["2", "Tue"], ["3", "Wed"], ["4", "Thu"], ["5", "Fri"], ["0", "Sun"], ["6", "Sat"]]),
    fixed("limit", "limit", "Time limit", [["lt15", "under 15 days"], ["15", "15–30 days"], ["31", "31–60 days"], ["61", "over 60 days"]]),
    fixed("cat", "cat", "Catalyst", [["7", "within 7 days"], ["30", "8–30 days"], ["later", "over 30 days"], ["past", "already past"], ["none", "no date"]]),
    fixed("status", "status", "Trade", [["open", "Open"], ["closed", "Closed"]], { outcome: true }),
    fixed("result", "result", "Result", [["up", "Making money"], ["down", "Losing money"]], { outcome: true }),
    fixed("ret", "ret", "Return", [["dn10", "down 10%+"], ["dn0", "down 0–10%"], ["up0", "up 0–10%"], ["up10", "up 10%+"]], { outcome: true }),
    fixed("held", "held", "Days held", [["lt7", "under 7"], ["7", "7–14"], ["15", "15–30"], ["30", "over 30"]], { outcome: true }),
    fixed("exit", "exit", "Exit", [["open", "still open"], ...exits.map((v) => [v, v.replace(/_/g, " ")] as [string, string])], { outcome: true }),
    ...bands.scores.map((s) => fixed(s.param, s.param, `${s.label[0].toUpperCase()}${s.label.slice(1)}`, s.bands.map((b) => [b.key, b.label] as [string, string]), { scores: true })),
  ].filter((g) => g.options.length > 0);
}

/** Does a trade pass the filters, leaving one group out (for the counts beside that group's choices)? */
function passes(t: TradeRow, f: TradeFilters, groups: GroupDef[], today: string, skip?: string): boolean {
  if (skip !== "days" && f.days !== "all" && daysBetween(t.entryDate, today) > Number(f.days)) return false;
  for (const g of groups) {
    const s = f.sel[g.param];
    if (g.param === skip || !s?.length) continue;
    const hit = s.includes(valueOf(t, g.of, today));
    if (g.exclude ? hit : !hit) return false;
  }
  if (skip !== "symbol" && f.symbol.trim() && !t.symbol.toLowerCase().includes(f.symbol.trim().toLowerCase())) return false;
  return true;
}

/** The trades the filters keep, in the chosen order (ties: latest entry, then latest-published card first). */
export function filterTrades(rows: TradeRow[], f: TradeFilters, groups: GroupDef[], today: string): TradeRow[] {
  const by = (a: TradeRow, b: TradeRow) =>
    f.sort === "published" ? b.cardAt.localeCompare(a.cardAt) : f.sort === "ret" ? b.ret - a.ret : f.sort === "pnl" ? b.pnl - a.pnl : b.entryDate.localeCompare(a.entryDate);
  const tie = (a: TradeRow, b: TradeRow) => b.entryDate.localeCompare(a.entryDate) || b.cardAt.localeCompare(a.cardAt) || b.cardId - a.cardId;
  return rows.filter((t) => passes(t, f, groups, today)).sort((a, b) => (f.rev ? -1 : 1) * (by(a, b) || tie(a, b)));
}

/** How many trades each choice in a group would show, given every other group's filters. */
export function choiceCounts(rows: TradeRow[], f: TradeFilters, groups: GroupDef[], g: GroupDef, today: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of rows) if (passes(t, f, groups, today, g.param)) { const v = valueOf(t, g.of, today); out.set(v, (out.get(v) ?? 0) + 1); }
  return out;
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
export function filtersFromQuery(q: URLSearchParams, groups: GroupDef[]): TradeFilters {
  const days = q.get("pf_days") ?? "all";
  const sort = SORTS.find((s) => s.value === q.get("pf_sort"))?.value ?? "entry";
  const sel: Record<string, string[]> = {};
  for (const g of groups) { const v = (q.get(`pf_${g.param}`) ?? "").split(",").filter((x) => x && g.options.some((o) => o.value === x)); if (v.length) sel[g.param] = v; }
  return { days: PERIODS.some(([d]) => d === days) ? days : "all", sel, symbol: q.get("pf_symbol") ?? "", sort, rev: q.get("pf_rev") === "1" };
}

export function filtersToQuery(f: TradeFilters, q: URLSearchParams): URLSearchParams {
  for (const k of [...q.keys()]) if (k.startsWith("pf_")) q.delete(k);
  if (f.days !== "all") q.set("pf_days", f.days);
  for (const [k, v] of Object.entries(f.sel)) if (v.length) q.set(`pf_${k}`, v.join(","));
  if (f.symbol.trim()) q.set("pf_symbol", f.symbol.trim());
  if (f.sort !== "entry") q.set("pf_sort", f.sort);
  if (f.rev) q.set("pf_rev", "1");
  return q;
}

/** Is anything filtered (the order alone does not count)? */
export const isFiltered = (f: TradeFilters) => f.days !== "all" || !!f.symbol.trim() || Object.values(f.sel).some((v) => v.length);

/* ---------------------------------------------------------------------------------------------------------------- */
/* Optimizer: which filter settings would have given the highest % return on these trades.                          */
/* ---------------------------------------------------------------------------------------------------------------- */

export type Objective = "avg" | "account";
export interface OptimizeOptions { objective: Objective; minTrades: number; maxFilters: number; beam?: number; top?: number }
export interface Found {
  sel: Record<string, string[]>; label: string; trades: number; open: number;
  /** Average return per trade, and the P&L as a share of the start value. */
  avgRet: number; accountRet: number; shareUp: number;
  /** The average return per trade in the earlier and later half of the trades by entry date (a check on luck). */
  earlierAvg: number | null; laterAvg: number | null;
  score: number;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Measures a set of trades the way the optimizer ranks them. */
export function measure(rows: TradeRow[], start: number): Omit<Found, "sel" | "label" | "score"> {
  const byEntry = rows.slice().sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.cardId - b.cardId);
  const half = Math.floor(byEntry.length / 2);
  return {
    trades: rows.length, open: rows.filter((t) => !t.closed).length,
    avgRet: mean(rows.map((t) => t.ret)) ?? 0, accountRet: rows.reduce((a, t) => a + t.pnl, 0) / start, shareUp: rows.length ? rows.filter((t) => t.pnl >= 0).length / rows.length : 0,
    earlierAvg: half ? mean(byEntry.slice(0, half).map((t) => t.ret)) : null, laterAvg: half ? mean(byEntry.slice(half).map((t) => t.ret)) : null,
  };
}

/**
 * Searches combinations of up to `maxFilters` filter choices (one choice per group; a "hide" counts as one) for the
 * highest average return per trade or the highest account return, keeping only sets with at least `minTrades` trades.
 * Only filters known when a card is published are searched (not open/closed, result, return, days held or exit).
 * A beam search: the best `beam` sets at each size are extended by one more choice. In-sample only: it describes the
 * trades so far, and a narrow set that wins here is as likely to be luck as an edge (see earlierAvg / laterAvg).
 */
export function optimize(rows: TradeRow[], groups: GroupDef[], today: string, start: number, o: OptimizeOptions): { base: Found; found: Found[] } {
  const beam = o.beam ?? 25, top = o.top ?? 10;
  const value = new Map(groups.map((g) => [g.param, new Map(rows.map((t) => [t.cardId, valueOf(t, g.of, today)]))]));
  // Only what is known when the card is published: never the trade's own outcome (that would pick the winners by hindsight).
  const conds = groups.filter((g) => !g.outcome).flatMap((g) => g.options.map((op) => ({ g, v: op.value, label: `${g.title}: ${op.label}` })));
  type Cand = { conds: typeof conds; key: string; rows: TradeRow[] };
  const score = (m: ReturnType<typeof measure>) => (o.objective === "avg" ? m.avgRet : m.accountRet);
  const toFound = (c: Cand): Found => {
    const m = measure(c.rows, start);
    const sel: Record<string, string[]> = {};
    for (const x of c.conds) sel[x.g.param] = [x.v];
    return { sel, label: c.conds.map((x) => x.label).join(" + ") || "all trades", score: score(m), ...m };
  };
  const keep = (t: TradeRow, x: (typeof conds)[number]) => { const hit = value.get(x.g.param)!.get(t.cardId) === x.v; return x.g.exclude ? !hit : hit; };

  const seen = new Set<string>();
  const results: Found[] = [];
  let level: Cand[] = [{ conds: [], key: "", rows }];
  // maxFilters 0 means no limit: keep adding filters while any setting still keeps enough trades (at most 12).
  for (let depth = 1; depth <= (o.maxFilters > 0 ? Math.min(12, o.maxFilters) : 12); depth++) {
    const next: Cand[] = [];
    for (const c of level) {
      const usedOf = new Set(c.conds.map((x) => x.g.of)), usedParam = new Set(c.conds.map((x) => x.g.param));
      for (const x of conds) {
        if (usedParam.has(x.g.param) || usedOf.has(x.g.of)) continue;
        const cs = [...c.conds, x].sort((a, b) => `${a.g.param}=${a.v}`.localeCompare(`${b.g.param}=${b.v}`));
        const key = cs.map((y) => `${y.g.param}=${y.v}`).join("&");
        if (seen.has(key)) continue;
        seen.add(key);
        const kept = c.rows.filter((t) => keep(t, x));
        if (kept.length < o.minTrades || kept.length === c.rows.length) continue;
        next.push({ conds: cs, key, rows: kept });
      }
    }
    if (!next.length) break;
    const scored = next.map((c) => ({ c, f: toFound(c) })).sort((a, b) => b.f.score - a.f.score || b.f.trades - a.f.trades);
    results.push(...scored.slice(0, top * 3).map((x) => x.f));
    level = scored.slice(0, beam).map((x) => x.c);
  }
  const base = toFound({ conds: [], key: "", rows });
  // The best overall, without near-duplicates that keep exactly the same trades.
  const out: Found[] = [], same = new Set<string>();
  for (const f of results.sort((a, b) => b.score - a.score || b.trades - a.trades)) {
    const sig = `${f.trades}|${f.avgRet.toFixed(6)}|${f.accountRet.toFixed(6)}`;
    if (same.has(sig)) continue;
    same.add(sig); out.push(f);
    if (out.length >= top) break;
  }
  return { base, found: out };
}
