import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase, query as q } from "@/lib/db";
import { csvCell } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Signal studies as CSV (lib/scout/signal-studies.ts): ?table=odds | swings | prices (last 7 days) | fedreg | bluesky | lossreviews. Every row, oldest first. */
const SQL: Record<string, string> = {
  odds: `SELECT o.*, x.held_pct AS held_pct_to_latest_close FROM study_option_odds o LEFT JOIN call_excursions x ON x.card_id = o.card_id ORDER BY o.card_id`,
  swings: `SELECT * FROM study_pm_swings ORDER BY at`,
  prices: `SELECT * FROM study_pm_prices WHERE read_at >= now() - interval '7 days' ORDER BY read_at, venue, market_id`,
  fedreg: `SELECT * FROM study_fedreg ORDER BY first_seen`,
  bluesky: `SELECT * FROM study_bluesky ORDER BY day, term`,
  lossreviews: `SELECT card_id, at, symbol, direction, entry_date, worst_pct, worst_date, held_pct, cause, knowable, paragraph, missed, lesson, evidence, model, prompt_version FROM loss_reviews ORDER BY at`,
};

export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const table = new URL(request.url).searchParams.get("table") ?? "odds";
  if (!(table in SQL)) return NextResponse.json({ error: `table must be one of ${Object.keys(SQL).join(", ")}` }, { status: 400 });
  const rows = await q(SQL[table]);
  const head = rows.length ? Object.keys(rows[0]) : [];
  const cell = (v: unknown) => csvCell(Array.isArray(v) && v.every((x) => typeof x !== "object") ? v.join("|") : v instanceof Date ? v.toISOString() : v && typeof v === "object" ? JSON.stringify(v) : v);
  const body = [head.join(","), ...rows.map((r) => head.map((h) => cell(r[h])).join(","))].join("\n");
  return new NextResponse(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="trend-scout-signals-${table}-${new Date().toISOString().slice(0, 10)}.csv"` } });
}
