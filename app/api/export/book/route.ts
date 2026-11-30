import { NextResponse } from "next/server";
import { BOOK } from "@/config/book";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { loadBook } from "@/lib/scout/book-load";
import { csvCell } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * The Book as CSV: every paper position (size, shares, account value at entry, P&L, exit or due date), every scored
 * call the book did not trade and why, and the net position of every live account from its real fills. "mode" says
 * paper or live on every row; the two are never added together.
 */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const { book, checks, accounts, live } = await loadBook();
  const due = new Map(checks.map((c) => [c.cardId, c]));
  const acct = new Map(accounts.map((a) => [a.id, a.name]));
  const head = ["mode", "account", "row", "card_id", "symbol", "side", "player", "entry_date", "entry_price", "entry_price_after_splits", "account_value_at_entry", "target_dollars", "position_dollars", "shares", "shares_after_splits", "status", "exit_or_due_date", "exit_rule", "return", "pnl", "pnl_vs_spy", "pnl_vs_sector", "held_by_card", "joined_by_cards", "opposed_by_cards", "avg_cost", "last_price", "realized_pnl", "fees", "fills"];
  const rows: unknown[][] = [];
  for (const p of book.positions) {
    const x = due.get(p.cardId);
    rows.push(["paper", BOOK.account, "position", p.cardId, p.symbol, p.direction, p.player, p.entryDate, p.entryPrice, p.entryPriceToday, p.accountValueAtEntry, p.targetDollars, p.dollars, p.shares, p.sharesToday, p.closed ? "closed" : "open", p.closed ? p.exitDate : x?.deadlineDate ?? "", x?.rule ?? "", Math.round(p.ret * 10000) / 10000, p.pnl, p.pnlVsSpy, p.pnlVsSector, "", p.joined.join(" "), p.conflicts.join(" "), "", "", "", "", ""]);
  }
  for (const s of book.skips) rows.push(["paper", BOOK.account, "not traded", s.cardId, s.symbol, s.direction, s.player, s.entryDate, "", "", "", "", "", "", "", s.reason, "", "", "", "", "", "", s.heldBy ?? "", "", "", "", "", "", "", ""]);
  for (const n of live) rows.push(["live", acct.get(n.accountId) ?? n.accountId, "net position", "", n.symbol, n.shares > 0 ? "long" : n.shares < 0 ? "short" : "flat", "", "", "", "", "", "", "", n.shares, "", n.shares ? "open" : "closed", "", "", "", n.unrealized, "", "", "", "", "", n.avgCost, n.last, n.realized, n.fees, n.fills]);
  const summary = [["paper", BOOK.account, "summary", "", "", "", "", BOOK.startDate, "", "", book.start, "", "", "", "", `value ${book.value}; closed P&L ${book.realized}; open P&L ${book.unrealized}; vs SPY ${book.pnlVsSpy}; vs sector funds ${book.pnlVsSector}; long ${book.longGross}; short ${book.shortGross}; net ${book.net}; highest gross ${book.maxGrossPct}; exposure cap ${BOOK.grossCap ?? "none"}`, "", "", "", "", "", "", "", "", "", "", "", "", "", ""]];
  const csv = [head.join(","), ...[...summary, ...rows].map((r) => r.map(csvCell).join(","))].join("\n");
  return new NextResponse(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="trend-scout-book-${new Date().toISOString().slice(0, 10)}.csv"` } });
}
