import AutoRefresh from "@/components/AutoRefresh";
import SetupNotice from "@/components/SetupNotice";
import SortableTable from "@/components/SortableTable";
import Sparkline from "@/components/Sparkline";
import Ticker from "@/components/Ticker";
import { marketDataFromEnv } from "@/lib/alpaca";
import { hasDatabase } from "@/lib/db";
import { DAYTRADE, daytradeBoard, daytradeSnaps, fadeReturn, fadeRows, fadeStats, rankMove, runDaytrade, type DtSnap, type FadeRow } from "@/lib/scout/daytrade";
import { notStock } from "@/lib/scout/st-trending";
import { etLabel, fmtEtAgo, toEt } from "@/lib/time";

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
  const fadeLive = await liveFades(fades, data, live).catch(() => ({} as Record<string, FadeLive>));

  return (
    <>
      <AutoRefresh seconds={60} />
      <h1>Daytrade</h1>
      <p className="small secondary">The top ten of <a href="https://stocktwits.com/sentiment" target="_blank" rel="noreferrer">Stocktwits&apos; trending list</a>, read every five minutes. Last read {fmtEtAgo(board.latest.takenAt)}; {board.readsToday} reading{board.readsToday === 1 ? "" : "s"} today. Prices refresh every minute while this page is open.</p>

      <FadeSection rows={fades} live={fadeLive} />

      <section className="card">
        <h2>Trending now</h2>
        <SortableTable
          headers={[{ label: "#", num: true }, { label: "Move", title: "Against the reading five minutes earlier; click to sort" }, { label: "Stock" }, { label: "Price", num: true }, { label: "Today", num: true }, { label: "Since it joined", num: true }, { label: "On the list since" }, { label: "Watchers", num: true }, { label: "Why it is trending (Stocktwits)" }]}
          rows={board.rows.map((r) => {
            const m = rankMove(r.rank, r.rankBefore, hasBefore);
            const foreign = notStock(r);
            const now = live[r.symbol]?.price ?? r.price;
            const today = pct(live[r.symbol]?.prevClose ?? r.prevClose, now);
            const since = pct(r.firstPrice, now);
            return { key: r.symbol, cells: [
              { node: <b>{r.rank}</b>, sort: r.rank, className: "num" },
              { node: m.text || "–", sort: m.dir === "new" ? 99 : r.rankBefore === null ? null : r.rankBefore - r.rank, className: `small ${m.dir === "up" || m.dir === "new" ? "pos" : m.dir === "down" ? "neg" : "muted"}`, style: { whiteSpace: "nowrap" } },
              { node: <>{foreign ? <a className="ticker" href={`https://stocktwits.com/symbol/${encodeURIComponent(r.symbol)}`} target="_blank" rel="noreferrer">{r.symbol}</a> : <Ticker symbol={r.symbol} />}<div className="small muted">{r.name}{foreign ? " · not a US stock" : ""}</div></>, sort: r.symbol },
              { node: usd(now), sort: now, className: "num" },
              { node: fmt(today), sort: today, className: `num ${cls(today)}` },
              { node: fmt(since), sort: since, className: `num ${cls(since)}`, title: r.firstPrice ? `From ${usd(r.firstPrice)} when it joined the list` : "No price when it joined the list" },
              { node: <>{etLabel(r.firstSeen, true)}<div className="muted">{r.reads} of {board.readsToday} readings · best #{r.bestRank}</div></>, sort: r.firstSeen, className: "small", style: { whiteSpace: "nowrap" } },
              { node: k(r.watchers), sort: r.watchers, className: "num" },
              { node: r.summary ?? <span className="muted">no summary</span>, sort: r.summary, className: "small", style: { minWidth: 260 } },
            ] };
          })}
        />
      </section>

      {board.gone.length > 0 && (
        <section className="card">
          <h2>Dropped off today</h2>
          <p className="small muted">On the top ten earlier today and not on it now, latest first.</p>
          <SortableTable
            headers={[{ label: "Stock" }, { label: "On the list" }, { label: "Best", num: true }, { label: "Price", num: true }, { label: "Since it joined", num: true }]}
            rows={board.gone.map((g) => {
              const now = live[g.symbol]?.price ?? null;
              const since = pct(g.firstPrice, now);
              return { key: g.symbol, cells: [
                { node: <>{notStock(g) ? g.symbol : <Ticker symbol={g.symbol} />} <span className="small muted">{g.name}</span></>, sort: g.symbol },
                { node: <>{etLabel(g.firstSeen, true)} to {etLabel(g.lastSeen, true)} <span className="muted">· {g.reads} reading{g.reads === 1 ? "" : "s"}</span></>, sort: g.lastSeen, className: "small", style: { whiteSpace: "nowrap" } },
                { node: `#${g.bestRank}`, sort: g.bestRank, className: "num" },
                { node: usd(now), sort: now, className: "num" },
                { node: fmt(since), sort: since, className: `num ${cls(since)}` },
              ] };
            })}
          />
        </section>
      )}
      <p className="small muted">Trending list and summaries: Stocktwits. Prices: Alpaca (IEX). &quot;Since it joined&quot; is from the price at the first reading today that had the stock in the top ten. Not investment advice.</p>
    </>
  );
}

