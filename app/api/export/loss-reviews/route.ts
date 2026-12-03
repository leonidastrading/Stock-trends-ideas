import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase, query as q } from "@/lib/db";
import { LOSS_REVIEW_PROMPT } from "@/lib/scout/loss-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The loss reviews as a training file (JSON Lines): one line per review with the instructions, the exact text the
 * model was shown (the card, the prices, the earnings report's place, the headlines) and the review it wrote, plus
 * the card's outcome. The plain table is /api/export/signals?table=lossreviews.
 */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const rows = await q(`SELECT * FROM loss_reviews ORDER BY at`);
  const lines = rows.map((r) => JSON.stringify({
    card_id: Number(r.card_id), reviewed_at: r.at instanceof Date ? r.at.toISOString() : r.at, symbol: r.symbol, direction: r.direction,
    outcome: { entry_date: String(r.entry_date).slice(0, 10), worst_pct: r.worst_pct, worst_date: String(r.worst_date).slice(0, 10), held_pct: r.held_pct },
    system: LOSS_REVIEW_PROMPT, input: r.input_text,
    output: { cause: r.cause, knowable_when_written: r.knowable, paragraph: r.paragraph, what_the_card_missed: r.missed, lesson: r.lesson, evidence: r.evidence },
    model: r.model, prompt_version: r.prompt_version,
  }));
  return new NextResponse(lines.join("\n"), { headers: { "content-type": "application/x-ndjson; charset=utf-8", "content-disposition": `attachment; filename="trend-scout-loss-reviews-${new Date().toISOString().slice(0, 10)}.jsonl"` } });
}
