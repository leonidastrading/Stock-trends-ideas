import AutoRefresh from "@/components/AutoRefresh";
import SetupNotice from "@/components/SetupNotice";
import Ticker from "@/components/Ticker";
import { marketDataFromEnv } from "@/lib/alpaca";
import { hasDatabase } from "@/lib/db";
import { DAYTRADE, daytradeBoard, daytradeSnaps, fadeRows, fadeStats, rankMove, runDaytrade, type DtSnap, type FadeRow } from "@/lib/scout/daytrade";
import { notStock } from "@/lib/scout/st-trending";
import { etLabel, fmtEtAgo } from "@/lib/time";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const pct = (a: number | null, b: number | null) => (a && b ? (b / a - 1) * 100 : null);
const fmt = (x: number | null) => (x === null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(1)}%`);
const cls = (x: number | null) => (x === null ? "muted" : x >= 0 ? "pos" : "neg");
const k = (n: number | null) => (n === null ? "—" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));
const usd = (n: number | null | undefined) => (n ? `$${n.toFixed(2)}` : "—");

/** Daytrade: Stocktwits' trending ten, read every five minutes. */
export default async function DaytradePage() {
  if (!hasDatabase()) return <SetupNotice />;
  const data = marketDataFromEnv();
  let snaps = await daytradeSnaps().catch(() => [] as DtSnap[]);
  // The job rests overnight: opening the page then (or before its first run) takes a reading itself.
  const last = snaps[snaps.length - 1];
  if (!last || Date.now() - Date.parse(last.takenAt) > (DAYTRADE.everyMin + 1) * 60000) {
    const took = await runDaytrade({ data }).catch(() => "");
    if (/^daytrade: [A-Z]/.test(took)) snaps = await daytradeSnaps().catch(() => snaps);
  }
  const board = daytradeBoard(snaps);
  const fades = await fadeRows(90).catch(() => [] as FadeRow[]);
  if (!board.latest) return (<><h1>Daytrade</h1><p className="small muted">Stocktwits&apos; trending ten is read every five minutes; the first reading has not arrived yet.</p><AutoRefresh seconds={60} /></>);

  const syms = [...new Set([...board.rows, ...board.gone].filter((i) => !notStock(i)).map((i) => i.symbol))];
  const live = (syms.length && data?.getSnapshots ? await data.getSnapshots(syms).catch(() => ({})) : {}) as Record<string, { price: number; prevClose: number | null }>;
  const hasBefore = snaps.length > 1;

  return (
    <>
      <AutoRefresh seconds={60} />
      <h1>Daytrade</h1>
      <p className="small secondary">The top ten of <a href="https://stocktwits.com/sentiment" target="_blank" rel="noreferrer">Stocktwits&apos; trending list</a>, read every five minutes. Last read {fmtEtAgo(board.latest.takenAt)}; {board.readsToday} reading{board.readsToday === 1 ? "" : "s"} today. Prices refresh every minute while this page is open.</p>

      <FadeSection rows={fades} />

      <section className="card">
        <h2>Trending now</h2>
        <div className="table-wrap"><table>
          <thead><tr><th className="num">#</th><th>Move</th><th>Stock</th><th className="num">Price</th><th className="num">Today</th><th className="num">Since it joined</th><th>On the list since</th><th className="num">Watchers</th><th>Why it is trending (Stocktwits)</th></tr></thead>
          <tbody>{board.rows.map((r) => {
            const m = rankMove(r.rank, r.rankBefore, hasBefore);
            const foreign = notStock(r);
            const now = live[r.symbol]?.price ?? r.price;
            const today = pct(live[r.symbol]?.prevClose ?? r.prevClose, now);
            const since = pct(r.firstPrice, now);
            return (
              <tr key={r.symbol}>
                <td className="num"><b>{r.rank}</b></td>
                <td className={`small ${m.dir === "up" || m.dir === "new" ? "pos" : m.dir === "down" ? "neg" : "muted"}`} style={{ whiteSpace: "nowrap" }} title="Against the reading five minutes earlier">{m.text || "–"}</td>
                <td>{foreign ? <a className="ticker" href={`https://stocktwits.com/symbol/${encodeURIComponent(r.symbol)}`} target="_blank" rel="noreferrer">{r.symbol}</a> : <Ticker symbol={r.symbol} />}<div className="small muted">{r.name}{foreign ? " · not a US stock" : ""}</div></td>
                <td className="num">{usd(now)}</td>
                <td className={`num ${cls(today)}`}>{fmt(today)}</td>
                <td className={`num ${cls(since)}`} title={r.firstPrice ? `From ${usd(r.firstPrice)} when it joined the list` : "No price when it joined the list"}>{fmt(since)}</td>
                <td className="small" style={{ whiteSpace: "nowrap" }}>{etLabel(r.firstSeen, true)}<div className="muted">{r.reads} of {board.readsToday} readings · best #{r.bestRank}</div></td>
                <td className="num">{k(r.watchers)}</td>
                <td className="small" style={{ minWidth: 260 }}>{r.summary ?? <span className="muted">no summary</span>}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      </section>

      {board.gone.length > 0 && (
        <section className="card">
          <h2>Dropped off today</h2>
          <p className="small muted">On the top ten earlier today and not on it now, latest first.</p>
          <div className="table-wrap"><table>
            <thead><tr><th>Stock</th><th>On the list</th><th className="num">Best</th><th className="num">Price</th><th className="num">Since it joined</th></tr></thead>
            <tbody>{board.gone.map((g) => {
              const now = live[g.symbol]?.price ?? null;
              const since = pct(g.firstPrice, now);
              return (
                <tr key={g.symbol}>
                  <td>{notStock(g) ? g.symbol : <Ticker symbol={g.symbol} />} <span className="small muted">{g.name}</span></td>
                  <td className="small" style={{ whiteSpace: "nowrap" }}>{etLabel(g.firstSeen, true)} to {etLabel(g.lastSeen, true)} <span className="muted">· {g.reads} reading{g.reads === 1 ? "" : "s"}</span></td>
                  <td className="num">#{g.bestRank}</td>
                  <td className="num">{usd(now)}</td>
                  <td className={`num ${cls(since)}`}>{fmt(since)}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </section>
      )}
      <p className="small muted">Trending list and summaries: Stocktwits. Prices: Alpaca (IEX). &quot;Since it joined&quot; is from the price at the first reading today that had the stock in the top ten. Not investment advice.</p>
    </>
  );
}

/** The 9:29 fade (lib/scout/daytrade.ts FADE): today's picks and every settled day, with totals. */
function FadeSection({ rows }: { rows: FadeRow[] }) {
  const settled = rows.filter((r) => r.retPct !== null);
  const groups: Array<[string, FadeRow[]]> = [["All", settled], ["▼ Shorts (gapped up)", settled.filter((r) => r.side === "short")], ["▲ Longs (gapped down)", settled.filter((r) => r.side === "long")], ["$10 and up at the open", settled.filter((r) => (r.entry ?? 0) >= 10)], ["Under $10", settled.filter((r) => (r.entry ?? 0) < 10)]];
  const days = [...new Set(rows.map((r) => r.tradeDate))];
  return (
    <section className="card" id="fade">
      <h2>9:29 fade: the top five, against the pre-market move</h2>
      <p className="small secondary">At 9:29 AM ET (the last reading from 9:24) the first five US stocks on the list are each faded: up from the last close in pre-market, a short; down, a long. In at the official open, out at the official close; settled after 4:20 PM ET. A stock with no trade yet today gets no trade. Paper only, equal weight, before costs and borrow; no cards, never scored.</p>
      {settled.length > 0 && <div className="table-wrap"><table>
        <thead><tr><th></th><th className="num">Trades</th><th className="num">Mean</th><th className="num">Right</th><th className="num">Sum of returns</th></tr></thead>
        <tbody>{groups.map(([label, rs]) => { const s = fadeStats(rs); return (
          <tr key={label}><td>{label}</td><td className="num">{s.n}</td><td className={`num ${cls(s.mean)}`}>{fmt(s.mean)}</td><td className="num">{s.right === null ? "—" : `${Math.round(s.right * 100)}%`}</td><td className={`num ${cls(s.n ? s.sum : null)}`}>{s.n ? fmt(s.sum) : "—"}</td></tr>
        ); })}</tbody>
      </table></div>}
      {days.length ? <div className="table-wrap"><table>
        <thead><tr><th>Day</th><th className="num">#</th><th>Trade</th><th className="num">Pre-market</th><th className="num">Open</th><th className="num">Close</th><th className="num">Result</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={`${r.tradeDate}|${r.symbol}`}>
            <td className="small" style={{ whiteSpace: "nowrap" }}>{r.tradeDate}</td>
            <td className="num">{r.rank}</td>
            <td><b className={r.side === "long" ? "pos" : "neg"}>{r.side === "long" ? "▲ long" : "▼ short"}</b> <Ticker symbol={r.symbol} /></td>
            <td className={`num ${cls(r.gapPct)}`} title={`${usd(r.premarket)} against the last close ${usd(r.prevClose)}`}>{fmt(r.gapPct)}</td>
            <td className="num">{usd(r.entry)}</td>
            <td className="num">{usd(r.exit)}</td>
            <td className={`num ${cls(r.retPct)}`}>{r.retPct !== null ? fmt(r.retPct) : <span className="small muted">{r.note ?? "after the close"}</span>}</td>
          </tr>
        ))}</tbody>
      </table></div> : <p className="small muted">The first picks are made at 9:29 AM ET on the next trading day.</p>}
    </section>
  );
}
