import SetupNotice from "@/components/SetupNotice";
import { BOOK } from "@/config/book";
import { FREEZE } from "@/config/freeze";
import { hasDatabase } from "@/lib/db";
import { loadBook } from "@/lib/scout/book-load";
import type { Position } from "@/lib/scout/book";
import { AccountForm, FillForm } from "./BookForms";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const usd = (x: number | null | undefined, sign = false) => (x === null || x === undefined ? "—" : `${sign && x > 0 ? "+" : x < 0 ? "−" : ""}$${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: 0 })}`);
const pct = (x: number | null | undefined, sign = false) => (x === null || x === undefined ? "—" : `${sign && x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x * 100).toFixed(1)}%`);
const cls = (x: number | null | undefined) => (!x ? "" : x > 0 ? "pos" : "neg");
const side = (d: "long" | "short") => <span className={d === "long" ? "pos" : "neg"}>{d === "long" ? "▲ long" : "▼ short"}</span>;

function PositionsTable({ rows, due }: { rows: Position[]; due: Map<number, string> }) {
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>Card</th><th>Symbol</th><th>Side</th><th>Player</th><th>Entry</th><th className="num">Price paid</th><th className="num">Account at entry</th><th className="num">Size</th><th className="num">Shares</th><th className="num">P&amp;L</th><th className="num">Return</th><th>{rows.some((p) => p.closed) ? "Exit" : "Due"}</th><th>Other calls</th></tr></thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.cardId}>
            <td><a href={`/cards/${p.cardId}`}>#{p.cardId}</a></td><td><b>{p.symbol}</b></td><td>{side(p.direction)}</td><td className="small">{p.player}</td><td className="small">{p.entryDate}</td>
            <td className="num">${p.entryPrice.toFixed(2)}{p.splitFactor !== 1 ? <div className="small muted">${p.entryPriceToday.toFixed(2)} after splits</div> : null}</td><td className="num">{usd(p.accountValueAtEntry)}</td><td className="num">{usd(p.dollars)}</td><td className="num">{p.shares}{p.splitFactor !== 1 ? <div className="small muted">{p.sharesToday} after splits</div> : null}</td>
            <td className={`num ${cls(p.pnl)}`}>{usd(p.pnl, true)}<div className={`small ${cls(p.pnlVsSpy)}`}>{p.pnlVsSpy === null ? "" : `${usd(p.pnlVsSpy, true)} vs SPY`}</div></td><td className={`num ${cls(p.ret)}`}>{pct(p.ret, true)}</td>
            <td className="small">{p.closed ? p.exitDate : due.get(p.cardId) ?? "—"}</td>
            <td className="small">{p.joined.length ? `joined by ${p.joined.map((x) => `#${x}`).join(", ")}` : ""}{p.joined.length && p.conflicts.length ? "; " : ""}{p.conflicts.length ? <span className="neg">opposed by {p.conflicts.map((x) => `#${x}`).join(", ")}</span> : ""}</td>
          </tr>
        ))}
        {rows.length === 0 && <tr><td colSpan={13} className="muted small">None.</td></tr>}
      </tbody>
    </table></div>
  );
}

