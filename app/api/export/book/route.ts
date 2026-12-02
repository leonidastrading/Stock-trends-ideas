import { NextResponse } from "next/server";
import { BOOK } from "@/config/book";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { loadBook } from "@/lib/scout/book-load";
import { bookSettings } from "@/lib/scout/book-settings";
import { csvCell } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * The Book as CSV. Default: the per-call measures first (they do not depend on size), the account summary, every
 * paper position, every scored call the book did not trade and why, and each live account's net position from its
 * real fills; "mode" says paper or live on every row, and the two are never added together. ?table=daily: the book
 * day by day (positions open, opened, closed, long and short dollars, gross and net exposure as multiples of the
 * account). ?pct=, ?cap= (a multiple or none), ?start=, ?maxPerDay=, ?rankBy=, ?include=, ?exclude=: re-run the same calls
 * (book settings, never rules; see lib/scout/book-settings.ts).
 */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const url = new URL(request.url);
  const settings = bookSettings((k) => url.searchParams.get(k));
  const { book, rules, measures, days, checks, accounts, live } = await loadBook(settings);
  const stamp = new Date().toISOString().slice(0, 10);
  const send = (lines: unknown[][], name: string) => new NextResponse(lines.map((r) => r.map(csvCell).join(",")).join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}-${stamp}.csv"` } });
  const sizing = `position ${rules.positionPct}; cap ${rules.grossCap ?? "none"}; start ${rules.startValue}; most new per day ${rules.maxNewPerDay ?? "no limit"}; ranked by ${rules.rankBy ?? "card order"}; include ${rules.include?.join("|") || "all"}; exclude ${rules.exclude?.join("|") || "none"}`;

  if (url.searchParams.get("table") === "daily") {
    const head = ["mode", "account", "date", "positions_open", "opened", "closed", "long_dollars", "short_dollars", "account_value", "gross_multiple", "net_multiple", "sizing"];
    return send([head, ...days.map((d) => ["paper", BOOK.account, d.date, d.open, d.opened, d.closed, d.long, d.short, d.value, d.grossMultiple, d.netMultiple, sizing])], "trend-scout-book-daily");
  }

  const due = new Map(checks.map((c) => [c.cardId, c]));
  const acct = new Map(accounts.map((a) => [a.id, a.name]));
  const head = ["mode", "account", "row", "card_id", "symbol", "side", "player", "entry_date", "entry_price", "entry_price_after_splits", "account_value_at_entry", "target_dollars", "position_dollars", "shares", "shares_after_splits", "status", "exit_or_due_date", "exit_rule", "return", "pnl", "pnl_vs_spy", "pnl_vs_sector", "held_by_card", "joined_by_cards", "opposed_by_cards", "note", "avg_cost", "last_price", "realized_pnl", "fees", "fills"];
  const row = (o: Record<string, unknown>) => head.map((h) => (h in o ? o[h] : ""));
  const lines: unknown[][] = [head];
  // The per-call measures lead: average gain per call, share right, and against SPY and the sector fund.
  // Each line says which calls it covers in its own text: every scored call the book was offered (including calls that
  // joined a position, were opposite one, were under $5 or could not be borrowed), so the counts are calls, not positions.
  const groups = [
    ["per call, all scored", "all scored calls, open and closed (open ones marked at the latest close)", measures.all],
    ["per call, closed only", "scored calls whose paper trade has closed (exit taken)", measures.closed],
  ] as const;
  for (const [k, what, m] of groups)
    lines.push(row({ mode: "paper", account: BOOK.account, row: k, status: `${what}: ${m.calls} calls; right ${m.right} (${m.shareRight ?? ""}); average gain ${m.avgGain ?? ""}; average vs SPY ${m.avgVsSpy ?? ""}; average vs sector fund ${m.avgVsSector ?? ""}. Calls, not positions: a call that joined a position or was not traded counts here too` }));
  const grossX = (book.longGross + book.shortGross) / book.value, maxX = Math.max(book.maxGrossPct, ...days.map((d) => d.grossMultiple));
  const ret = book.value / book.start - 1;
  lines.push(row({ mode: "paper", account: BOOK.account, row: "account summary", entry_date: BOOK.startDate, account_value_at_entry: book.start,
    status: `value ${book.value}; return ${Math.round(ret * 10000) / 10000}${grossX > 1 || maxX > 1 ? ` (leveraged: gross ${grossX.toFixed(2)}x now, ${maxX.toFixed(2)}x at most)` : ""}; closed P&L ${book.realized}; open P&L ${book.unrealized}; vs SPY ${book.pnlVsSpy}; vs sector funds ${book.pnlVsSector}; long ${book.longGross}; short ${book.shortGross}; net ${book.net}; ${sizing}` }));
  for (const p of book.positions) {
    const x = due.get(p.cardId);
    lines.push(row({ mode: "paper", account: BOOK.account, row: "position", card_id: p.cardId, symbol: p.symbol, side: p.direction, player: p.player, entry_date: p.entryDate, entry_price: p.entryPrice, entry_price_after_splits: p.entryPriceToday,
      account_value_at_entry: p.accountValueAtEntry, target_dollars: p.targetDollars, position_dollars: p.dollars, shares: p.shares, shares_after_splits: p.sharesToday, status: p.closed ? "closed" : "open",
      exit_or_due_date: p.closed ? p.exitDate : x?.deadlineDate ?? "", exit_rule: x?.rule ?? "", return: Math.round(p.ret * 10000) / 10000, pnl: p.pnl, pnl_vs_spy: p.pnlVsSpy, pnl_vs_sector: p.pnlVsSector,
      joined_by_cards: p.joined.join(" "), opposed_by_cards: p.conflicts.join(" "), note: p.note ?? "" }));
  }
  for (const s of book.skips) lines.push(row({ mode: "paper", account: BOOK.account, row: "not traded", card_id: s.cardId, symbol: s.symbol, side: s.direction, player: s.player, entry_date: s.entryDate, status: `not traded: ${s.reason}`, held_by_card: s.heldBy ?? "" }));
  for (const n of live) lines.push(row({ mode: "live", account: acct.get(n.accountId) ?? n.accountId, row: "net position", symbol: n.symbol, side: n.shares > 0 ? "long" : n.shares < 0 ? "short" : "flat", shares: n.shares, status: n.shares ? "open" : "closed", pnl: n.unrealized, avg_cost: n.avgCost, last_price: n.last, realized_pnl: n.realized, fees: n.fees, fills: n.fills }));
  return send(lines, "trend-scout-book");
}