/** The 9:29 fade (lib/scout/daytrade.ts FADE): today's picks and every settled day, with totals. */
type FadeLive = { entry: number; now: number; retPct: number; closes: number[] };

/**
 * Today's unsettled fades while they run, read only when the page loads (nothing stored): the 9:30 open from the whole
 * market's first minute (once 15 minutes old; before that IEX's first minute), the latest IEX trade as the price now,
 * and IEX's minute closes since 9:30 for the line.
 */
async function liveFades(rows: FadeRow[], data: ReturnType<typeof marketDataFromEnv>, snaps: Record<string, { price: number }>): Promise<Record<string, FadeLive>> {
  const now = new Date(), et = toEt(now);
  const open = rows.filter((r) => r.retPct === null && !r.note && r.tradeDate === et.date);
  if (!open.length || !data?.getMinuteBars || et.minutes < 9 * 60 + 30) return {};
  const at930 = new Date(Math.floor((now.getTime() - (et.minutes - (9 * 60 + 30)) * 60000) / 60000) * 60000);
  const cut = et.minutes >= 16 * 60 ? new Date(at930.getTime() + 390 * 60000) : now;
  const out: Record<string, FadeLive> = {};
  await Promise.all(open.map(async (r) => {
    const [iex, sip] = await Promise.all([
      data.getMinuteBars!(r.symbol, at930, cut, "iex").catch(() => []),
      r.entry !== null ? Promise.resolve([]) : data.getMinuteBars!(r.symbol, at930, new Date(at930.getTime() + 60000), "sip").catch(() => []),
    ]);
    const entry = r.entry ?? sip.find((b) => Date.parse(b.t) === at930.getTime())?.o ?? iex[0]?.o;
    const px = (et.minutes < 16 * 60 ? snaps[r.symbol]?.price : undefined) ?? iex.at(-1)?.c;
    if (!entry || !px) return;
    out[r.symbol] = { entry, now: px, retPct: Math.round(fadeReturn(r.side, entry, px) * 100) / 100, closes: [entry, ...iex.map((b) => b.c)] };
  }));
  return out;
}

const lastRet = (r: FadeRow) => (r.entry && r.last ? Math.round(fadeReturn(r.side, r.entry, r.last) * 100) / 100 : null);

