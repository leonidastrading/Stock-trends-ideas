import SetupNotice from "@/components/SetupNotice";
import { hasDatabase } from "@/lib/db";
import { loadStudies, oddsBands } from "@/lib/scout/signal-studies";
import { earningsDrawdownTable } from "@/lib/scout/earnings-gap";
import { CAUSES, causeCounts, LOSS_TRIGGER_PCT } from "@/lib/scout/loss-review";
import { latestLessons, LESSONS_EVERY_HOURS } from "@/lib/scout/lessons";
import { loadLedger } from "@/lib/scout/ledger";
import { query } from "@/lib/db";
import { etLabel } from "@/lib/time";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const pct = (x: unknown, d = 0) => (x === null || x === undefined ? "" : `${(Number(x) * 100).toFixed(d)}%`);
const pts = (x: unknown) => (x === null || x === undefined ? "" : `${Number(x) >= 0 ? "+" : ""}${Number(x).toFixed(1)}`);
const list = (x: unknown) => (Array.isArray(x) ? x.join(", ") : "");

/** Signal studies: four logs kept beside the scout, never read by it (lib/scout/signal-studies.ts). */
export default async function SignalsPage() {
  if (!hasDatabase()) return <SetupNotice />;
  const { odds, swings, fedreg, bluesky } = await loadStudies(150);
  // Days from each card to its next earnings report against its worst drop since entry (never-exit study).
  const [ledger, worst] = await Promise.all([loadLedger().catch(() => null), query(`SELECT card_id, max_loss_pct, held_pct FROM call_excursions`).catch(() => [])]);
  const worstOf = new Map(worst.map((r) => [Number(r.card_id), r]));
  const earnRows = ledger ? [...ledger.rows.values()].filter((r) => r.entryDate).map((r) => ({ days: r.daysToEarnings, play: r.earningsPlay, worstPct: worstOf.get(r.cardId)?.max_loss_pct ?? null, heldPct: worstOf.get(r.cardId)?.held_pct ?? null })) : [];
  const earnTable = earningsDrawdownTable(earnRows.map((r) => ({ ...r, worstPct: r.worstPct === null ? null : Number(r.worstPct), heldPct: r.heldPct === null ? null : Number(r.heldPct) })));
  const lossRows = await query(`SELECT card_id, at, symbol, direction, worst_pct, worst_date::text AS worst_date, held_pct, cause, knowable, paragraph, lesson FROM loss_reviews ORDER BY at DESC LIMIT 200`).catch(() => []);
  const lessonSet = await latestLessons().catch(() => null);
  const restingItems = await import("@/lib/scout/retry-guard").then((m) => m.restingNow()).catch(() => [] as string[]);
  const causes = causeCounts(lossRows.map((r) => ({ cause: String(r.cause), knowable: String(r.knowable) })));
  const bands = oddsBands(odds.map((r) => ({ p10: r.p_10 === null ? null : Number(r.p_10), heldPct: r.held_pct === null ? null : Number(r.held_pct) })));
  return (
    <>
      <h1>Signal studies</h1>
      <section className="card notice small">
        Four logs kept beside the scout and <b>never read by it</b>: no card, rule or score depends on them, so the frozen rules are untouched. Each one asks whether a source leads prices. Only one that does would be proposed as an input at a planned re-freeze, and only with your go-ahead. Paper and read-only; free public sources. CSV:{" "}
        <a href="/api/export/signals?table=odds">options odds</a> · <a href="/api/export/signals?table=swings">prediction-market swings</a> · <a href="/api/export/signals?table=prices">prediction-market prices</a> · <a href="/api/export/signals?table=fedreg">Federal Register</a> · <a href="/api/export/signals?table=bluesky">Bluesky</a>.
      </section>

      <section className="card" id="loss-reviews">
        <h2 style={{ marginTop: 0 }}>What went wrong: loss reviews</h2>
        {restingItems.length > 0 && <p className="small neg"><b>Resting after repeated failures</b> (each is tried again once a day, so the same failure is not paid for on every run): {restingItems.join("; ")}</p>}
        <p className="small secondary">When a stock has gone {Math.abs(LOSS_TRIGGER_PCT)}% or more against a card since its entry, the scout researches why and writes it down once: the cause, whether it could have been known when the card was written, a paragraph and a lesson. From 3 Dec 2026 the scout reads them: the patterns that repeat become its lessons (below), which the research step sees before it writes a card. A review never changes a card or a score. Each review is stored with exactly what the model was shown, as a training file: <a href="/api/export/loss-reviews">JSON Lines</a> · <a href="/api/export/signals?table=lossreviews">CSV</a>.</p>
        {causes.length ? <div className="table-wrap"><table className="small">
          <thead><tr><th>Cause</th><th className="num">Reviews</th><th className="num">Knowable when written</th><th className="num">Partly</th></tr></thead>
          <tbody>{causes.map((r) => <tr key={r.cause}><td>{r.label}</td><td className="num">{r.n}</td><td className="num">{r.knowable}</td><td className="num">{r.partly}</td></tr>)}</tbody>
        </table></div> : null}
        <div className="portfolio-table" style={{ maxHeight: 420 }}><table className="small">
          <thead><tr><th>Card</th><th>Stock</th><th>Side</th><th className="num">Worst</th><th>Worst day</th><th>Cause</th><th>Knowable</th><th>What went wrong</th><th>Lesson</th></tr></thead>
          <tbody>{lossRows.map((r) => <tr key={r.card_id}><td><a href={`/cards/${r.card_id}`}>#{r.card_id}</a></td><td>{r.symbol}</td><td>{r.direction}</td><td className="num">{Number(r.worst_pct).toFixed(1)}%</td><td>{String(r.worst_date).slice(0, 10)}</td><td style={{ whiteSpace: "normal", minWidth: 150 }}>{CAUSES[r.cause as keyof typeof CAUSES] ?? r.cause}</td><td>{r.knowable}</td><td style={{ whiteSpace: "normal", minWidth: 360 }}>{r.paragraph}</td><td style={{ whiteSpace: "normal", minWidth: 220 }}>{r.lesson}</td></tr>)}
            {!lossRows.length ? <tr><td colSpan={9} className="muted">No reviews yet: the first are written within half an hour, a few a run.</td></tr> : null}</tbody>
        </table></div>
      </section>

      <section className="card" id="lessons">
        <h2 style={{ marginTop: 0 }}>What the scout learned: lessons it reads before writing a card</h2>
        <p className="small secondary">The scout reads all its loss reviews together, keeps the patterns seen in two or more losing cards whose cause could have been seen when the card was written, and tests each against its winning cards (best point up 10% or more, never 10% against). The research step is shown the latest set, and the loss reviews of earlier cards on the same stock, before it writes a card. A new set is written when reviews have been added, at most every {LESSONS_EVERY_HOURS} hours. Patterns, not bans: a lesson never rejects a card by itself. The winners count is the scout&apos;s own estimate from one line per card.</p>
        {lessonSet ? <>
          <p className="small">Set #{lessonSet.id}, written {etLabel(lessonSet.at)}: {lessonSet.lessons.length} lessons from {lessonSet.reviewsN} reviews ({lessonSet.knowableN} with a knowable cause), tested against {lessonSet.winnersN} winning cards.</p>
          <div className="table-wrap"><table className="small">
            <thead><tr><th>#</th><th>Lesson</th><th>Applies to</th><th className="num">Losing cards</th><th className="num">Winners it would also have stopped</th></tr></thead>
            <tbody>{lessonSet.lessons.map((l, i) => <tr key={i}><td>{i + 1}</td><td style={{ whiteSpace: "normal", minWidth: 280 }}>{l.rule}</td><td style={{ whiteSpace: "normal", minWidth: 160 }}>{l.appliesWhen}</td>
              <td className="num" style={{ whiteSpace: "normal" }}>{l.loserIds.length}: {l.loserIds.map((id, j) => <span key={id}>{j ? ", " : ""}<a href={`/cards/${id}`}>#{id}</a></span>)}</td>
              <td className="num" style={{ whiteSpace: "normal" }}>{l.winnerIds.length}{l.winnerIds.length ? <>: {l.winnerIds.map((id, j) => <span key={id}>{j ? ", " : ""}<a href={`/cards/${id}`}>#{id}</a></span>)}</> : null}</td></tr>)}
              {!lessonSet.lessons.length ? <tr><td colSpan={5} className="muted">No pattern repeats in two or more losing cards yet.</td></tr> : null}</tbody>
          </table></div>
        </> : <p className="small muted">No set yet: the first is written within the hour.</p>}
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Days to earnings and drawdown</h2>
        <p className="small secondary">Every entered card by how many days after it was written its stock&apos;s next earnings report fell, with earnings plays (the report is the card&apos;s catalyst) apart from cards a report caught by the way. Worst drop is the worst close against the call since entry (the never-exit study); a big loser fell 10% or more. If cards written just before a report they did not plan for lose more, it shows here first. Each card states its own count; the cards CSV has <code>days_card_to_earnings</code> and <code>earnings_play</code>.</p>
        <div className="table-wrap"><table className="small">
          <thead><tr><th>Report after the card</th><th>Earnings play</th><th className="num">Cards</th><th className="num">Average worst drop</th><th className="num">Big losers (−10% or worse)</th><th className="num">Average since entry (held)</th></tr></thead>
          <tbody>{earnTable.map((r) => <tr key={`${r.band}|${r.play}`} className={r.play === "no" && (r.band === "0-2" || r.band === "3-7") ? "warn" : undefined}><td>{r.label}</td><td>{r.band === "none known" ? "" : r.play === "yes" ? "yes" : "no"}</td><td className="num">{r.cards}</td><td className="num">{r.avgWorstPct === null ? "" : `${r.avgWorstPct.toFixed(2)}%`}</td><td className="num">{r.bigLosers}{r.cards ? <span className="muted"> ({Math.round((r.bigLosers / r.cards) * 100)}%)</span> : null}</td><td className="num">{r.avgHeldPct === null ? "" : `${r.avgHeldPct >= 0 ? "+" : ""}${r.avgHeldPct.toFixed(2)}%`}</td></tr>)}</tbody>
        </table></div>
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Options-implied odds of each card&apos;s move</h2>
        <p className="small secondary">Read minutes after each card is written: what the options market gave as the chance of the stock moving at least 0%, 5%, 10% or 20% the card&apos;s way by its time limit (each strike&apos;s own implied volatility, so the skew counts). The question: do cards the options market doubted do worse, or does the scout find moves the options market is not pricing? Results are held to the latest close, as in the never-exit study.</p>
        <div className="table-wrap"><table className="small">
          <thead><tr><th>Options gave a 10% move</th><th className="num">Cards</th><th className="num">With a result</th><th className="num">Average since (held)</th><th className="num">Share up</th></tr></thead>
          <tbody>{bands.map((b) => <tr key={b.key}><td>{b.label}</td><td className="num">{b.cards}</td><td className="num">{b.withResult}</td><td className="num">{b.avgHeldPct === null ? "" : `${b.avgHeldPct >= 0 ? "+" : ""}${b.avgHeldPct.toFixed(2)}%`}</td><td className="num">{b.shareUp === null ? "" : pct(b.shareUp)}</td></tr>)}</tbody>
        </table></div>
        <div className="portfolio-table"><table className="small">
          <thead><tr><th>Card</th><th>Stock</th><th>Side</th><th>Read</th><th className="num">Days</th><th className="num">1 s.d. move</th><th className="num">P(0%)</th><th className="num">P(5%)</th><th className="num">P(10%)</th><th className="num">P(20%)</th><th className="num">Held since</th><th>Note</th></tr></thead>
          <tbody>{odds.map((r) => <tr key={r.card_id}><td><a href={`/cards/${r.card_id}`}>#{r.card_id}</a></td><td>{r.symbol}</td><td>{r.direction}</td><td>{r.read_at ? etLabel(r.read_at) : ""}</td><td className="num">{r.days_to_expiry ?? ""}</td><td className="num">{pct(r.sd_move_pct, 1)}</td><td className="num">{pct(r.p_0)}</td><td className="num">{pct(r.p_5)}</td><td className="num">{pct(r.p_10)}</td><td className="num">{pct(r.p_20)}</td><td className="num">{r.held_pct === null ? "" : `${Number(r.held_pct) >= 0 ? "+" : ""}${Number(r.held_pct).toFixed(2)}%`}</td><td className="muted">{r.note ?? ""}</td></tr>)}
            {!odds.length ? <tr><td colSpan={12} className="muted">No cards read yet: the first appear within minutes of the next card.</td></tr> : null}</tbody>
        </table></div>
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Prediction-market swings</h2>
        <p className="small secondary">Kalshi and Polymarket prices read hourly (traded markets only; sports left out). Logged here: markets whose yes price moved 10 points or more in a day, tagged to the stocks they name and the sectors their topic moves (rates, tariffs, oil, crypto, drugs, chips and so on). The question: do these swings come before the stocks move?</p>
        <div className="portfolio-table"><table className="small">
          <thead><tr><th>Seen</th><th>Venue</th><th>Market</th><th className="num">Yes now</th><th className="num">Day move (pts)</th><th>Stocks</th><th>Sectors</th></tr></thead>
          <tbody>{swings.map((r) => <tr key={r.id}><td>{etLabel(r.at)}</td><td>{r.venue}</td><td style={{ whiteSpace: "normal", minWidth: 260 }}><a href={r.url} target="_blank" rel="noreferrer">{r.title}</a></td><td className="num">{pct(r.to_yes)}</td><td className="num">{pts(r.change_pts)}</td><td>{list(r.symbols)}</td><td>{list(r.sectors).replace(/_/g, " ")}</td></tr>)}
            {!swings.length ? <tr><td colSpan={7} className="muted">No swings logged yet: the first read runs within the hour.</td></tr> : null}</tbody>
        </table></div>
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Federal Register</h2>
        <p className="small secondary">Executive orders, rules, proposed rules and notices, logged the first time they are seen: often on the public-inspection list a day before they are published. Shown here: those that name a company or come from an agency that moves a sector.</p>
        <div className="portfolio-table"><table className="small">
          <thead><tr><th>First seen</th><th>Stage</th><th>Type</th><th>Title</th><th>Agencies</th><th>Stocks</th><th>Sectors</th></tr></thead>
          <tbody>{fedreg.map((r) => <tr key={r.document_number}><td>{etLabel(r.first_seen)}</td><td>{r.stage}</td><td>{r.type}</td><td style={{ whiteSpace: "normal", minWidth: 260 }}><a href={r.url} target="_blank" rel="noreferrer">{r.title}</a></td><td style={{ whiteSpace: "normal" }}>{list(r.agencies)}</td><td>{list(r.symbols)}</td><td>{list(r.sectors).replace(/_/g, " ")}</td></tr>)}
            {!fedreg.length ? <tr><td colSpan={7} className="muted">Nothing logged yet: the first read runs within the hour.</td></tr> : null}</tbody>
        </table></div>
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Bluesky</h2>
        <p className="small secondary">Posts in the last 24 hours on each open card&apos;s stock (as a cashtag and by company name) and on the trend desk&apos;s active terms, counted once a day, up to 300 a term. The question: do spikes come before price moves or story-desk cards, and does Bluesky add anything Stocktwits does not?</p>
        <div className="portfolio-table"><table className="small">
          <thead><tr><th>Day</th><th>Term</th><th>Kind</th><th>Stock</th><th className="num">Posts</th><th className="num">Week before (avg)</th></tr></thead>
          <tbody>{bluesky.map((r) => <tr key={`${r.day}|${r.term}`}><td>{String(r.day).slice(0, 10)}</td><td>{r.term}</td><td>{r.kind}</td><td>{r.symbol ?? ""}</td><td className="num">{r.posts}{r.capped ? "+" : ""}</td><td className="num">{r.week_avg === null ? "" : Number(r.week_avg).toFixed(0)}</td></tr>)}
            {!bluesky.length ? <tr><td colSpan={6} className="muted">Nothing counted yet: the first counts run within half an hour.</td></tr> : null}</tbody>
        </table></div>
      </section>
    </>
  );
}
