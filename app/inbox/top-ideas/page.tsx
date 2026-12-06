import SetupNotice from "@/components/SetupNotice";
import Ticker from "@/components/Ticker";
import { marketDataFromEnv } from "@/lib/alpaca";
import { hasDatabase } from "@/lib/db";
import type { Digest } from "@/lib/scout/inbox-digest";
import * as store from "@/lib/scout/store";
import { HORIZON, listings, score, summarise, type Bar, type Listing, type Score } from "@/lib/scout/top-ideas-record";
import { addDays, etLabel, toEt } from "@/lib/time";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? "–" : `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)}%`);
const tone = (v: number | null | undefined) => (v === null || v === undefined ? "muted" : v >= 0 ? "pos" : "neg");

/** How the Inbox summary's top ideas did after they were listed, against SPY. Read-only. */
export default async function TopIdeasRecord() {
  if (!hasDatabase()) return <SetupNotice />;
  const digests = await store.inboxDigests<Digest>();
  const { listings: ls, noDirection } = listings(digests.map((d) => ({ createdAt: d.createdAt, ideas: d.digest?.ideas ?? [] })));
  const today = toEt(new Date()).date;
  const data = marketDataFromEnv();
  const symbols = [...new Set(ls.map((l) => l.ticker))];
  let error: string | null = null;
  const bars = new Map<string, Bar[]>();
  if (ls.length && data) {
    try {
      const from = addDays(ls.map((l) => l.firstDay).sort()[0], -1);
      // Twenty stocks a call; a call that fails (one unknown symbol can fail it) is retried stock by stock, and a stock with no prices stays unscored.
      const all = [...symbols, "SPY"], chunks = Array.from({ length: Math.ceil(all.length / 20) }, (_, i) => all.slice(i * 20, i * 20 + 20));
      const got = await Promise.all(chunks.map((c) => data.getDailyBars(c, from, today).catch(() => Promise.all(c.map((sym) => data.getDailyBars([sym], from, today).catch(() => []))).then((x) => x.flat()))));
      for (const b of got.flat()) bars.set(b.symbol, [...(bars.get(b.symbol) ?? []), { date: b.date, o: b.o, c: b.c }]);
      if (!bars.has("SPY")) error = "no prices came back";
      for (const v of bars.values()) v.sort((a, b) => a.date.localeCompare(b.date));
    } catch (err) {
      error = err instanceof Error ? err.message.slice(0, 200) : String(err);
    }
  }
  const spy = bars.get("SPY") ?? [];
  const rows = ls.map((l) => ({ l, s: score(l, (bars.get(l.ticker) ?? []).filter((b) => b.date >= l.firstDay), spy) })).sort((a, b) => b.l.firstAt.localeCompare(a.l.firstAt));
  const group = (name: string, pick: (l: Listing) => boolean) => ({ name, ...summarise(rows.filter((r) => pick(r.l)).map((r) => r.s)), listed: rows.filter((r) => pick(r.l)).length });
  const groups = [
    group("All top ideas", () => true),
    group("Marked breaking", (l) => l.breaking),
    group("Not marked breaking", (l) => !l.breaking),
    group("Major importance", (l) => l.importance >= 5),
    group("Named by 3 or more sources", (l) => l.sources.length >= 3),
    group("Named by 2 sources", (l) => l.sources.length === 2),
    group("Named by 1 source", (l) => l.sources.length <= 1),
    group("Listed in 3 or more summaries", (l) => l.times >= 3),
    group("Long ideas", (l) => l.direction === "long"),
    group("Short ideas", (l) => l.direction === "short"),
  ];
  const first = digests[0]?.createdAt;
  return (
    <>
      <p className="small"><a href="/inbox">← Inbox</a></p>
      <h1>Top ideas: track record</h1>
      <p className="small muted">
        Every idea the Inbox summary has listed under Top ideas{first ? ` since ${etLabel(first)}` : ""} ({digests.length} summaries), counted once, from the first summary that listed it.
        The result is the stock&apos;s move in the idea&apos;s direction from the open of the next trading day after that summary, to the latest close, and the same against SPY.
        The move before it was listed is not counted. Prices are daily bars from Alpaca&apos;s free feed, before costs and borrow. This page changes no card or score.
      </p>
      {!data && <p className="small warn">Alpaca keys are not set, so no prices can be read.</p>}
      {error && <p className="small warn">Prices could not be read: {error}</p>}
      <section className="card">
        <h2>By group</h2>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Group</th><th>Ideas</th><th>With a result</th><th>Average so far</th><th>Average vs SPY</th><th>Beat SPY</th><th>After {HORIZON} sessions: ideas</th><th>Average vs SPY</th><th>Beat SPY</th></tr></thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.name}>
                  <td>{g.name}</td><td>{g.listed}</td><td>{g.n}</td>
                  <td className={tone(g.avg)}>{pct(g.avg)}</td><td className={tone(g.avgVs)}><b>{pct(g.avgVs)}</b></td><td>{g.beat === null ? "–" : `${Math.round(g.beat * 100)}%`}</td>
                  <td>{g.nH}</td><td className={tone(g.avgVsH)}><b>{pct(g.avgVsH)}</b></td><td>{g.beatH === null ? "–" : `${Math.round(g.beatH * 100)}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted">
          A group with few ideas proves nothing yet; read the counts first. {noDirection > 0 ? `${noDirection} listing(s) had no direction and are not counted. ` : ""}
          Ideas on the same stock overlap (several ideas can ride one move), so these are not independent results.
        </p>
      </section>
      <section className="card">
        <h2>Every top idea</h2>
        <div className="table-wrap">
          <table>
            <thead><tr><th>First listed</th><th>Stock</th><th>Idea</th><th>Sources</th><th>Listed</th><th>Entry</th><th>Latest</th><th>So far</th><th>vs SPY</th><th>After {HORIZON} sessions vs SPY</th><th>Card</th></tr></thead>
            <tbody>
              {rows.map(({ l, s }: { l: Listing; s: Score | null }, i) => (
                <tr key={i}>
                  <td className="small">{etLabel(l.firstAt)}</td>
                  <td><b className={l.direction === "long" ? "pos" : "neg"}>{l.direction === "long" ? "▲ " : "▼ "}</b><Ticker symbol={l.ticker} /></td>
                  <td className="small">{l.breaking && <span className="tag not_promoted">breaking</span>} {l.title}</td>
                  <td className="small" title={l.sources.join(", ")}>{l.sources.length}</td>
                  <td className="small">{l.times}×</td>
                  <td className="small">{s ? `$${s.entry.toFixed(2)} · ${s.entryDate.slice(5)}` : "not open yet"}</td>
                  <td className="small">{s ? `$${s.last.toFixed(2)} · ${s.lastDate.slice(5)}` : "–"}</td>
                  <td className={tone(s?.ret)}>{pct(s?.ret)}</td>
                  <td className={tone(s?.vs)}><b>{pct(s?.vs)}</b></td>
                  <td className={tone(s?.vsH)}>{pct(s?.vsH)}</td>
                  <td className="small">{l.cardId ? <a href={`/cards/${l.cardId}`}>#{l.cardId}</a> : "–"}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={11} className="small muted">No top idea with a direction has been listed yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
