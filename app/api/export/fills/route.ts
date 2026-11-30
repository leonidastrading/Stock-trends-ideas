import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import * as store from "@/lib/scout/store";
import { csvCell } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** CSV of every real fill (live accounts only; mode is always "live", so it can never be mixed with the paper book). */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const [accounts, fills, tracks] = await Promise.all([store.liveAccounts(), store.allFills(), store.allTracks()]);
  const acct = new Map(accounts.map((a) => [a.id, a]));
  const paper = new Map(tracks.map((t) => [t.cardId, t.entryPrice]));
  const head = ["fill_id", "mode", "account", "broker", "card_id", "symbol", "side", "qty", "price", "fees", "order_at", "filled_at", "borrow", "account_value_at_order", "paper_entry_price", "note", "recorded_at"];
  const rows = fills.map((f) => [f.id, "live", acct.get(f.accountId)?.name ?? f.accountId, acct.get(f.accountId)?.broker ?? "", f.cardId ?? "", f.symbol, f.side, f.qty, f.price, f.fees, f.orderAt, f.filledAt, f.borrow ?? "", f.accountValue ?? "", f.cardId !== null ? paper.get(f.cardId) ?? "" : "", f.note ?? "", f.recordedAt].map(csvCell).join(","));
  return new NextResponse([head.join(","), ...rows].join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="trend-scout-fills.csv"` } });
}
