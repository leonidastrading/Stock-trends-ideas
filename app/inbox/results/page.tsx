import SetupNotice from "@/components/SetupNotice";
import { hasDatabase } from "@/lib/db";
import { DIMENSIONS, fate, funnel, type FunnelRow } from "@/lib/scout/inbox-report";
import { loadInboxResults } from "@/lib/scout/inbox-results-load";
import { fmtEtAgo } from "@/lib/time";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const pc = (x: number | null) => (x === null ? "—" : `${Math.round(x * 100)}%`);
const ex = (x: number | null) => (x === null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x * 100).toFixed(1)}%`);
const pts = (x: number) => (x ? `${x > 0 ? "+" : "−"}${Math.abs(x).toLocaleString("en-US")}` : "0");
const cls = (x: number | null) => (!x ? "" : x > 0 ? "pos" : "neg");
const SHOW = 40;

function Funnel({ title, rows }: { title: string; rows: FunnelRow[] }) {
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>{title}</th><th className="num">Ideas</th><th className="num">Merged</th><th className="num">Researched</th><th className="num">Cards</th><th className="num">Promoted · late · held</th><th className="num">Rejected</th><th className="num">Queued</th><th className="num">Tracked</th><th className="num">Closed</th><th className="num">Hit rate</th><th className="num">Mean vs SPY</th><th className="num">Median</th><th className="num">Banked</th><th className="num">In play</th></tr></thead>
      <tbody>
        {rows.slice(0, SHOW).map((r) => (
          <tr key={r.key}>
            <td style={{ wordBreak: "break-word", maxWidth: 320 }}>{r.key}</td><td className="num">{r.ideas}</td><td className="num">{r.merged || "—"}</td><td className="num">{r.researched}</td><td className="num">{r.cards}</td>
            <td className="num">{r.promoted} · {r.late} · {r.held}</td><td className="num">{r.rejected || "—"}</td><td className="num">{r.queued || "—"}</td><td className="num">{r.tracked}</td><td className="num">{r.closed}</td>
            <td className="num">{r.closed ? <>{pc(r.hitRate)}<div className="small muted">{r.wins} of {r.closed}</div></> : "—"}</td>
            <td className={`num ${cls(r.meanExcess)}`}>{ex(r.meanExcess)}</td><td className={`num ${cls(r.medianExcess)}`}>{ex(r.medianExcess)}</td>
            <td className={`num ${cls(r.banked)}`}>{r.closed ? pts(r.banked) : "—"}</td><td className={`num ${cls(r.inPlay)}`}>{r.tracked > r.closed ? pts(r.inPlay) : "—"}</td>
          </tr>
        ))}
        {rows.length === 0 && <tr><td colSpan={15} className="muted small">No ideas stored yet.</td></tr>}
        {rows.length > SHOW && <tr><td colSpan={15} className="muted small">{rows.length - SHOW} more rows in the CSV.</td></tr>}
      </tbody>
    </table></div>
  );
}

/** Inbox results: every idea from every file, sliced by bot, author, platform, domain, file and more. */
export default async function InboxResultsPage() {
  if (!hasDatabase()) return <SetupNotice />;
  const { ideas, results } = await loadInboxResults();
  const all = funnel(ideas, results, () => ["All inbox ideas"])[0];
  const latest = ideas.slice(0, 200);
  return (
    <>
      <p className="small"><a href="/inbox">← Inbox</a> · <a href="/scoreboard#files">Scoreboard by source</a> · <a href="/api/export/inbox">Download every idea (CSV)</a></p>
      <h1>Inbox results</h1>
      <p className="small secondary">Every idea in every file the inbox received, one row each, kept in the database (tables <code>inbox_ideas</code> and <code>inbox_idea_outcomes</code>, joined to cards and paper tracks in the view <code>inbox_idea_results</code>) and in the CSV. Each table follows ideas through the whole funnel: merged into another idea on the same stock from the same file, researched, made into a card, promoted, late or held back, rejected, waiting in the queue, then tracked on paper and closed. Results are against SPY on the Scoreboard&apos;s $1,000 stake per call; a card two ideas were merged into counts once. Where a file or the document names the idea&apos;s author, kind of source, link and date they are kept; files read before November 29, 2026 were rebuilt from their kept text or, failing that, from the import log, so their author and source fields are mostly empty. A row with a handful of closed calls is an anecdote, not evidence.</p>
      {all ? <p><b>{all.ideas}</b> ideas from <b>{new Set(ideas.map((i) => `${i.filePath}@${i.fileSha}`)).size}</b> file versions · {all.researched} researched · {all.cards} cards ({all.promoted} promoted, {all.late} late, {all.held} held back) · {all.rejected} rejected · {all.queued} waiting{all.leftOut ? ` · ${all.leftOut} left out (not in the Inbox format, reason on each row)` : ""} · {all.closed} closed calls, hit rate {pc(all.hitRate)}, mean {ex(all.meanExcess)} vs SPY</p> : <p className="muted">No inbox ideas stored yet: files read from now on are stored as they arrive, and older ones are rebuilt within the hour.</p>}
      <nav className="small">{DIMENSIONS.map((d) => <a key={d.id} href={`#${d.id}`} style={{ marginRight: "0.75rem" }}>{d.title}</a>)}<a href="#ideas">Every idea</a></nav>
      {DIMENSIONS.map((d) => (
        <section className="card" id={d.id} key={d.id}>
          <h2>{d.title}</h2>
          {d.about && <p className="small secondary">{d.about}</p>}
          <Funnel title={d.title} rows={funnel(ideas, results, d.keys, d.id === "domain" ? 2 : 1)} />
        </section>
      ))}
      <section className="card" id="ideas">
        <h2>Every idea, newest first</h2>
        <p className="small secondary">The latest {latest.length} of {ideas.length}; all of them are in the CSV.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Read</th><th>Bot · file · idea</th><th>Idea</th><th>Author · source</th><th>What became of it</th><th className="num">vs SPY</th></tr></thead>
          <tbody>
            {latest.map((i) => {
              const r = i.cardId !== null ? results.get(i.cardId) : undefined;
              const f = fate(i);
              return (
                <tr key={i.id}>
                  <td className="small">{fmtEtAgo(i.readAt)}</td>
                  <td className="small" style={{ wordBreak: "break-all" }}>{i.bot}<div className="muted"><a href={`/inbox/doc?path=${encodeURIComponent(i.filePath)}${i.fileSha ? `&sha=${encodeURIComponent(i.fileSha)}` : ""}`}>{i.fileName}</a> #{i.ideaNo}{i.recorded !== "at read" ? ` · ${i.recorded}` : ""}</div></td>
                  <td className="small"><b>{i.term}</b>{i.tickers.length ? ` · ${i.tickers.join(", ")}` : ""}{i.direction ? ` · ${i.direction}` : ""}</td>
                  <td className="small">{i.author ?? "—"}<div className="muted">{[i.sourceType, ...i.sourceDomains.slice(0, 2)].filter(Boolean).join(" · ") || "no source given"}</div></td>
                  <td className="small">{f === "card" && i.cardId !== null ? <a href={`/cards/${i.cardId}`}>card #{i.cardId} · {i.cardStatus === "not_promoted" ? "held back" : i.cardStatus}</a> : f === "merged" ? `merged into idea #${i.mergedInto}` : f}{f === "rejected" && i.lastReason ? <div className="muted">{i.lastReason.slice(0, 140)}</div> : null}{f === "left out" ? <div className="warn">not researched: {i.lastReason ?? "not in the Inbox format"}</div> : null}</td>
                  <td className={`num ${cls(r?.excess ?? null)}`}>{r ? <>{ex(r.excess)}<div className="small muted">{r.closed ? "closed" : "open"}</div></> : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </section>
    </>
  );
}
