import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { bookSettings } from "@/lib/scout/book-settings";
import { LEDGER_COLUMNS, loadLedger } from "@/lib/scout/ledger";
import { boardLines, PLAYER_LABEL, score, type Line } from "@/lib/scout/scoreboard";
import * as store from "@/lib/scout/store";
import { csvCell } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const r4 = (x: number | null | undefined) => (x === null || x === undefined ? null : Math.round(x * 10000) / 10000);

/**
 * The Scoreboard as CSV, from the call ledger (lib/scout/ledger.ts), the same one the cards export and the Book read.
 * Every version by default, each row saying whether its version is the frozen one ("rules"); ?v=frozen or ?v=latest
 * narrow it as the page's views do. ?rows=calls: one row per card with a price (scored or not, with the reason, the
 * market-adjusted result, the book's position, the exit rule and due date) instead of the leaderboard.
 */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const url = new URL(request.url);
  const asked = url.searchParams.get("v");
  const perCall = url.searchParams.get("rows") === "calls";
  const [ledger, versions] = await Promise.all([loadLedger(bookSettings((k) => url.searchParams.get(k))), store.listVersions()]);
  const latest = versions.at(-1) ?? null;
  const view = asked === "latest" ? "latest" : asked === "frozen" && ledger.frozen ? "frozen" : "all";
  const cards = new Map((await store.allCards()).map((c) => [c.id, c.createdAt]));
  const inView = (v: number | undefined, cardId: number) => view === "all" || (view === "frozen" ? v === ledger.frozen!.versionId && (cards.get(cardId) ?? "") >= ledger.frozen!.frozenAt : v === latest?.id);
  const stamp = new Date().toISOString().slice(0, 10);
  const send = (header: string[], rows: unknown[][], name: string) =>
    new NextResponse([header.join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}-${view}-${stamp}.csv"` } });

  if (perCall) {
    const base: Array<[string, (r: import("@/lib/scout/ledger").LedgerRow) => unknown]> = [
      ["card_id", (r) => r.cardId], ["player", (r) => r.player], ["board", (r) => r.board], ["side", (r) => r.direction], ["symbol", (r) => r.symbol],
      ["entry_date", (r) => r.entryDate ?? ""], ["entry_price", (r) => r.entryPrice], ["exit_date", (r) => r.exitDate ?? ""], ["exit_reason", (r) => r.exitReason ?? ""], ["closed", (r) => r.closed],
    ];
    const cols = [...base, ...LEDGER_COLUMNS];
    const rows = [...ledger.rows.values()].filter((r) => inView(r.versionId, r.cardId)).sort((a, b) => a.cardId - b.cardId).map((r) => cols.map(([, f]) => f(r)));
    return send(cols.map(([h]) => h), rows, "trend-scout-scoreboard-calls");
  }

  const rounds = ledger.rounds.filter((r) => inView(r.versionId, r.cardId));
  // Repeats the loader left out (the calls file's "repeat of card #…" rows on the scored boards), plus the story grouping's.
  const dropped = new Map<string, number>();
  for (const r of ledger.rows.values()) {
    if (!inView(r.versionId, r.cardId) || !(r.notScoredBecause ?? "").startsWith("repeat of card #") || r.board !== "not scored") continue;
    const first = ledger.rows.get(r.storyOf ?? Number((r.notScoredBecause ?? "").match(/#(\d+)/)?.[1]));
    const board = first?.board.startsWith("study") ? "study" : "leaderboard";
    const key = `${r.player}|${r.direction}|${board}`;
    dropped.set(key, (dropped.get(key) ?? 0) + 1);
  }
  const line = (l: Line, board: string) => [board, PLAYER_LABEL[l.player], l.side, l.stories, l.calls - l.stories + (dropped.get(`${PLAYER_LABEL[l.player]}|${l.side}|${board === "leaderboard" ? "leaderboard" : "study"}`) ?? 0), l.open, l.closed, l.wins, r4(l.hitRate), l.median, l.trimmed, l.closed ? l.banked : null, l.closed ? l.bankedSpy : null, l.open ? l.inPlay : null, r4(l.luck),
    l.best ? `${l.best.symbol} ${l.best.direction}` : "", l.best ? score(l.best) : null, l.worst ? `${l.worst.symbol} ${l.worst.direction}` : "", l.worst ? score(l.worst) : null];
  const header = ["board", "player", "side", "scored_calls", "repeats_not_scored", "open", "closed", "wins", "hit_rate", "median_points", "mean_without_best_and_worst", "banked_points_vs_sector", "banked_points_vs_spy", "in_play_points", "luck_p_value", "best", "best_points", "worst", "worst_points"];
  const rows = [...boardLines(rounds.filter((r) => !r.study)).map((l) => line(l, "leaderboard")), ...boardLines(rounds.filter((r) => r.study)).map((l) => line(l, "study only"))];
  return send(header, rows, "trend-scout-scoreboard");
}
