import SetupNotice from "@/components/SetupNotice";
import StockChart from "@/components/StockChart";
import { hasDatabase } from "@/lib/db";
import { MARKET_CALL, marketCalls, type MarketCall } from "@/lib/scout/market-call";
import { etLabel, toEt } from "@/lib/time";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const fmt = (x: number | null) => (x === null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}%`);
const cls = (x: number | null) => (x === null ? "muted" : x >= 0 ? "pos" : "neg");
const rate = (xs: MarketCall[]) => { const s = xs.filter((c) => c.right !== null); return s.length ? `${s.filter((c) => c.right).length} of ${s.length} (${Math.round((s.filter((c) => c.right).length / s.length) * 100)}%)` : "—"; };

/** Market call: the AI's 10 AM call on SPY's close, and its record. */
export default async function MarketCallPage() {
  if (!hasDatabase()) return <SetupNotice />;
  const calls = await marketCalls().catch(() => [] as MarketCall[]);
  const today = toEt(new Date()).date;
  const now = calls.find((c) => c.tradeDate === today) ?? null;
  const scored = calls.filter((c) => c.right !== null);
  // The plain baseline: how often SPY simply closed above its 10 AM price on the same days.
  const upDays = scored.filter((c) => (c.movePct ?? 0) > 0).length;
  const groups: Array<[string, MarketCall[]]> = [["All", scored], ["Called above", scored.filter((c) => c.call === "above")], ["Called below", scored.filter((c) => c.call === "below")], ["Confidence 65+", scored.filter((c) => c.confidence >= 65)], ["Confidence under 65", scored.filter((c) => c.confidence < 65)]];
  return (
    <>
      <h1>Market call</h1>
      <p className="small secondary">About 10 AM ET each trading day the AI reads the market news of the last day, SPY&apos;s intraday chart (5-minute bars since the open, with pre-market) and its daily chart (moving averages, recent range, the last weeks), and calls whether SPY closes above or below its price at that moment. SPY stands in for the S&amp;P 500: the free feeds have no live index quote, and SPY is live. Scored on the official close after 4:20 PM ET. A study only: no cards, no orders, never part of the scout&apos;s scores. Not investment advice.</p>

      <section className="card">
        <h2>Today</h2>
        {now ? (
          <>
            <p style={{ fontSize: "1.3em", margin: "4px 0" }}><b className={now.call === "above" ? "pos" : "neg"}>{now.call === "above" ? "▲ Close above" : "▼ Close below"} ${now.price.toFixed(2)}</b> <span className="small muted">· confidence {now.confidence} · called {etLabel(now.calledAt, true)}</span></p>
            <p>{now.summary}</p>
            <ul className="small">{now.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
            <p className="small"><b>What would make it wrong:</b> {now.risks}</p>
            {now.eventsToday.length > 0 && <p className="small"><b>Still to come today:</b> {now.eventsToday.join("; ")}</p>}
            {now.close !== null ? <p><b className={now.right ? "pos" : "neg"}>{now.right ? "Right" : "Wrong"}</b>: SPY closed at ${now.close.toFixed(2)}, {fmt(now.movePct)} from the call.</p> : <p className="small muted">Scored after 4:20 PM ET on the official close.</p>}
          </>
        ) : <p className="small muted">{toEt(new Date()).weekday === 0 || toEt(new Date()).weekday === 6 ? "No session today." : `No call yet today: it is made between ${Math.floor(MARKET_CALL.fromMin / 60)}:00 and ${Math.floor(MARKET_CALL.toMin / 60)}:${String(MARKET_CALL.toMin % 60).padStart(2, "0")} AM ET.`}</p>}
        <div style={{ marginTop: 10 }}><StockChart symbol="SPY" tvSymbol="AMEX:SPY" height={480} entry={now ? { date: now.tradeDate, price: now.price, direction: now.call === "above" ? "long" : "short", label: `10 AM call: ${now.call}` } : undefined} /></div>
      </section>

      <section className="card">
        <h2>Record</h2>
        <p className="small secondary">Right means SPY closed on the called side of its price at the call. For comparison, SPY closed above its 10 AM price on {upDays} of the {scored.length} scored days: a call has to beat simply saying &quot;above&quot; every day.</p>
        <div className="table-wrap"><table>
          <thead><tr><th></th><th className="num">Right</th><th className="num">Average move, call to close</th></tr></thead>
          <tbody>{groups.map(([label, xs]) => { const m = xs.length ? xs.reduce((s, c) => s + (c.call === "above" ? 1 : -1) * (c.movePct ?? 0), 0) / xs.length : null; return (
            <tr key={label}><td>{label}</td><td className="num">{rate(xs)}</td><td className={`num ${cls(m)}`} title="SPY's move from the call to the close, counted in the called direction">{fmt(m)}</td></tr>
          ); })}</tbody>
        </table></div>
        {calls.length > 0 && <div className="table-wrap" style={{ marginTop: 10 }}><table>
          <thead><tr><th>Day</th><th>Call</th><th className="num">Price at call</th><th className="num">Confidence</th><th className="num">Close</th><th className="num">Move</th><th>Result</th><th>Why</th></tr></thead>
          <tbody>{calls.map((c) => (
            <tr key={c.tradeDate}>
              <td className="small" style={{ whiteSpace: "nowrap" }}>{c.tradeDate}</td>
              <td><b className={c.call === "above" ? "pos" : "neg"}>{c.call === "above" ? "▲ above" : "▼ below"}</b></td>
              <td className="num">${c.price.toFixed(2)}</td>
              <td className="num">{c.confidence}</td>
              <td className="num">{c.close === null ? "—" : `$${c.close.toFixed(2)}`}</td>
              <td className={`num ${cls(c.movePct)}`}>{fmt(c.movePct)}</td>
              <td>{c.right === null ? <span className="small muted">after the close</span> : <b className={c.right ? "pos" : "neg"}>{c.right ? "right" : "wrong"}</b>}</td>
              <td className="small" style={{ minWidth: 260 }}>{c.summary}</td>
            </tr>
          ))}</tbody>
        </table></div>}
      </section>
    </>
  );
}
