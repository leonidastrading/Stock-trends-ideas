"use client";
/**
 * The Scoreboard's paper portfolio: one set of filters (the Ideas filters' groups and bands, plus the trade's own)
 * driving both the equity curve and the table of open and closed trades under it. Every click applies at once: the
 * curve and the table redraw in the browser, with no Apply and no reload. The filters are kept in the page address
 * (pf_…); whether the panel and its Scores section are open is remembered in this browser. Paper only.
 */
import { useEffect, useMemo, useState } from "react";
import EquityCurve from "./EquityCurve";
import { choiceCounts, equityCurve, filterTrades, filtersFromQuery, filtersToQuery, isFiltered, NO_FILTERS, optimize, PERIODS, SORTS, type GroupDef, type Marks, type TradeFilters, type TradeRow } from "@/lib/scout/equity";
import Optimizer from "./PortfolioOptimizer";

const OPEN_KEY = "portfolio-filters-open", SCORES_KEY = "portfolio-scores-open";
const readFlag = (k: string, dflt = false) => { try { const v = localStorage.getItem(k); return v === null ? dflt : v === "1"; } catch { return dflt; } };
const writeFlag = (k: string, v: boolean) => { try { localStorage.setItem(k, v ? "1" : "0"); } catch { /* storage unavailable */ } };

