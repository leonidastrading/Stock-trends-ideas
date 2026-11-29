import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { fate } from "@/lib/scout/inbox-report";
import { loadInboxResults } from "@/lib/scout/inbox-results-load";
import { csvCell } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** CSV of every inbox idea (one row per idea per file version) with its card, gate status, paper track and result. */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const { ideas, raw, results } = await loadInboxResults();
  const cols = raw.length ? Object.keys(raw[0]) : ["id"];
  const extra = ["fate", "result_closed", "result_return", "result_spy_return", "result_excess_vs_spy", "result_excess_vs_sector", "result_points", "result_exit_or_mark_date"];
  const cell = (v: unknown) => csvCell(Array.isArray(v) ? v.join(" | ") : v instanceof Date ? v.toISOString() : v);
  const rows = raw.map((r, n) => {
    const i = ideas[n];
    const x = i.cardId !== null && i.mergedInto === null ? results.get(i.cardId) : undefined;
    return [...cols.map((c) => cell(r[c])), ...[fate(i), x ? x.closed : "", x?.ret ?? "", x?.spyRet ?? "", x?.excess ?? "", x?.excessSector ?? "", x?.excess === null || x?.excess === undefined ? "" : Math.round(x.excess * 1000), x ? x.exitDate ?? "open" : ""].map(cell)].join(",");
  });
  return new NextResponse([[...cols, ...extra].join(","), ...rows].join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="trend-scout-inbox-ideas.csv"` } });
}