function FadeSection({ rows, live }: { rows: FadeRow[]; live: Record<string, FadeLive> }) {
  const settled = rows.filter((r) => r.retPct !== null);
  const groups: Array<[string, FadeRow[]]> = [["All", settled], ["▼ Shorts (gapped up)", settled.filter((r) => r.side === "short")], ["▲ Longs (gapped down)", settled.filter((r) => r.side === "long")], ["$10 and up at the open", settled.filter((r) => (r.entry ?? 0) >= 10)], ["Under $10", settled.filter((r) => (r.entry ?? 0) < 10)]];
  const days = [...new Set(rows.map((r) => r.tradeDate))];
  return (
    <section className="card" id="fade">
      <h2>9:29 fade: the top five, against the pre-market move</h2>
      <p className="small secondary">At 9:29 AM ET (the last reading from 9:24) the first five US stocks on the list are each faded: up from the last close in pre-market, a short; down, a long. In at the 9:30 open (stored about 9:47 from the whole market's first minute; the official open if that is missing), out at the official 4:00 close; the price and the best and worst so far are stored with every reading, and the day settles after 4:20 PM ET. Pre-market price: the latest IEX trade today, else the whole market's latest pre-market minute; a stock with neither gets no trade. Paper only, equal weight, before costs and borrow; no cards, never scored.</p>
      {rows.some((r) => r.retPct !== null || r.entry !== null) && <div className="table-wrap"><table>
        <thead><tr><th></th><th className="num">Trades</th><th className="num">Mean</th><th className="num">Right</th><th className="num">Sum of returns</th></tr></thead>
        <tbody>{groups.map(([label, rs]) => { const s = fadeStats(rs); return (
          <tr key={label}><td>{label}</td><td className="num">{s.n}</td><td className={`num ${cls(s.mean)}`}>{fmt(s.mean)}</td><td className="num">{s.right === null ? "—" : `${Math.round(s.right * 100)}%`}</td><td className={`num ${cls(s.n ? s.sum : null)}`}>{s.n ? fmt(s.sum) : "—"}</td></tr>
        ); })}
        {(() => { const run = rows.filter((r) => r.retPct === null && !r.note).map((r) => live[r.symbol]?.retPct ?? lastRet(r)).filter((x): x is number => x !== null); if (!run.length) return null; const sum = run.reduce((a, b) => a + b, 0); return (
          <tr title="today's trades still open, at the price when the page loaded (not in the rows above until they settle after 4:20 PM ET)"><td><i>Today, running</i></td><td className="num">{run.length}</td><td className={`num ${cls(sum / run.length)}`}>{fmt(sum / run.length)} now</td><td className="num">{Math.round((run.filter((x) => x > 0).length / run.length) * 100)}%</td><td className={`num ${cls(sum)}`}>{fmt(sum)}</td></tr>
        ); })()}</tbody>
      </table></div>}
      {days.length ? <div className="table-wrap"><table>
        <thead><tr><th>Day</th><th className="num">#</th><th>Trade</th><th className="num">Pre-market</th><th className="num">Open</th><th className="num">Close</th><th className="num" title="the best and worst the trade has been since the open (minute highs and lows)">Best · worst</th><th className="num">Result</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={`${r.tradeDate}|${r.symbol}`}>
            <td className="small" style={{ whiteSpace: "nowrap" }}>{r.tradeDate}</td>
            <td className="num">{r.rank}</td>
            <td><b className={r.side === "long" ? "pos" : "neg"}>{r.side === "long" ? "▲ long" : "▼ short"}</b> <Ticker symbol={r.symbol} /></td>
            <td className={`num ${cls(r.gapPct)}`} title={`${usd(r.premarket)} against the last close ${usd(r.prevClose)}`}>{fmt(r.gapPct)}</td>
            <td className="num">{r.entry ? <span title={r.exit ? "entry: the 9:30 open" : "entry stored at the 9:30 open (the whole market's first minute)"}>{usd(r.entry)}</span> : live[r.symbol] ? <span className="muted" title="the 9:30 open as read now (IEX); the whole market's is stored about 9:47">{usd(live[r.symbol].entry)}</span> : "—"}</td>
            <td className="num">{r.exit ? usd(r.exit) : live[r.symbol] ? <span className="small muted" title="latest trade (IEX) when the page loaded">now {usd(live[r.symbol].now)}</span> : r.last ? <span className="small muted" title={`last stored ${r.lastAt ? etLabel(r.lastAt) : ""}`}>last {usd(r.last)}</span> : "—"}</td>
            <td className="num small" style={{ whiteSpace: "nowrap" }}>{r.best === null ? "—" : <><span className="pos">{fmt(r.best)}</span> · <span className="neg">{fmt(r.worst)}</span></>}</td>
            <td className={`num ${cls(r.retPct ?? live[r.symbol]?.retPct ?? lastRet(r))}`} style={{ whiteSpace: "nowrap" }}>{r.retPct !== null ? fmt(r.retPct) : live[r.symbol] && !r.note
              ? <span title="paper P&L so far at the price when the page loaded (settled after 4:20 PM ET)">{fmt(live[r.symbol].retPct)} now<Sparkline closes={r.side === "short" ? live[r.symbol].closes.map((c) => -c) : live[r.symbol].closes} /></span>
              : lastRet(r) !== null ? <span title="at the last stored price (settled after 4:20 PM ET)">{fmt(lastRet(r))} so far</span>
              : <span className="small muted">{r.note ?? "after the close"}</span>}</td>
          </tr>
        ))}</tbody>
      </table></div> : <p className="small muted">The first picks are made at 9:29 AM ET on the next trading day.</p>}
    </section>
  );
}
