import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { loadIdeas } from "@/lib/scout/ideas-load";
import { boardLines, PLAYER_LABEL, playerOf, score, storiesOf, toRound, type Line } from "@/lib/scout/scoreboard";
import { repeatCards } from "@/lib/scout/dedupe";
import { notScoredBecause } from "@/lib/scout/scored";
import * as store from "@/lib/scout/store";
import { csvCell } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const r4 = (x: number | null | undefined) => (x === null || x === undefined ? null : Math.round(x * 10000) / 10000);

/**
 * The Scoreboard as CSV, built the same way as the page. ?v=frozen (the default once frozen), ?v=latest or ?v=all, as
 * the page's views. ?rows=calls: one row per call (every call, with its story and whether it counts) instead of the leaderboard.
 */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const url = new URL(request.url);
  const asked = url.searchParams.get("v");
  const frozen = await import("@/lib/scout/freeze").then(({ frozenVersion }) => frozenVersion()).catch(() => null);
  const view = asked === "latest" ? "latest" : asked === "all" || !frozen ? "all" : "frozen";
  const perCall = url.searchParams.get("rows") === "calls";
  const [cards, tracks, candidates, calibrated, versions] = await Promise.all([store.allCards(), store.allTracks(), store.candidatesSince(3650), store.calibratedVersionIds(), store.listVersions()]);
  const termByCard = new Map(candidates.filter((c) => c.cardId).map((c) => [c.cardId!, c.term]));
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const ideas = await loadIdeas(cards, tracks);
  const every = ideas.map((i) => {
    const c = cardById.get(i.cardId)!;
    return toRound(i, playerOf(c.origin, termByCard.get(c.id)), typeof c.card.confidence === "number" ? c.card.confidence : null, calibrated.has(c.versionId), { versionId: c.versionId, term: termByCard.get(c.id) });
  });
  const latest = versions.at(-1) ?? null;
  const rounds = view === "frozen" && frozen ? every.filter((r) => r.versionId === frozen.versionId) : view === "latest" && latest ? every.filter((r) => r.versionId === latest.id) : every;
  const stamp = new Date().toISOString().slice(0, 10);
  const send = (header: string[], rows: unknown[][], name: string) =>
    new NextResponse([header.join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}-${view}-${stamp}.csv"` } });

  if (perCall) {
    // Which call stands for its story (the first of a repeated call), so the rows add up to the leaderboard.
    const counted = new Set(storiesOf(rounds.filter((r) => !r.study && score(r) !== null)).map((st) => st.first.cardId));
    const header = ["card_id", "player", "board", "side", "symbol", "entry_date", "exit_date", "closed", "scored", "not_scored_because", "counts_as_story", "points_vs_sector", "points_vs_spy", "return", "sector_fund_return", "spy_return", "excess_vs_sector", "excess_vs_spy", "version"];
    const rows: unknown[][] = rounds.map((r) => [r.cardId, PLAYER_LABEL[r.player], r.study ? `study only: ${r.study}` : "leaderboard", r.direction, r.symbol, r.entryDate, r.exitDate ?? "", r.closed, !r.study && counted.has(r.cardId), r.study ? `study only: ${r.study}` : counted.has(r.cardId) ? "" : "repeat of an earlier call in the same story", counted.has(r.cardId), score(r), r.points, r4(r.ret), r4(r.sectorRet), r4(r.spyRet), r4(r.excessSector), r4(r.excess), r.versionId ?? ""]);
    // Every other card with a price (a track, or a shadow entry for a held-back card), with the reason it is not scored.
    const inRounds = new Set(rounds.map((r) => r.cardId));
    const repeats = repeatCards(cards, termByCard);
    const trackOf = new Map(tracks.map((t) => [t.cardId, t]));
    const entries = await store.callEntries().catch(() => [] as store.CallEntry[]);
    const entryOf = new Map(entries.map((e) => [e.cardId, e]));
    const versionOk = (v: number) => (view === "frozen" && frozen ? v === frozen.versionId : view !== "latest" || !latest || v === latest.id);
    for (const c of cards) {
      if (inRounds.has(c.id) || !versionOk(c.versionId)) continue;
      const t = trackOf.get(c.id), e = entryOf.get(c.id);
      if (!t && !e) continue;
      const why = notScoredBecause({ status: c.status, hasTrack: !!t, entered: !!t?.entryDate, excluded: !!t?.excluded, priceUnverified: !!t?.priceCheck, repeatOf: repeats.get(c.id) ?? null })
        ?? "no result yet (no price since entry)";
      rows.push([c.id, PLAYER_LABEL[playerOf(c.origin, termByCard.get(c.id))], "not scored", t?.direction ?? e?.direction ?? c.direction, t?.symbol ?? e?.symbol ?? c.primaryTicker, t?.entryDate ?? e?.entryDate ?? "", t?.exitDate ?? "", !!t?.exitDate, false, why, false, null, null, null, null, null, null, null, c.versionId]);
    }
    return send(header, rows, "trend-scout-scoreboard-calls");
  }

  const line = (l: Line, board: string) => [board, PLAYER_LABEL[l.player], l.side, l.stories, l.calls, l.open, l.closed, l.wins, r4(l.hitRate), l.median, l.trimmed, l.closed ? l.banked : null, l.closed ? l.bankedSpy : null, l.open ? l.inPlay : null, r4(l.luck),
    l.best ? `${l.best.symbol} ${l.best.direction}` : "", l.best ? score(l.best) : null, l.worst ? `${l.worst.symbol} ${l.worst.direction}` : "", l.worst ? score(l.worst) : null];
  const header = ["board", "player", "side", "stories", "calls", "open", "stories_closed", "wins", "hit_rate", "median_points", "mean_without_best_and_worst", "banked_points_vs_sector", "banked_points_vs_spy", "in_play_points", "luck_p_value", "best", "best_points", "worst", "worst_points"];
  const rows = [...boardLines(rounds.filter((r) => !r.study)).map((l) => line(l, "leaderboard")), ...boardLines(rounds.filter((r) => r.study)).map((l) => line(l, "study only"))];
  return send(header, rows, "trend-scout-scoreboard");
}