export default async function BookPage() {
  if (!hasDatabase()) return <SetupNotice />;
  const { book, checks, summary, today, accounts, fills, live } = await loadBook();
  const open = book.positions.filter((p) => !p.closed), closed = book.positions.filter((p) => p.closed).sort((a, b) => (b.exitDate ?? "").localeCompare(a.exitDate ?? ""));
  const due = new Map(checks.filter((c) => !c.exitDate).map((c) => [c.cardId, c.deadlineDate]));
  const skipBy = new Map<string, number>();
  for (const s of book.skips) skipBy.set(s.reason, (skipBy.get(s.reason) ?? 0) + 1);
  const conflicts = book.skips.filter((s) => s.reason.startsWith("conflict"));
  const problems = checks.filter((c) => c.problems.length);
  const dueSoon = checks.filter((c) => !c.exitDate && c.daysLeft !== null && c.daysLeft <= 7).sort((a, b) => a.deadlineDate.localeCompare(b.deadlineDate));
  const gross = book.longGross + book.shortGross;
  const acct = new Map(accounts.map((a) => [a.id, a.name]));
  return (
    <>
      <h1>Book</h1>
      <section className="card notice small">
        <b>Ideas and positions are kept apart.</b> Every scored call stays an idea on the <a href="/scoreboard">Scoreboard</a>. The book is what one account could actually hold: the same calls offered in entry order to a <b>paper</b> account of {usd(BOOK.startValue)} (from {BOOK.startDate}), one net position per symbol. Each new position aims at {pct(BOOK.positionPct)} of the account&apos;s value at entry (start plus closed P&amp;L), in whole shares (the nearest, at least one); P&amp;L is on the shares held. {BOOK.grossCap === null ? <>No limit on exposure: this is a test, so every scored call is taken, and the gross figure shows how much margin a real account would need.</> : <>No new position past {pct(BOOK.grossCap)} gross exposure.</>} Nothing entered under ${BOOK.minPrice} a share. <b>One position per symbol, the first call holds:</b> a later call the same way joins it with no new money, and a call the other way is logged as a conflict and not traded. A position ends with its own call. Rules: <code>config/book.ts</code>. <a href="/api/export/book">The book as CSV</a>. Real money is only in the <a href="#live">live</a> section, from fills you enter; the two never mix.
      </section>

      <section className="card">
        <h2>Paper book · {BOOK.account}</h2>
        <div className="table-wrap"><table>
          <thead><tr><th className="num">Start</th><th className="num">Value now</th><th className="num">Return</th><th className="num">Closed P&amp;L</th><th className="num">Open P&amp;L</th><th className="num">vs SPY</th><th className="num">vs sector funds</th><th className="num">Long</th><th className="num">Short</th><th className="num">Net</th><th className="num">Gross now</th><th className="num">Highest gross</th></tr></thead>
          <tbody><tr>
            <td className="num">{usd(book.start)}</td><td className="num"><b>{usd(book.value)}</b></td><td className={`num ${cls(book.value - book.start)}`}>{pct(book.value / book.start - 1, true)}</td>
            <td className={`num ${cls(book.realized)}`}>{usd(book.realized, true)}</td><td className={`num ${cls(book.unrealized)}`}>{usd(book.unrealized, true)}</td><td className={`num ${cls(book.pnlVsSpy)}`}>{usd(book.pnlVsSpy, true)}</td><td className={`num ${cls(book.pnlVsSector)}`}>{usd(book.pnlVsSector, true)}</td>
            <td className="num">{usd(book.longGross)}</td><td className="num">{usd(book.shortGross)}</td><td className="num">{usd(book.net, true)}</td>
            <td className={`num ${gross / book.value > 1 ? "warn" : ""}`}>{pct(gross / book.value)}</td><td className={`num ${book.maxGrossPct > 1 ? "warn" : ""}`}>{pct(book.maxGrossPct)}</td>
          </tr></tbody>
        </table></div>
        <p className="small secondary">{book.positions.length} positions from {book.positions.length + book.skips.length} scored calls: {open.length} open, {closed.length} closed. Not traded: {[...skipBy.entries()].map(([k, v]) => `${v} ${k}`).join(", ") || "none"}. Long and short at market value; gross at market as a share of the account now, highest gross at cost when each position opened (over 100% is margin a real account would need). vs SPY and vs sector funds: the same positions&apos; P&amp;L less what SPY, or each stock&apos;s sector fund, did over the same days, in dollars (the market-adjusted result).</p>
      </section>

      <section className="card">
        <h2>Open positions ({open.length})</h2>
        <PositionsTable rows={open.sort((a, b) => a.symbol.localeCompare(b.symbol))} due={due} />
      </section>

      <section className="card">
        <h2>Conflicts: a call against an open position ({conflicts.length})</h2>
        <p className="small secondary">A broker holds one net position per symbol, so a call the other way while a position is open is not traded (the first call holds). Both calls still count as ideas on the Scoreboard.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Call</th><th>Symbol</th><th>Side</th><th>Player</th><th>Entry</th><th>Held by</th></tr></thead>
          <tbody>{conflicts.map((s) => <tr key={s.cardId}><td><a href={`/cards/${s.cardId}`}>#{s.cardId}</a></td><td><b>{s.symbol}</b></td><td>{side(s.direction)}</td><td className="small">{s.player}</td><td className="small">{s.entryDate}</td><td>{s.heldBy ? <a href={`/cards/${s.heldBy}`}>#{s.heldBy}</a> : "—"}</td></tr>)}
            {conflicts.length === 0 && <tr><td colSpan={6} className="muted small">None.</td></tr>}</tbody>
        </table></div>
      </section>

      <section className="card">
        <h2>Exits a machine can check</h2>
        <p className="small secondary">Every call ends by a rule written when it opens. <b>Holding period: the card&apos;s own time limit</b> (decided 30 Nov 2026): the first open at or after the card date plus its time limit, or the day after an invalidation is marked. The catalyst no longer ends a call (since 22 Nov 2026); the calls closed before that ended the day after their catalyst, which is why the closed calls so far were held only a few days.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Exit rule</th><th className="num">Open</th><th className="num">Closed</th><th className="num">Median time limit (days)</th><th className="num">Median held, closed (days)</th></tr></thead>
          <tbody>{(["time limit", "catalyst (retired rule)"] as const).map((r) => <tr key={r}><td>{r}</td><td className="num">{summary.byRule[r].open}</td><td className="num">{summary.byRule[r].closed}</td><td className="num">{summary.byRule[r].medianLimit ?? "—"}</td><td className="num">{summary.byRule[r].medianHeld ?? "—"}</td></tr>)}</tbody>
        </table></div>
        <p className="small">Open calls: {summary.open} · with no catalyst date (end on the time limit): {summary.noCatalyst} · catalyst passed, held to the time limit by rule: {summary.pastCatalyst} · due within 7 days: {summary.dueIn7}.</p>
        <p className={`small ${problems.length ? "neg" : "pos"}`}><b>{problems.length ? `${problems.length} call(s) break the exit rule:` : "No call breaks the exit rule."}</b></p>
        {problems.length > 0 && <ul className="small">{problems.map((c) => <li key={c.cardId}><a href={`/cards/${c.cardId}`}>#{c.cardId}</a> {c.symbol}: {c.problems.join("; ")}</li>)}</ul>}
        {dueSoon.length > 0 && <><h3>Due within 7 days</h3><ul className="small">{dueSoon.map((c) => <li key={c.cardId}><a href={`/cards/${c.cardId}`}>#{c.cardId}</a> {c.symbol} {c.direction}: due {c.deadlineDate} ({c.rule})</li>)}</ul></>}
        <p className="small muted">As of {today}. The scored calls are frozen to one version of the rules from {FREEZE.from} (see Scoreboard).</p>
      </section>

      <section className="card">
        <h2>Closed positions ({closed.length})</h2>
        <PositionsTable rows={closed} due={due} />
      </section>

      <section className="card" id="live">
        <h2>Live accounts (real money)</h2>
        <p className="small secondary">Fills you enter from your broker, kept apart from paper: they can only be recorded against a live account, and nothing here sends or changes an order. For each fill: order and fill times, price, fees, the account&apos;s value when you ordered, and for a short whether the shares could be borrowed. Tie a fill to the card it follows to see how far it was from the paper entry. Fills cannot be edited or deleted; a correction is a new fill with a note. <a href="/api/export/fills">All fills (CSV)</a></p>
        <AccountForm />
        {accounts.length > 0 && <FillForm accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} />}
        <h3>Net positions</h3>
        <div className="table-wrap"><table>
          <thead><tr><th>Account</th><th>Symbol</th><th className="num">Shares</th><th className="num">Average cost</th><th className="num">Last</th><th className="num">Open P&amp;L</th><th className="num">Closed P&amp;L</th><th className="num">Fees</th><th className="num">Fills</th></tr></thead>
          <tbody>{live.map((p) => <tr key={`${p.accountId}${p.symbol}`}><td>{acct.get(p.accountId)}</td><td><b>{p.symbol}</b></td><td className="num">{p.shares}</td><td className="num">{p.shares ? `$${p.avgCost}` : "—"}</td><td className="num">{p.last !== null ? `$${p.last}` : "—"}</td><td className={`num ${cls(p.unrealized)}`}>{usd(p.unrealized, true)}</td><td className={`num ${cls(p.realized)}`}>{usd(p.realized, true)}</td><td className="num">{usd(p.fees)}</td><td className="num">{p.fills}</td></tr>)}
            {live.length === 0 && <tr><td colSpan={9} className="muted small">No fills recorded yet.</td></tr>}</tbody>
        </table></div>
        {fills.length > 0 && <>
          <h3>Fills</h3>
          <div className="table-wrap"><table>
            <thead><tr><th>#</th><th>Account</th><th>Card</th><th>Symbol</th><th>Side</th><th className="num">Qty</th><th className="num">Price paid</th><th className="num">Fees</th><th>Ordered</th><th>Filled</th><th>Borrow</th><th className="num">Account value</th><th className="num">vs paper</th><th>Note</th></tr></thead>
            <tbody>{fills.slice().reverse().map((f) => <tr key={f.id}><td>{f.id}</td><td>{acct.get(f.accountId)}</td><td>{f.cardId ? <a href={`/cards/${f.cardId}`}>#{f.cardId}</a> : "—"}</td><td><b>{f.symbol}</b></td><td>{f.side}</td><td className="num">{f.qty}</td><td className="num">${f.price}</td><td className="num">{usd(f.fees)}</td><td className="small">{f.orderAt.slice(0, 16).replace("T", " ")}</td><td className="small">{f.filledAt.slice(0, 16).replace("T", " ")}</td><td className="small">{f.borrow ?? ""}</td><td className="num">{usd(f.accountValue)}</td><td className={`num ${cls(f.slippageBps === null ? null : -f.slippageBps)}`}>{f.slippageBps === null ? "—" : `${f.slippageBps > 0 ? "+" : ""}${f.slippageBps} bp`}</td><td className="small">{f.note ?? ""}</td></tr>)}</tbody>
          </table></div>
          <p className="small muted">vs paper: how much worse (+) or better (−) the fill was than the paper entry of the card it follows, in basis points.</p>
        </>}
      </section>
    </>
  );
}
