"use client";
/**
 * The portfolio optimizer: which filter settings would have given the highest % return on the trades so far (average
 * return per trade, or the account's return), with a floor on how many trades a setting must keep. Each result shows
 * the earlier and later half of its trades by entry date: a setting that only worked in one half is likely luck.
 * "Use" applies it to the filters above (the curve and the table follow). In-sample and paper only.
 */
import { useEffect, useState } from "react";
import type { Found, Objective, OptimizeOptions } from "@/lib/scout/equity";

const OPEN_KEY = "portfolio-optimizer-open";
const pct = (x: number | null) => (x === null ? "" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(2)}%`);
const tone = (x: number | null) => (x === null ? undefined : { color: x >= 0 ? "var(--pos)" : "var(--neg)" });
const same = (a: Record<string, string[]>, b: Record<string, string[]>) => {
  const norm = (x: Record<string, string[]>) => JSON.stringify(Object.entries(x).filter(([, v]) => v.length).map(([k, v]) => [k, [...v].sort()]).sort());
  return norm(a) === norm(b);
};

export default function PortfolioOptimizer({ run, period, onUse, current }: { run: (o: OptimizeOptions) => { base: Found; found: Found[] }; period: string; onUse: (sel: Record<string, string[]>) => void; current: Record<string, string[]> }) {
  const [objective, setObjective] = useState<Objective>("avg");
  const [minTrades, setMinTrades] = useState(20);
  const [maxFilters, setMaxFilters] = useState(2);
  const [out, setOut] = useState<{ base: Found; found: Found[]; ran: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => { try { setOpen(localStorage.getItem(OPEN_KEY) === "1"); } catch { /* storage unavailable */ } }, []);

  const find = () => {
    setBusy(true);
    // Let the button repaint before the search runs.
    setTimeout(() => {
      const r = run({ objective, minTrades, maxFilters });
      setOut({ ...r, ran: `${objective === "avg" ? "average return per trade" : "account return"}, at least ${minTrades} trades, ${maxFilters ? `up to ${maxFilters} filter${maxFilters === 1 ? "" : "s"}` : "any number of filters"}, entered: ${period.toLowerCase()}` });
      setBusy(false);
    }, 10);
  };
  const chip = <T,>(cur: T, v: T, set: (v: T) => void, label: string) => <button type="button" key={String(v)} className={`chip${cur === v ? " active" : ""}`} onClick={() => set(v)}>{label}</button>;

  return (
    <details className="filters-panel" style={{ marginTop: 8 }} open={open} onToggle={(e) => { const v = (e.currentTarget as HTMLDetailsElement).open; setOpen(v); try { localStorage.setItem(OPEN_KEY, v ? "1" : "0"); } catch { /* storage unavailable */ } }}>
      <summary className="filters-summary"><b>Optimizer</b> <span className="muted">· find the filters with the highest % return so far</span></summary>
      <div className="toolbar"><span className="filter-links small"><span className="filter-title">Highest</span>
        {chip(objective, "avg", setObjective, "Average return per trade")}{chip(objective, "account", setObjective, "Account return")}
      </span></div>
      <div className="toolbar"><span className="filter-links small"><span className="filter-title">At least</span>
        {[10, 20, 30, 50].map((n) => chip(minTrades, n, setMinTrades, `${n} trades`))}
      </span></div>
      <div className="toolbar"><span className="filter-links small"><span className="filter-title">Up to</span>
        {[1, 2, 3, 4, 5, 6].map((n) => chip(maxFilters, n, setMaxFilters, `${n} filter${n === 1 ? "" : "s"}`))}{chip(maxFilters, 0, setMaxFilters, "No limit")}
      </span></div>
      <div className="toolbar filters-actions">
        <button type="button" className="primary" onClick={find} disabled={busy}>{busy ? "Searching…" : "Find best filters"}</button>
        <span className="small muted">Searches the trades entered in the period picked above ({period.toLowerCase()}), using only what is known when a card is published (side, card status, confidence, size, short interest, desk, channel, sector, kind, when it was published, time limit, catalyst, scores). Open trades count at today&apos;s mark.</span>
      </div>
      {out ? (
        <>
          <p className="small secondary" style={{ margin: "8px 0 4px" }}>Ranked by {out.ran}. Baseline, all these trades: {out.base.trades} trades, {pct(out.base.avgRet)} a trade, account {pct(out.base.accountRet)}.</p>
          {out.found.length ? (
            <div className="portfolio-table" style={{ maxHeight: 320 }}>
              <table className="small">
                <thead><tr><th>Filters</th><th className="num">Trades</th><th className="num">Open</th><th className="num">Avg a trade</th><th className="num">Account</th><th className="num">Making money</th><th className="num">Earlier half</th><th className="num">Later half</th><th /></tr></thead>
                <tbody>
                  {out.found.map((r) => {
                    const held = r.earlierAvg !== null && r.laterAvg !== null && r.earlierAvg > 0 && r.laterAvg > 0;
                    return (
                      <tr key={r.label}>
                        <td style={{ whiteSpace: "normal", minWidth: 220 }}>{r.label}</td>
                        <td className="num">{r.trades}</td>
                        <td className="num">{r.open}</td>
                        <td className="num" style={tone(r.avgRet)}>{pct(r.avgRet)}</td>
                        <td className="num" style={tone(r.accountRet)}>{pct(r.accountRet)}</td>
                        <td className="num">{Math.round(r.shareUp * 100)}%</td>
                        <td className="num" style={tone(r.earlierAvg)}>{pct(r.earlierAvg)}</td>
                        <td className="num" style={tone(r.laterAvg)}>{pct(r.laterAvg)}{held ? <span className="muted" title="positive in both halves"> ✓</span> : null}</td>
                        <td><button type="button" className="chip" onClick={() => onUse(r.sel)} disabled={same(r.sel, current)}>{same(r.sel, current) ? "In use" : "Use"}</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="small muted">No filter setting keeps at least {minTrades} trades. Lower the floor or widen the period.</p>}
          <p className="small muted" style={{ margin: "6px 0 0" }}>Fitted to the trades so far: the more filters and the fewer trades, the more a winner here is luck rather than an edge. Trust a setting more when it keeps many trades and is positive in both halves (✓). A description of past paper results, not advice.</p>
        </>
      ) : null}
    </details>
  );
}
