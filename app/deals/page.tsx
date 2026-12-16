import SetupNotice from "@/components/SetupNotice";
import SortableTable from "@/components/SortableTable";
import Ticker from "@/components/Ticker";
import { hasDatabase } from "@/lib/db";
import { DEALS, afterCosts, dealRows, dealStats, type DealRow } from "@/lib/scout/convert-deals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const fmt = (x: number | null) => (x === null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(1)}%`);
const cls = (x: number | null) => (x === null ? "muted" : x >= 0 ? "pos" : "neg");
const usd = (n: number | null) => (n ? `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}` : "—");

/** Convertible deals: variable-price financings shorted on paper for 20 sessions. */
export default async function DealsPage() {
  if (!hasDatabase()) return <SetupNotice />;
  const rows = await dealRows().catch(() => [] as DealRow[]);
  const priced = rows.filter((r) => r.entry !== null);
  const level = (r: DealRow) => r.entryRaw ?? r.entry ?? 0;
  // The how-many-th deal of its company (by filing date), for serial issuers.
  const nth = new Map<string, number>();
  { const count = new Map<string, number>(); for (const r of [...rows].sort((a, b) => a.filed.localeCompare(b.filed))) { const n = (count.get(r.cik) ?? 0) + 1; count.set(r.cik, n); nth.set(r.adsh, n); } }
  const groups: Array<[string, DealRow[]]> = [["All", priced], ["$10 and up at entry", priced.filter((r) => level(r) >= 10)], ["$5 to $10", priced.filter((r) => level(r) >= 5 && level(r) < 10)], ["$1 to $5", priced.filter((r) => level(r) >= 1 && level(r) < 5)], ["Under $1", priced.filter((r) => level(r) < 1)], ["Liquid: $5M+ a day before the deal", priced.filter((r) => (r.advUsd ?? 0) >= 5e6)], ["A company's first deal", priced.filter((r) => nth.get(r.adsh) === 1)], ["Third deal or later", priced.filter((r) => (nth.get(r.adsh) ?? 0) >= 3)], ["8-K (US filers)", priced.filter((r) => r.form.startsWith("8-K"))], ["6-K (foreign filers)", priced.filter((r) => r.form.startsWith("6-K"))]];
  const running = priced.filter((r) => r.exitDate === null);
  const noPrices = rows.filter((r) => r.note).length;
  return (
    <>
      <h1>Convertible deals</h1>
      <p className="small secondary">A company short of cash sells a convertible note (or an equity line) priced off its lowest recent price, so the investor gets more shares the further the stock falls. Each such deal found in SEC 8-K and 6-K filings (full-text search for the variable-price wording, one per company within five days) is shorted on paper at the open after the filing day and bought back at the close of its {DEALS.holdDays}th session. Split-adjusted daily prices from the whole market; the price level is the open as traded. Before costs and borrow (often hard or impossible to borrow on these). No cards, no AI, never scored. The last two years are filled in a month at a time.</p>
      <section className="card">
        <h2>Results</h2>
        <p className="small muted">{rows.length} deals found · {priced.length} with prices · {running.length} still inside their {DEALS.holdDays} sessions{noPrices ? ` · ${noPrices} with no prices after the filing (delisted or renamed)` : ""}. Best and worst: the most the short was up and down during the hold (daily lows and highs).</p>
        <div className="table-wrap"><table>
          <thead><tr><th></th><th className="num">Closed</th><th className="num">Mean</th><th className="num">Mean after costs</th><th className="num">Median</th><th className="num">Right</th><th className="num">Mean best</th><th className="num">Mean worst</th></tr></thead>
          <tbody>{groups.map(([label, rs]) => { const s = dealStats(rs); const a = dealStats(rs, (r) => (r.retPct === null ? null : afterCosts(r.retPct, DEALS.holdDays))); return (
            <tr key={label}><td>{label}</td><td className="num">{s.n}</td><td className={`num ${cls(s.mean)}`}>{fmt(s.mean)}</td><td className={`num ${cls(a.mean)}`}>{fmt(a.mean)}</td><td className={`num ${cls(s.median)}`}>{fmt(s.median)}</td><td className="num">{s.right === null ? "—" : `${Math.round(s.right * 100)}%`}</td><td className="num pos">{fmt(s.best)}</td><td className="num neg">{fmt(s.worst)}</td></tr>
          ); })}</tbody>
        </table></div>
      </section>
      <section className="card">
        <h2>By how long it is held</h2>
        <p className="small muted">The same shorts closed after 5, 10, 20 or 30 sessions. After costs: {DEALS.slippagePct}% slippage and {DEALS.borrowPctYear}% a year borrow, as in the backtest of 938 deals from 2024 (real borrow on these is often far dearer or not available).</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Sessions</th><th className="num">Closed</th><th className="num">Mean</th><th className="num">Mean after costs</th><th className="num">Median after costs</th><th className="num">Right after costs</th></tr></thead>
          <tbody>{([[5, (r: DealRow) => r.ret5], [10, (r: DealRow) => r.ret10], [20, (r: DealRow) => r.retPct], [30, (r: DealRow) => r.ret30]] as Array<[number, (r: DealRow) => number | null]>).map(([n, pick]) => { const s = dealStats(priced, pick); const a = dealStats(priced, (r) => { const x = pick(r); return x === null ? null : afterCosts(x, n); }); return (
            <tr key={n}><td>{n}</td><td className="num">{s.n}</td><td className={`num ${cls(s.mean)}`}>{fmt(s.mean)}</td><td className={`num ${cls(a.mean)}`}>{fmt(a.mean)}</td><td className={`num ${cls(a.median)}`}>{fmt(a.median)}</td><td className="num">{a.right === null ? "—" : `${Math.round(a.right * 100)}%`}</td></tr>
          ); })}</tbody>
        </table></div>
      </section>
      <section className="card">
        <h2>Every deal</h2>
        {rows.length ? <SortableTable
          headers={[{ label: "Filed" }, { label: "Stock" }, { label: "Filing" }, { label: "Deal no.", num: true, title: "The company's how-many-th deal here" }, { label: "$ a day", num: true, title: "Dollar volume a day, 20 sessions before the filing" }, { label: "Entry", num: true, title: "The open after the filing day, as traded" }, { label: "Exit", num: true }, { label: "Result", num: true, title: "Short: gains when the stock falls; running ones at the latest close" }, { label: "Best", num: true }, { label: "Worst", num: true }]}
          rows={rows.slice(0, 1500).map((r) => {
            const now = r.retPct ?? (r.entry && r.last ? Math.round((1 - r.last / r.entry) * 10000) / 100 : null);
            return { key: r.adsh, cells: [
              { node: r.filed, sort: r.filed, className: "small", style: { whiteSpace: "nowrap" } },
              { node: <><Ticker symbol={r.symbol} /><div className="small muted">{r.company}</div></>, sort: r.symbol },
              { node: <a href={r.url} target="_blank" rel="noreferrer">{r.form}</a>, sort: r.form, className: "small", title: `matched ${r.phrase}` },
              { node: nth.get(r.adsh) ?? "—", sort: nth.get(r.adsh) ?? null, className: "num" },
              { node: r.advUsd === null ? "—" : r.advUsd >= 1e6 ? `$${(r.advUsd / 1e6).toFixed(1)}M` : `$${Math.round(r.advUsd / 1e3)}K`, sort: r.advUsd, className: "num small" },
              { node: r.entryDate ? <>{usd(r.entryRaw ?? r.entry)}<div className="small muted">{r.entryDate}</div></> : <span className="small muted">{r.note ?? "next open"}</span>, sort: r.entryRaw ?? r.entry, className: "num" },
              { node: r.exitDate ? <>{usd(r.exit)}<div className="small muted">{r.exitDate}</div></> : r.lastDate ? <span className="small muted">running · {r.lastDate}</span> : "—", sort: r.exitDate, className: "num" },
              { node: <>{fmt(now)}{r.retPct === null && now !== null ? <span className="small muted"> so far</span> : null}</>, sort: now, className: `num ${cls(now)}` },
              { node: fmt(r.best), sort: r.best, className: "num pos" },
              { node: fmt(r.worst), sort: r.worst, className: "num neg" },
            ] };
          })}
        /> : <p className="small muted">The search runs every half hour; the first deals appear after its next run.</p>}
      </section>
    </>
  );
}
