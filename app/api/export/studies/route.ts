import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase, query as q } from "@/lib/db";
import { csvCell } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The studies and desks as CSV, every row, for the Downloads page: ?table=<one of STUDY_TABLES>. */
const STUDY_SQL: Record<string, string> = {
  fades: `SELECT * FROM daytrade_fades ORDER BY trade_date, rank`,
  gap_fade: `SELECT t.*, d.status AS day_status FROM gapfade_trades t JOIN gapfade_days d USING (trade_date) ORDER BY t.trade_date, t.grp, t.gap_pct DESC`,
  gap_fade_days: `SELECT * FROM gapfade_days ORDER BY trade_date`,
  joins: `SELECT * FROM daytrade_joins ORDER BY trade_date, joined_at`,
  daytrade_readings: `SELECT s.taken_at, i.* FROM daytrade_snaps s, jsonb_to_recordset(s.items) AS i(rank int, symbol text, name text, exchange text, watchers int, score numeric, price numeric, "prevClose" numeric, summary text) ORDER BY s.taken_at, i.rank`,
  market_calls: `SELECT trade_date, called_at, definition, price, prev_close, move_at_call_pct, price_call, call, confidence, summary, reasons, key_news, risks, events_today, model, cost_usd, close_price, move_pct, right_call, price_right FROM market_calls ORDER BY trade_date`,
  market_call_briefings: `SELECT trade_date, called_at, briefing FROM market_calls ORDER BY trade_date`,
  convert_deals: `SELECT * FROM convert_deals ORDER BY filed, symbol`,
  desk_marks: `SELECT * FROM desk_marks ORDER BY desk, entry_date`,
  stocktwits_trending: `SELECT * FROM st_snapshots ORDER BY 1`,
  themes: `SELECT * FROM theme_runs ORDER BY 1`,
  earnings_reactions: `SELECT * FROM earnings_reactions ORDER BY 1`,
  drift_list: `SELECT * FROM drift_list ORDER BY 1`,
  upgrades: `SELECT * FROM upgrade_list ORDER BY 1`,
  insider_buys: `SELECT * FROM insider_buys ORDER BY 1`,
  congress_trades: `SELECT * FROM congress_trades ORDER BY 1`,
  bubbles: `SELECT * FROM bubble_events ORDER BY 1`,
  rumors: `SELECT * FROM rumors ORDER BY 1`,
  rumor_checks: `SELECT * FROM rumor_checks ORDER BY 1`,
  missed_reviews: `SELECT * FROM missed_reviews ORDER BY 1`,
  lessons: `SELECT * FROM scout_lessons ORDER BY 1`,
  fact_checks: `SELECT * FROM fact_checks ORDER BY 1`,
  second_opinions: `SELECT * FROM second_opinions ORDER BY 1`,
  thesis_checks: `SELECT * FROM thesis_checks ORDER BY 1`,
  excursions: `SELECT * FROM call_excursions ORDER BY 1`,
  call_entries: `SELECT * FROM call_entries ORDER BY 1`,
  borrow: `SELECT * FROM borrow_readings ORDER BY 1`,
  freezes: `SELECT * FROM version_freezes ORDER BY 1`,
  ai_costs: `SELECT * FROM llm_calls ORDER BY 1`,
};

export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const table = new URL(request.url).searchParams.get("table") ?? "";
  if (!(table in STUDY_SQL)) return NextResponse.json({ error: `table must be one of ${Object.keys(STUDY_SQL).join(", ")}` }, { status: 400 });
  const rows = await q(STUDY_SQL[table]);
  const head = rows.length ? Object.keys(rows[0]) : [];
  const cell = (v: unknown) => csvCell(Array.isArray(v) && v.every((x) => typeof x !== "object") ? v.join("|") : v instanceof Date ? v.toISOString() : v && typeof v === "object" ? JSON.stringify(v) : v);
  const body = [head.join(","), ...rows.map((r) => head.map((h) => cell(r[h])).join(","))].join("\n");
  return new NextResponse(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="trend-scout-${table.replace(/_/g, "-")}-${new Date().toISOString().slice(0, 10)}.csv"` } });
}
