/**
 * Two records that make the paper results checkable, neither of which changes a price, a result or a rule:
 * 1. The whole market's best bid and offer (SIP, from Alpaca once 15 minutes old) at the minute of each live entry
 *    that has no Schwab quote: IEX's own book, which the free feed gives at the moment, is often far wider than the
 *    market (ENTG: 143.71 / 153.00 on IEX).
 * 2. A verdict log: every card's scored / not-scored verdict and reason, written when it first appears and again only
 *    when it changes, so a past verdict that moves (a repeat count that grows, a story whose first call changes) is
 *    visible with its date and can be explained card by card.
 */
import type { MarketData } from "../alpaca";
import { query as q } from "../db";

/** Fill in the market's quote for live entries 20 minutes to 5 days old (the SIP is free once 15 minutes old). */
export async function fillEntryQuotes(data: MarketData | null, deadline = Date.now() + 120_000): Promise<string> {
  if (!data?.getQuoteAt) return "entry quotes: waiting for market data (Alpaca keys)";
  const rows = await q(`SELECT card_id, symbol, entry_at FROM tracks WHERE entry_basis LIKE 'live%' AND entry_nbbo_at IS NULL AND entry_nbbo_note IS NULL
    AND coalesce(entry_quote_source, '') <> 'Schwab' AND entry_at <= now() - interval '20 minutes' AND entry_at >= now() - interval '5 days' ORDER BY entry_at LIMIT 40`);
  let filled = 0, none = 0;
  for (const r of rows) {
    if (Date.now() > deadline) break;
    const at = new Date(r.entry_at);
    const quote = await data.getQuoteAt(String(r.symbol), at).catch((e: unknown) => { throw new Error(`entry quotes: Alpaca quotes failed for ${r.symbol}: ${e instanceof Error ? e.message.slice(0, 120) : e}`); });
    if (quote) { await q(`UPDATE tracks SET entry_nbbo_bid = $2, entry_nbbo_ask = $3, entry_nbbo_at = $4 WHERE card_id = $1`, [r.card_id, quote.bid, quote.ask, quote.t]); filled++; }
    else { await q(`UPDATE tracks SET entry_nbbo_note = 'no market quote in the minute before the entry' WHERE card_id = $1`, [r.card_id]); none++; }
  }
  return `entry quotes: ${filled} live entries given the market's bid and ask${none ? `, ${none} with none in the minute before` : ""}${rows.length ? "" : " (none waiting)"}`;
}

export interface VerdictRow { cardId: number; scored: boolean; reason: string | null; board: string; storyOf: number | null; versionId: number }

/** Pure: the verdicts that are new or differ from the last one logged for that card. */
export function changedVerdicts(now: VerdictRow[], last: Map<number, { scored: boolean; reason: string | null; board: string }>): VerdictRow[] {
  return now.filter((v) => { const p = last.get(v.cardId); return !p || p.scored !== v.scored || (p.reason ?? "") !== (v.reason ?? "") || p.board !== v.board; });
}

/** Log every card's verdict that is new or has changed since it was last logged. */
export async function logVerdicts(): Promise<string> {
  const { loadLedger } = await import("./ledger");
  const ledger = await loadLedger();
  const now: VerdictRow[] = [...ledger.rows.values()].map((r) => ({ cardId: r.cardId, scored: r.scored, reason: r.notScoredBecause, board: r.board, storyOf: r.storyOf, versionId: r.versionId }));
  const prev = await q(`SELECT DISTINCT ON (card_id) card_id, scored, reason, board FROM verdict_log ORDER BY card_id, at DESC`);
  const first = prev.length === 0;
  const changed = changedVerdicts(now, new Map(prev.map((p) => [Number(p.card_id), { scored: !!p.scored, reason: p.reason ?? null, board: String(p.board) }])));
  for (let i = 0; i < changed.length; i += 200) {
    const b = changed.slice(i, i + 200);
    await q(`INSERT INTO verdict_log (card_id, scored, reason, board, story_of, version_id) SELECT * FROM unnest($1::int[], $2::bool[], $3::text[], $4::text[], $5::int[], $6::int[])`,
      [b.map((v) => v.cardId), b.map((v) => v.scored), b.map((v) => v.reason), b.map((v) => v.board), b.map((v) => v.storyOf), b.map((v) => v.versionId)]);
  }
  const moved = first ? 0 : changed.filter((v) => prev.some((p) => Number(p.card_id) === v.cardId)).length;
  return `verdict log: ${first ? `${changed.length} cards' verdicts recorded for the first time` : `${changed.length - moved} new, ${moved} changed`}`;
}

export async function runRecordChecks(data: MarketData | null): Promise<string> {
  const quotes = await fillEntryQuotes(data).catch((e) => (e instanceof Error ? e.message : String(e)));
  const { tryLock } = await import("./store");
  const verdicts = (await tryLock("lock:verdict-log", 55)) ? await logVerdicts().catch((e) => `verdict log failed: ${e instanceof Error ? e.message : String(e)}`) : null;
  return [quotes, verdicts].filter(Boolean).join("; ");
}
