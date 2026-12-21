import SetupNotice from "@/components/SetupNotice";
import CallCharts from "@/components/CallCharts";
import { hasDatabase } from "@/lib/db";
import { FLAT_PCT, MARKET_CALL, marketCalls, type MarketCall } from "@/lib/scout/market-call";
import { etLabel, toEt } from "@/lib/time";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const fmt = (x: number | null) => (x === null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}%`);
const cls = (x: number | null) => (x === null ? "muted" : x >= 0 ? "pos" : "neg");
const rateOf = (xs: MarketCall[], get: (c: MarketCall) => boolean | null) => { const s = xs.map(get).filter((x): x is boolean => x !== null); return s.length ? `${s.filter(Boolean).length} of ${s.length} (${Math.round((s.filter(Boolean).length / s.length) * 100)}%)` : "—"; };
const isFlat = (c: MarketCall) => c.moveAtCall !== null && Math.abs(c.moveAtCall) < FLAT_PCT;

/** Market call: the AI's 10 AM call on SPY's close, and its record. */
export default async function MarketCallPage() {
  if (!hasDatabase()) return <SetupNotice />;
  const calls = await marketCalls().catch(() => [] as MarketCall[]);
  const today = toEt(new Date()).date;
  const now = calls.find((c) => c.tradeDate === today) ?? null;
  const scored = calls.filter((c) => c.right !== null);
  // The plain baseline: how often SPY simply closed above its 10 AM price on the same days.
  const upDays = scored.filter((c) => (c.movePct ?? 0) > 0).length;
  const groups: Array<[string, MarketCall[]]> = [["All", scored], ["Disagreed with price", scored.filter((c) => c.priceCall !== null && c.priceCall !== c.call)], ["Agreed with price", scored.filter((c) => c.priceCall === c.call)],
    [`Flat days (within ${FLAT_PCT}% of yesterday's close at the call)`, scored.filter(isFlat)], ["Days already moving", scored.filter((c) => c.moveAtCall !== null && !isFlat(c))],
    ["Called above", scored.filter((c) => c.call === "above")], ["Called below", scored.filter((c) => c.call === "below")], ["Confidence 65+", scored.filter((c) => c.confidence >= 65)], ["Confidence under 65", scored.filter((c) => c.confidence < 65)]];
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
            {now.moveAtCall !== null && <p className="small muted">SPY was {fmt(now.moveAtCall)} on the day at the call{isFlat(now) ? " (a flat day: price says little, the news matters most)" : ""}; price alone says <b>{now.priceCall ?? "nothing"}</b>{now.priceCall ? (now.priceCall === now.call ? ", the same as the call" : ", against the call") : ""}.</p>}
            {now.keyNews.length > 0 && <p className="small"><b>Rests on:</b> {now.keyNews.join(" · ")}</p>}
            <ul className="small">{now.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
            <p className="small"><b>What would make it wrong:</b> {now.risks}</p>
            {now.eventsToday.length > 0 && <p className="small"><b>Still to come today:</b> {now.eventsToday.join("; ")}</p>}
            {now.close !== null ? <p><b className={now.right ? "pos" : "neg"}>{now.right ? "Right" : "Wrong"}</b>: SPY closed at ${now.close.toFixed(2)}, {fmt(now.movePct)} from the call.</p> : <p className="small muted">Scored after 4:20 PM ET on the official close.</p>}
          </>
        ) : <p className="small muted">{toEt(new Date()).weekday === 0 || toEt(new Date()).weekday === 6 ? "No session today." : `No call yet today: it is made between ${Math.floor(MARKET_CALL.fromMin / 60)}:00 and ${Math.floor(MARKET_CALL.toMin / 60)}:${String(MARKET_CALL.toMin % 60).padStart(2, "0")} AM ET.`}</p>}
        <CallCharts symbol="SPY" tvSymbol="AMEX:SPY" date={now?.tradeDate ?? today} mark={now ? { at: now.calledAt, price: now.price, text: `call: ${now.call} $${now.price.toFixed(2)}`, up: now.call === "above" } : undefined}
          entry={now ? { date: now.tradeDate, price: now.price, direction: now.call === "above" ? "long" : "short", label: `10 AM call: ${now.call}` } : undefined} />
      </section>

      <section className="card">
        <h2>Record</h2>
        <p className="small secondary">The call is the close against SPY&apos;s price at the moment of the call (not against yesterday&apos;s close or the open, which get easier through the day because part of the move has already happened). Right means SPY closed on the called side of that price. Two plain baselines it has to beat: saying &quot;above&quot; every day (SPY closed above its 10 AM price on {upDays} of the {scored.length} scored days), and price alone, the close staying on the side of yesterday&apos;s close the day is on at the call (about 51% right from 10 AM on SPX, May 2022 to Dec 2026). What matters most is how often it is right when it disagrees with price, and on flat days. With a true 55% hit rate it takes a few hundred calls to tell it apart from 50%: twenty or thirty days show nothing either way.</p>
        <div className="table-wrap"><table>
          <thead><tr><th></th><th className="num">The AI right</th><th className="num">Price alone right</th><th className="num">Average move, call to close</th></tr></thead>
          <tbody>{groups.map(([label, xs]) => { const m = xs.length ? xs.reduce((s, c) => s + (c.call === "above" ? 1 : -1) * (c.movePct ?? 0), 0) / xs.length : null; return (
            <tr key={label}><td>{label}</td><td className="num">{rateOf(xs, (c) => c.right)}</td><td className="num">{rateOf(xs, (c) => c.priceRight)}</td><td className={`num ${cls(m)}`} title="SPY's move from the call to the close, counted in the called direction">{fmt(m)}</td></tr>
          ); })}</tbody>
        </table></div>
        {calls.length > 0 && <div className="table-wrap" style={{ marginTop: 10 }}><table>
          <thead><tr><th>Day</th><th>Call</th><th className="num">Price at call</th><th className="num">Day at call</th><th>Price alone</th><th className="num">Confidence</th><th className="num">Close</th><th className="num">Move</th><th>Result</th><th>Why</th></tr></thead>
          <tbody>{calls.map((c) => (
            <tr key={c.tradeDate}>
              <td className="small" style={{ whiteSpace: "nowrap" }}>{c.tradeDate}</td>
              <td><b className={c.call === "above" ? "pos" : "neg"}>{c.call === "above" ? "▲ above" : "▼ below"}</b></td>
              <td className="num">${c.price.toFixed(2)}</td>
              <td className={`num ${cls(c.moveAtCall)}`}>{fmt(c.moveAtCall)}{isFlat(c) ? <span className="small muted"> flat</span> : null}</td>
              <td className="small">{c.priceCall ? <span className={c.priceCall === c.call ? "muted" : ""}>{c.priceCall}{c.priceRight === null ? "" : c.priceRight ? " ✓" : " ✗"}</span> : "—"}</td>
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