const money = (x: number | null) => (x === null ? "" : `${x < 0 ? "-" : ""}$${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: 0 })}`);
const price = (x: number | null) => (x === null ? "" : `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(2)}%`;
const tone = (x: number | null) => (x === null ? undefined : { color: x >= 0 ? "var(--pos)" : "var(--neg)" });
const reason = (r: string | null) => (r ? r.replace(/_/g, " ") : "");

interface Column { key: string; label: string; num?: boolean; sort: (t: TradeRow) => string | number | null; cell: (t: TradeRow) => React.ReactNode; tone?: (t: TradeRow) => number | null; title?: (t: TradeRow) => string | undefined }

const status = (t: TradeRow) => (t.closed ? `Closed${t.exitReason ? `: ${reason(t.exitReason)}` : ""}` : "Open");
const COLUMNS: Column[] = [
  { key: "card", label: "Card", sort: (t) => t.cardId, cell: (t) => <a href={`/cards/${t.cardId}`} title={t.title}>#{t.cardId}</a> },
  { key: "symbol", label: "Symbol", sort: (t) => t.symbol, cell: (t) => <a href={`/chart?symbol=${t.symbol}`}>{t.symbol}</a> },
  { key: "side", label: "Side", sort: (t) => t.direction, cell: (t) => (t.direction === "long" ? <span style={{ color: "var(--pos)" }}>Long</span> : <span style={{ color: "var(--neg)" }}>Short</span>) },
  { key: "status", label: "Status", sort: (t) => status(t), cell: (t) => <>{status(t)}{t.note ? <span className="muted" title={t.note}> *</span> : null}</> },
  { key: "ret", label: "Return", num: true, sort: (t) => t.ret, cell: (t) => pct(t.ret), tone: (t) => t.ret },
  { key: "runup", label: "Best run-up", num: true, sort: (t) => t.maxGainPct ?? null, cell: (t) => (t.maxGainPct === null || t.maxGainPct === undefined ? "" : pct(t.maxGainPct / 100)), tone: (t) => t.maxGainPct ?? null, title: (t) => (t.maxGainDate ? `Best since entry, on ${t.maxGainDate}: the intraday high for a long, the low for a short` : "Not measured yet") },
  { key: "dd", label: "Worst DD", num: true, sort: (t) => t.maxLossPct ?? null, cell: (t) => (t.maxLossPct === null || t.maxLossPct === undefined ? "" : pct(t.maxLossPct / 100)), tone: (t) => (t.maxLossPct ? t.maxLossPct : null), title: (t) => (t.maxLossDate ? `Worst since entry, on ${t.maxLossDate}: the intraday low for a long, the high for a short` : "Not measured yet") },
  { key: "ten", label: "10% first", sort: (t) => (t.firstTen?.hit === "gain" ? 2 : t.firstTen?.hit === "both" ? 1 : t.firstTen?.hit === "loss" ? -1 : t.firstTen ? 0 : null),
    cell: (t) => (t.firstTen?.hit === "gain" ? <span style={{ color: "var(--pos)" }}>+10% first</span> : t.firstTen?.hit === "loss" ? <span style={{ color: "var(--neg)" }}>−10% first</span> : t.firstTen?.hit === "both" ? <span className="muted">both, same day</span> : <span className="muted">neither yet</span>),
    title: (t) => (t.firstTen?.date ? `Reached on ${t.firstTen.date}. Up 10% before down 10% (or the reverse) from the entry through the latest close, ignoring the exit; daily highs and lows, so a day that reached both cannot be ordered` : "Not up 10% or down 10% since entry (through the latest close, ignoring the exit)") },
  { key: "pnl", label: "P&L", num: true, sort: (t) => t.pnl, cell: (t) => money(t.pnl), tone: (t) => t.pnl },
  { key: "vsspy", label: "vs SPY", num: true, sort: (t) => t.pnlVsSpy, cell: (t) => money(t.pnlVsSpy), tone: (t) => t.pnlVsSpy },
  { key: "earn", label: "Days to earnings", num: true, sort: (t) => t.daysToEarnings ?? null, cell: (t) => (t.daysToEarnings === null || t.daysToEarnings === undefined ? <span className="muted">none</span> : <span className={t.daysToEarnings <= 7 && t.earningsPlay === false ? "tag warn" : undefined}>{t.daysToEarnings}{t.earningsPlay ? <span className="muted"> play</span> : null}</span>), title: (t) => (t.earningsReport ? `Days from the card being written to its next earnings report (${t.earningsReport}); ${t.earningsPlay ? "the report is the card's catalyst" : "the report is not the card's catalyst"}` : "No earnings report on file after the card") },
  { key: "published", label: "Published", sort: (t) => t.cardAt, cell: (t) => t.cardAtEt },
  { key: "desk", label: "Desk · channel", sort: (t) => `${t.desk} ${t.source}`, cell: (t) => <>{t.desk}{t.source ? <span className="muted"> · {t.source}</span> : null}</>, title: (t) => t.title },
  { key: "entry", label: "Entry", sort: (t) => t.entryTimeEt ?? t.entryDate, cell: (t) => <>{t.entryTimeEt ?? `${t.entryDate} 09:30 ET`}{t.entryBasis?.startsWith("live") ? <span className="muted"> live</span> : null}</>, title: (t) => t.entryBasis },
  { key: "entryprice", label: "Entry price", num: true, sort: (t) => t.entryPrice, cell: (t) => <>{price(t.entryPrice)}{t.entryPriceToday !== t.entryPrice ? <span className="muted" title="after splits"> ({price(t.entryPriceToday)})</span> : null}</> },
  { key: "shares", label: "Shares", num: true, sort: (t) => t.shares, cell: (t) => <>{t.shares}{t.sharesToday !== t.shares ? <span className="muted" title="after splits"> ({t.sharesToday})</span> : null}</> },
  { key: "size", label: "Size", num: true, sort: (t) => t.dollars, cell: (t) => money(t.dollars) },
  { key: "exit", label: "Exit or due", sort: (t) => t.exitDate ?? t.dueDate, cell: (t) => (t.closed ? `${t.exitDate} 9:30 ET` : t.dueDate ? <span className="muted">due {t.dueDate}</span> : "") },
  { key: "exitprice", label: "Exit price", num: true, sort: (t) => (t.closed ? t.exitPrice : null), cell: (t) => (t.closed ? price(t.exitPrice) : "") },
];

/** Pure: the rows in a column's order; empty values go last either way. */
export function sortRows(rows: TradeRow[], s: { key: string; dir: "asc" | "desc" } | null): TradeRow[] {
  const c = s && COLUMNS.find((x) => x.key === s.key);
  if (!c || !s) return rows;
  const sign = s.dir === "asc" ? 1 : -1;
  return rows.slice().sort((a, b) => {
    const x = c.sort(a), y = c.sort(b);
    if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
    if (y === null || y === undefined) return -1;
    return sign * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y)));
  });
}

