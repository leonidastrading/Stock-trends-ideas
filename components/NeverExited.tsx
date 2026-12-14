import { dollars } from "@/lib/scout/excursion";
import type { CallEntry, CallExcursion } from "@/lib/scout/store";

const pct = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(1)}%`;
const usd = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}$${Math.abs(x).toLocaleString("en-US")}`;
const px = (x: number) => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cls = (x: number) => (x > 0 ? "pos" : x < 0 ? "neg" : "");

/** The call as if it had never exited: its recorded entry, and the best and worst it reached since, through the latest close. */
export default function NeverExited({ call, direction, exitDate }: { call: { entry: CallEntry | null; excursion: CallExcursion | null }; direction: "long" | "short"; exitDate: string | null }) {
  const { entry: e, excursion } = call;
  const x = excursion?.x ?? null;
  return (
    <section className="card" id="never-exited">
      <h2>If the trade had never exited</h2>
      {!e ? (
        <p className="small muted">No entry recorded yet: it is recorded at the first open after the card (the hourly job), then the best and worst are kept from there.</p>
      ) : (
        <>
          <p className="small">
            Entry <b>{px(e.entryPrice)}</b> on {e.entryDate} ({direction === "long" ? "▲ long" : "▼ short"} {e.symbol}; {e.basis.startsWith("shadow") ? `not a paper trade: the card was not promoted, so this assumes an entry ${e.basis.includes("when written") ? "at the price when it was written" : "at the next open"}, for comparison only and never scored` : e.basis}).
            {exitDate ? ` The paper trade itself exited on ${exitDate}; these numbers ignore that and every other exit rule.` : " These numbers ignore every exit rule."}
          </p>
          {x ? (
            <div className="table-wrap"><table>
              <thead><tr><th></th><th className="num">Return</th><th className="num">On $1,000</th><th>When</th><th className="num">Price</th></tr></thead>
              <tbody>
                <tr><td>Most it was ever up</td><td className={`num ${cls(x.maxGainPct)}`}><b>{pct(x.maxGainPct)}</b></td><td className={`num ${cls(x.maxGainPct)}`}>{usd(dollars(x.maxGainPct))}</td><td>{x.maxGainDate} · day {x.daysToGain}</td><td className="num">{px(x.maxGainPrice)}</td></tr>
                <tr><td>Most it was ever down</td><td className={`num ${cls(x.maxLossPct)}`}><b>{pct(x.maxLossPct)}</b></td><td className={`num ${cls(x.maxLossPct)}`}>{usd(dollars(x.maxLossPct))}</td><td>{x.maxLossDate} · day {x.daysToLoss}</td><td className="num">{px(x.maxLossPrice)}</td></tr>
                <tr><td>Held to the latest close</td><td className={`num ${cls(x.heldPct)}`}>{pct(x.heldPct)}</td><td className={`num ${cls(x.heldPct)}`}>{usd(dollars(x.heldPct))}</td><td>{x.throughDate}</td><td className="num">{px(x.lastClose)}</td></tr>
              </tbody>
            </table></div>
          ) : <p className="small muted">{excursion?.note ?? "Not measured yet."}</p>}
          <p className="small muted">Daily highs and lows from the entry day through the latest close{direction === "short" ? " (a short gains when the price falls)" : ""}; on a mid-session entry day only that day&apos;s close counts. Before costs and borrow. Refreshed hourly{excursion ? `, last at ${excursion.updatedAt.slice(0, 16).replace("T", " ")} UTC` : ""}.</p>
        </>
      )}
    </section>
  );
}
