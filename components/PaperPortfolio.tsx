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
            {SORTS.map((s) => <button type="button" key={s.value} className={`chip${f.sort === s.value ? " active" : ""}`} onClick={() => update({ ...f, sort: s.value })}>{s.label}</button>)}
          </span>
        </div>
        <div className="toolbar">
          <span className="filter-links small">
            <span className="filter-title">Order</span>
            {([[false, sort.fwd], [true, sort.rev]] as const).map(([v, l]) => <button type="button" key={String(v)} className={`chip${f.rev === v ? " active" : ""}`} onClick={() => update({ ...f, rev: v })}>{l}</button>)}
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
              <th>Card</th><th>Published</th><th>Desk · channel</th><th>Symbol</th><th>Side</th><th>Entry</th><th className="num">Entry price</th><th className="num">Shares</th><th className="num">Size</th>
              <th>Exit or due</th><th className="num">Exit price</th><th>Status</th><th className="num">Return</th><th className="num">P&amp;L</th><th className="num">vs SPY</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => (
              <tr key={t.cardId}>
                <td><a href={`/cards/${t.cardId}`} title={t.title}>#{t.cardId}</a></td>
                <td>{t.cardAtEt}</td>
                <td title={t.title}>{t.desk}{t.source ? <span className="muted"> · {t.source}</span> : null}</td>
                <td><a href={`/chart?symbol=${t.symbol}`}>{t.symbol}</a></td>
                <td>{t.direction === "long" ? "Long" : "Short"}</td>
                <td title={t.entryBasis}>{t.entryTimeEt ?? `${t.entryDate} 09:30 ET`}{t.entryBasis?.startsWith("live") ? <span className="muted"> live</span> : null}</td>
                <td className="num">{price(t.entryPrice)}{t.entryPriceToday !== t.entryPrice ? <span className="muted" title="after splits"> ({price(t.entryPriceToday)})</span> : null}</td>
                <td className="num">{t.shares}{t.sharesToday !== t.shares ? <span className="muted" title="after splits"> ({t.sharesToday})</span> : null}</td>
                <td className="num">{money(t.dollars)}</td>
                <td>{t.closed ? `${t.exitDate} 9:30 ET` : t.dueDate ? <span className="muted">due {t.dueDate}</span> : ""}</td>
                <td className="num">{t.closed ? price(t.exitPrice) : ""}</td>
                <td>{t.closed ? `Closed${t.exitReason ? `: ${reason(t.exitReason)}` : ""}` : "Open"}{t.note ? <span className="muted" title={t.note}> *</span> : null}</td>
                <td className="num" style={tone(t.ret)}>{pct(t.ret)}</td>
                <td className="num" style={tone(t.pnl)}>{money(t.pnl)}</td>
                <td className="num" style={tone(t.pnlVsSpy)}>{money(t.pnlVsSpy)}</td>
              </tr>
            ))}
            {!shown.length ? <tr><td colSpan={15} className="muted">No trades match these filters.</td></tr> : null}
          </tbody>
        </table>
      </div>
      <p className="small muted" style={{ margin: "6px 0 0" }}>Entry: a card written while the market is open enters that minute at the live price (marked live); one written outside the session enters at the next open (09:30 ET). Exits are at the open. Open trades are marked at the latest close; their P&amp;L and return move until they close. Prices in brackets are after splits.</p>
    </div>
  );
}