export default function PaperPortfolio({ trades, marks, start, today, groups }: { trades: TradeRow[]; marks: Marks; start: number; today: string; groups: GroupDef[] }) {
  const [f, setF] = useState<TradeFilters>(NO_FILTERS);
  const [open, setOpen] = useState(false);
  const [scoresOpen, setScoresOpen] = useState(true);
  useEffect(() => {
    const init = filtersFromQuery(new URLSearchParams(window.location.search), groups);
    setF(init); setOpen(readFlag(OPEN_KEY));
    setScoresOpen(readFlag(SCORES_KEY, true) || groups.some((g) => g.scores && init.sel[g.param]?.length));
  }, [groups]);

  // Every change applies at once, and the address follows (without a reload) so the view can be shared.
  const update = (next: TradeFilters) => {
    setF(next);
    const q = filtersToQuery(next, new URLSearchParams(window.location.search)).toString();
    window.history.replaceState(null, "", `${window.location.pathname}${q ? `?${q}` : ""}${window.location.hash}`);
  };
  const toggle = (g: GroupDef, v: string) => { const cur = f.sel[g.param] ?? []; update({ ...f, sel: { ...f.sel, [g.param]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] } }); };

  const shown = useMemo(() => filterTrades(trades, f, groups, today), [trades, f, groups, today]);
  // Clicking a column header sorts the table only (the curve does not depend on order); the filters' own order applies until then.
  const [tableSort, setTableSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  const sortBy = (c: Column) => setTableSort((cur) => (cur?.key === c.key ? { key: c.key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key: c.key, dir: c.num ? "desc" : "asc" }));
  const rows = useMemo(() => sortRows(shown, tableSort), [shown, tableSort]);
  const curve = useMemo(() => equityCurve(shown, marks, start), [shown, marks, start]);
  const filtered = isFiltered(f);
  const openN = shown.filter((t) => !t.closed).length;
  const pnl = shown.reduce((a, t) => a + t.pnl, 0);
  const wins = shown.filter((t) => t.pnl >= 0).length;
  const summary = [
    f.days !== "all" ? `entered in the last ${f.days} days` : null,
    ...groups.filter((g) => f.sel[g.param]?.length).map((g) => `${g.exclude ? "hiding" : g.title.toLowerCase()}: ${f.sel[g.param].map((v) => g.options.find((o) => o.value === v)?.label ?? v).join(", ")}`),
    f.symbol.trim() ? `symbol: ${f.symbol.trim().toUpperCase()}` : null,
  ].filter(Boolean).join(" · ") || "all trades";
  const sort = SORTS.find((s) => s.value === f.sort) ?? SORTS[0];

  const chips = (g: GroupDef) => {
    const counts = choiceCounts(trades, f, groups, g, today);
    const sel = f.sel[g.param] ?? [];
    return (
      <div className="toolbar" key={g.param}>
        <span className="filter-links small">
          <span className="filter-title">{g.title}</span>
          <button type="button" className={`chip${sel.length === 0 ? " active" : ""}`} onClick={() => update({ ...f, sel: { ...f.sel, [g.param]: [] } })}>{g.exclude ? "None" : "Any"}</button>
          {g.options.map((o) => (
            <button type="button" key={o.value} aria-pressed={sel.includes(o.value)} className={`chip${sel.includes(o.value) ? (g.exclude ? " active excluded" : " active") : ""}`} onClick={() => toggle(g, o.value)} title={g.exclude ? "Leave these trades out" : undefined}>
              {g.exclude && sel.includes(o.value) ? "✕ " : ""}{o.label}<span className="muted"> {counts.get(o.value) ?? 0}</span>
            </button>
          ))}
        </span>
      </div>
    );
  };

  return (
    <div id="portfolio">
      <details className="filters-panel" open={open} onToggle={(e) => { const v = (e.currentTarget as HTMLDetailsElement).open; setOpen(v); writeFlag(OPEN_KEY, v); }}>
        <summary className="filters-summary"><b>Filters</b> <span className="muted">· {summary} · {shown.length} of {trades.length} trades</span></summary>
        <div className="toolbar">
          <span className="filter-links small">
            <span className="filter-title">Entered</span>
            {PERIODS.map(([v, l]) => <button type="button" key={v} className={`chip${f.days === v ? " active" : ""}`} onClick={() => update({ ...f, days: v })}>{l}</button>)}
          </span>
        </div>
        <div className="toolbar">
          <span className="filter-links small">
            <span className="filter-title">Sort by</span>
            {SORTS.map((s) => <button type="button" key={s.value} className={`chip${f.sort === s.value ? " active" : ""}`} onClick={() => { setTableSort(null); update({ ...f, sort: s.value }); }}>{s.label}</button>)}
          </span>
        </div>
        <div className="toolbar">
          <span className="filter-links small">
            <span className="filter-title">Order</span>
            {([[false, sort.fwd], [true, sort.rev]] as const).map(([v, l]) => <button type="button" key={String(v)} className={`chip${f.rev === v ? " active" : ""}`} onClick={() => { setTableSort(null); update({ ...f, rev: v }); }}>{l}</button>)}
          </span>
        </div>
        {groups.filter((g) => !g.scores).map(chips)}
        <div className="toolbar">
          <span className="filter-links small">
            <span className="filter-title">Symbol</span>
            <input value={f.symbol} onChange={(e) => update({ ...f, symbol: e.target.value })} placeholder="any" style={{ width: 90 }} />
          </span>
        </div>
        {groups.some((g) => g.scores) ? (
          <details className="score-filters" open={scoresOpen} onToggle={(e) => { const v = (e.currentTarget as HTMLDetailsElement).open; setScoresOpen(v); writeFlag(SCORES_KEY, v); }}>
            <summary className="small">Scores: novelty, materiality, evidence, early, rank{groups.some((g) => g.scores && f.sel[g.param]?.length) ? ` (${groups.filter((g) => g.scores && f.sel[g.param]?.length).length} on)` : ""}</summary>
            {groups.filter((g) => g.scores).map(chips)}
          </details>
        ) : null}
        <div className="toolbar filters-actions">
          <button type="button" className="chip" onClick={() => update(NO_FILTERS)} disabled={!filtered && f.sort === "entry" && !f.rev}>Clear all</button>
          <span className="small muted">Tick any number in each group (none = any). The curve and the table update as you click; the counts are for the other filters now on.</span>
        </div>
      </details>

      <Optimizer run={(o) => optimize(filterTrades(trades, { ...NO_FILTERS, days: f.days }, groups, today), groups, today, start, o)} period={PERIODS.find(([d]) => d === f.days)?.[1] ?? "All dates"} onUse={(sel) => update({ ...f, sel })} current={f.sel} />

      {filtered ? <p className="small secondary" style={{ margin: "6px 0" }}>Filtered: {shown.length} trades ({openN} open, {shown.length ? Math.round((wins / shown.length) * 100) : 0}% making money), P&amp;L {money(Math.round(pnl))} on the ${start.toLocaleString("en-US")} account; the curve shows only these trades.</p> : null}
      <EquityCurve points={curve} start={start} label={filtered ? "Filtered trades" : "Scout"} />

      <div className="portfolio-table">
        <table className="small">
          <thead>
            <tr>
              {COLUMNS.map((c) => {
                const on = tableSort?.key === c.key;
                return (
                  <th key={c.key} className={c.num ? "num" : undefined} aria-sort={on ? (tableSort!.dir === "asc" ? "ascending" : "descending") : "none"}>
                    <button type="button" className="th-sort" onClick={() => sortBy(c)} title={`Sort by ${c.label.toLowerCase()}`}>
                      {c.label}<span className={on ? "" : "muted"}>{on ? (tableSort!.dir === "asc" ? " ▲" : " ▼") : " ↕"}</span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => <tr key={t.cardId}>{COLUMNS.map((c) => <td key={c.key} className={c.num ? "num" : undefined} style={c.tone ? tone(c.tone(t)) : undefined} title={c.title?.(t)}>{c.cell(t)}</td>)}</tr>)}
            {!rows.length ? <tr><td colSpan={COLUMNS.length} className="muted">No trades match these filters.</td></tr> : null}
          </tbody>
        </table>
      </div>
      <p className="small muted" style={{ margin: "6px 0 0" }}>Entry: a card written while the market is open enters that minute at the live price (marked live); one written outside the session enters at the next open (09:30 ET). Exits are at the open. Open trades are marked at the latest close; their P&amp;L and return move until they close. Prices in brackets are after splits.</p>
    </div>
  );
}
