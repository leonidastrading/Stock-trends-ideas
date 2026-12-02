import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase, query as q } from "@/lib/db";
import { csvCell } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The verdict log as CSV (lib/scout/record-checks.ts): every card's scored / not-scored verdict, logged when it first
 * appeared and again each time it changed. Default: only cards whose verdict changed after it was first logged, each
 * change beside the one before. ?all=1: every row.
 */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const all = new URL(request.url).searchParams.get("all") === "1";
  const rows = await q(`SELECT v.card_id, c.created_at AS card_created_at, v.at, v.scored, v.reason, v.board, v.story_of, v.version_id,
      lag(v.scored) OVER w AS scored_before, lag(v.reason) OVER w AS reason_before, lag(v.at) OVER w AS logged_before
    FROM verdict_log v JOIN cards c ON c.id = v.card_id
    ${all ? "" : "WHERE v.card_id IN (SELECT card_id FROM verdict_log GROUP BY card_id HAVING count(*) > 1)"}
    WINDOW w AS (PARTITION BY v.card_id ORDER BY v.at) ORDER BY v.card_id, v.at`);
  const head = ["card_id", "card_created_at", "logged_at", "scored", "reason", "board", "story_of_card", "version", "scored_before", "reason_before", "logged_before"];
  const val = (v: unknown) => csvCell(v instanceof Date ? v.toISOString() : v);
  const body = [head.join(","), ...rows.map((r) => [r.card_id, r.card_created_at, r.at, r.scored, r.reason, r.board, r.story_of, r.version_id, r.scored_before, r.reason_before, r.logged_before].map(val).join(","))].join("\n");
  return new NextResponse(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="trend-scout-verdict-changes-${new Date().toISOString().slice(0, 10)}.csv"` } });
}
