"use client";
/**
 * The Scoreboard's paper portfolio: one set of filters (laid out like the Ideas filters) driving both the equity curve
 * and the table of open and closed trades under it. Filtering happens here in the browser; the applied filters are
 * kept in the page address (pf_…), and whether the panel is open is remembered in this browser. Paper only.
 */
import { useEffect, useMemo, useState } from "react";
import EquityCurve from "./EquityCurve";
import { choiceCounts, equityCurve, filterTrades, filtersFromQuery, filtersToQuery, NO_FILTERS, type Marks, type TradeFilters, type TradeRow } from "@/lib/scout/equity";

const OPEN_KEY = "portfolio-filters-open";
const readFlag = () => { try { return localStorage.getItem(OPEN_KEY) === "1"; } catch { return false; } };
const writeFlag = (v: boolean) => { try { localStorage.setItem(OPEN_KEY, v ? "1" : "0"); } catch { /* storage unavailable */ } };

const GROUPS: Array<{ key: "status" | "side" | "desk" | "source" | "result"; title: string; label?: (v: string) => string }> = [
  { key: "status", title: "Status", label: (v) => (v === "open" ? "Open" : "Closed") },
  { key: "side", title: "Side", label: (v) => (v === "long" ? "Long" : "Short") },
  { key: "result", title: "Result", label: (v) => (v === "up" ? "Making money" : "Losing money") },
  { key: "desk", title: "Desk" },
  { key: "source", title: "Channel" },
];
const PERIODS: Array<[string, string]> = [["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["365", "1 year"], ["all", "All dates"]];

const money = (x: number | null) => (x === null ? "" : `${x < 0 ? "-" : ""}$${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: 0 })}`);
const price = (x: number | null) => (x === null ? "" : `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(2)}%`;
const tone = (x: number | null) => (x === null ? undefined : { color: x >= 0 ? "var(--pos)" : "var(--neg)" });
const reason = (r: string | null) => (r ? r.replace(/_/g, " ") : "");

export default function PaperPortfolio({ trades, marks, start, today }: { trades: TradeRow[]; marks: Marks; start: number; today: string }) {
  const [applied, setApplied] = useState<TradeFilters>(NO_FILTERS);
  const [sel, setSel] = useState<TradeFilters>(NO_FILTERS);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const f = filtersFromQuery(new URLSearchParams(window.location.search));
    setApplied(f); setSel(f); setOpen(readFlag());
  }, []);

  const shown = useMemo(() => filterTrades(trades, applied, today), [trades, applied, today]);
  const curve = useMemo(() => equityCurve(shown, marks, start), [shown, marks, start]);
  const changed = JSON.stringify(sel) !== JSON.stringify(applied);
  const filtered = JSON.stringify({ ...applied, order: "latest" }) !== JSON.stringify(NO_FILTERS);

  const apply = (f: TradeFilters) => {
    setApplied(f); setSel(f);
    const q = filtersToQuery(f, new URLSearchParams(window.location.search)).toString();
    window.history.replaceState(null, "", `${window.location.pathname}${q ? `?${q}` : ""}#portfolio`);
  };
  const toggle = (key: (typeof GROUPS)[number]["key"], v: string) => setSel((o) => ({ ...o, [key]: o[key].includes(v) ? o[key].filter((x) => x !== v) : [...o[key], v] }));

  const openN = shown.filter((t) => !t.closed).length;
  const pnl = shown.reduce((a, t) => a + t.pnl, 0);
  const summary = [
    applied.days !== "all" ? `entered in the last ${applied.days} days` : null,
    ...GROUPS.filter((g) => applied[g.key].length).map((g) => `${g.title.toLowerCase()}: ${applied[g.key].map(g.label ?? ((v) => v)).join(", ")}`),
    applied.symbol.trim() ? `symbol: ${applied.symbol.trim().toUpperCase()}` : null,
  ].filter(Boolean).join(" · ") || "all trades";

  return (
    <div id="portfolio">
      <details className="filters-panel" open={open} onToggle={(e) => { const v = (e.currentTarget as HTMLDetailsElement).open; setOpen(v); writeFlag(v); }}>
        <summary className="filters-summary"><b>Filters</b> <span className="muted">· {summary} · {shown.length} of {trades.length} trades</span></summary>
        <div className="toolbar">
          <span className="filter-links small">
            <span className="filter-title">Entered</span>
            {PERIODS.map(([v, l]) => <button type="button" key={v} className={`chip${sel.days === v ? " active" : ""}`} onClick={() => setSel((o) => ({ ...o, days: v }))}>{l}</button>)}
          </span>
        </div>
        {GROUPS.map((g) => {
          const counts = choiceCounts(trades, applied, today, g.key);
          if (counts.length < 2 && !sel[g.key].length) return null;
          return (
            <div className="toolbar" key={g.key}>
              <span className="filter-links small">
                <span className="filter-title">{g.title}</span>
                <button type="button" className={`chip${sel[g.key].length === 0 ? " active" : ""}`} onClick={() => setSel((o) => ({ ...o, [g.key]: [] }))}>Any</button>
                {counts.map((c) => (
                  <button type="button" key={c.value} aria-pressed={sel[g.key].includes(c.value)} className={`chip${sel[g.key].includes(c.value) ? " active" : ""}`} onClick={() => toggle(g.key, c.value)}>
                    {(g.label ?? ((v: string) => v))(c.value)}<span className="muted"> {c.count}</span>
                  </button>
                ))}
              </span>
            </div>
          );
        })}
        <div className="toolbar">
          <span className="filter-links small">
            <span className="filter-title">Symbol</span>
            <input value={sel.symbol} onChange={(e) => setSel((o) => ({ ...o, symbol: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") apply(sel); }} placeholder="any" style={{ width: 90 }} />
            <span className="filter-title" style={{ marginLeft: 12 }}>Order</span>
            {([["latest", "Latest first"], ["oldest", "Oldest first"]] as const).map(([v, l]) => <button type="button" key={v} className={`chip${sel.order === v ? " active" : ""}`} onClick={() => setSel((o) => ({ ...o, order: v }))}>{l}</button>)}
          </span>
        </div>
        <div className="toolbar filters-actions">
          <button type="button" className="primary" onClick={() => apply(sel)} disabled={!changed}>Apply</button>
          <button type="button" className="chip" onClick={() => apply(NO_FILTERS)}>Clear all</button>
          <span className="small muted">{changed ? "Not applied yet: counts are for the filters now on." : "Tick any number in each group (none = any), then Apply. The curve and the table both follow."}</span>
        </div>
      </details>

      {filtered ? <p className="small secondary" style={{ margin: "6px 0" }}>Filtered: {shown.length} trades ({openN} open), P&amp;L {money(Math.round(pnl))} on the ${start.toLocaleString("en-US")} account; the curve shows only these trades.</p> : null}
      <EquityCurve points={curve} start={start} label={filtered ? "Filtered trades" : "Paper book"} />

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
                <td className="nowrap">{t.cardAtEt}</td>
                <td title={t.title}>{t.desk}{t.source ? <span className="muted"> · {t.source}</span> : null}</td>
                <td><a href={`/chart?symbol=${t.symbol}`}>{t.symbol}</a></td>
                <td>{t.direction === "long" ? "Long" : "Short"}</td>
                <td className="nowrap">{t.entryDate} 9:30 ET</td>
                <td className="num">{price(t.entryPrice)}{t.entryPriceToday !== t.entryPrice ? <span className="muted" title="after splits"> ({price(t.entryPriceToday)})</span> : null}</td>
                <td className="num">{t.shares}{t.sharesToday !== t.shares ? <span className="muted" title="after splits"> ({t.sharesToday})</span> : null}</td>
                <td className="num">{money(t.dollars)}</td>
                <td className="nowrap">{t.closed ? `${t.exitDate} 9:30 ET` : t.dueDate ? <span className="muted">due {t.dueDate}</span> : ""}</td>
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
      <p className="small muted" style={{ margin: "6px 0 0" }}>Paper fills at the open (9:30 AM ET) of the entry and exit sessions. Open trades are marked at the latest close; their P&amp;L and return move until they close. Prices in brackets are after splits.</p>
    </div>
  );
}
