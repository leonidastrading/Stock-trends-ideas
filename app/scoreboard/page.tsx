import { after } from "next/server";
import { Suspense } from "react";
import PaperPortfolio from "@/components/PaperPortfolio";
import { loadBook } from "@/lib/scout/book-load";
import { profilesForCards, shortPct, SIZE_KEYS, sizeKey } from "@/lib/scout/card-profiles";
import { tradeGroups } from "@/lib/scout/equity";
import { band, CONF_BANDS, SCORE_BANDS, SCORE_FILTERS, SHORT_BANDS } from "@/lib/scout/idea-bands";
import { FREEZE } from "@/config/freeze";
import SetupNotice from "@/components/SetupNotice";
import { KIND_LABEL, SCOUT, type Kind } from "@/config/scout";
import { hasDatabase } from "@/lib/db";
import { toEt } from "@/lib/time";
import { loadIdeas } from "@/lib/scout/ideas-load";
import { botOf } from "@/lib/scout/card-files";
import { droppedRepeatCounts } from "@/lib/scout/scored";
import { heldBackResult, heldBackStats } from "@/lib/scout/held-back";
import { dealKey } from "@/lib/scout/deal-filter";
import { fadeReturn, fadeRows, fadeStats, type FadeRow } from "@/lib/scout/daytrade";
import { DESK_LABEL, MARKS, deskMarks, markStats, type MarkRow } from "@/lib/scout/desk-marks";

const fmtPct = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(1)}%`;
import { repeatCards } from "@/lib/scout/dedupe";
import { boardLines, byKind, byVerdict, calibration, LATE_REASONS, lateReason, MOVE_BANDS, moveBand, moveToward, PLAYER_LABEL, PLAYERS, playerOf, playerTerm, score, splitBy, splitMarked, STAKE, storiesOf, STORY_DAYS, STUDY_ONLY, studyReason, toRound, verdictGroup, type Line, type MarkedRow, type Round, type SplitRow } from "@/lib/scout/scoreboard";
import { ruleRows } from "@/lib/scout/rule-books";
import { SIZE_GROUPS, sizeGroup } from "@/lib/scout/card";
import type { RuleLine } from "@/lib/scout/rule-lines";
import { crowdingFor, STAGE_LABEL, timing } from "@/lib/scout/crowding";
import * as store from "@/lib/scout/store";
import { PASS_MARK } from "@/config/pass-mark";
import { bothSides, dayRanks, loadCallFacts, markRows as passMarkRows, oncePerStock, oppositePairs, pairLine, pairsByDesk, pairsByRank, WHAT_IF, whatIfRow, type CallFact, type DeskPairs, type OppositePair, type PairLine, type WhatIfRow } from "@/lib/scout/what-if";

const FREEZE_FROM = FREEZE.from;

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const pts = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toLocaleString("en-US")}`);
const cls = (x: number | null | undefined) => (!x ? "" : x > 0 ? "pos" : "neg");
const pc = (x: number | null) => (x === null ? "—" : `${Math.round(x * 100)}%`);

function luckText(s: { closed: number; luck: number | null }): string {
  if (s.closed < 10) return s.closed ? `${s.closed} closed: too few to tell` : "none closed yet";
  if (s.luck === null) return "—";
  if (s.luck < 0.05) return `a coin does this ${pc(s.luck)} of the time: looks like skill`;
  return `a coin does this ${pc(s.luck)} of the time: could be luck`;
}

function SplitTable({ title, rows }: { title: string; rows: SplitRow[] }) {
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>{title}</th><th className="num">Calls</th><th className="num">Closed</th><th className="num">Won</th><th className="num">Hit rate</th><th className="num">Banked</th><th className="num">Per call</th></tr></thead>
      <tbody>
        {rows.map((r) => <tr key={r.key}><td>{r.key}</td><td className="num">{r.calls}</td><td className="num">{r.closed}</td><td className="num">{r.wins}</td><td className="num">{pc(r.hitRate)}</td><td className={`num ${cls(r.banked)}`}>{pts(r.banked)}</td><td className={`num ${cls(r.avg)}`}>{pts(r.avg)}</td></tr>)}
        {rows.length === 0 && <tr><td colSpan={7} className="muted small">No calls with a reading yet.</td></tr>}
      </tbody>
    </table></div>
  );
}

function PairTables({ lines, desks }: { lines: PairLine[]; desks: DeskPairs[] }) {
  const of = (won: number, n: number) => (n ? `${won} of ${n} (${Math.round((100 * won) / n)}%)` : "—");
  const pct = (v: number | null) => (v === null ? "—" : `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(2)}%`);
  if (!lines[0]?.pairs) return <p className="small muted">No opposite pairs here.</p>;
  return (
    <>
      <div className="table-wrap"><table>
        <thead><tr><th>Pairs</th><th className="num">Pairs</th><th className="num">First call won</th><th className="num">Second call won</th><th className="num">Second call, average</th></tr></thead>
        <tbody>{lines.map((l) => <tr key={l.key}><td>{l.key}</td><td className="num">{l.pairs}</td><td className="num">{of(l.firstWon, l.pairs)}</td><td className="num">{of(l.secondWon, l.pairs)}</td><td className={`num ${cls(l.secondAvg)}`}>{pct(l.secondAvg)}</td></tr>)}</tbody>
      </table></div>
      <div className="table-wrap" style={{ marginTop: 8 }}><table>
        <thead><tr><th>Desk</th><th className="num">Made the first call: won</th><th className="num">Made the second call: won</th></tr></thead>
        <tbody>{desks.map((d) => <tr key={d.desk}><td>{d.desk}</td><td className="num">{of(d.wonAsFirst, d.asFirst)}</td><td className="num">{of(d.wonAsSecond, d.asSecond)}</td></tr>)}</tbody>
      </table></div>
    </>
  );
}

function WhatIfTable({ rows }: { rows: WhatIfRow[] }) {
  const pct = (v: number | null, d = 2) => (v === null ? "—" : `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)}%`);
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>Group</th><th className="num">Calls</th><th className="num">Held to now</th><th className="num">Against SPY</th><th className="num">Made money</th><th className="num">With the target</th><th className="num">Reached it</th><th className="num">Gapped past it</th><th className="num">Average gap fill</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.key}><td>{r.key}</td><td className="num">{r.calls}</td><td className={`num ${cls(r.hold)}`}>{pct(r.hold)}</td><td className={`num ${cls(r.overSpy)}`}>{pct(r.overSpy)}</td><td className="num">{r.winPct === null ? "—" : `${r.winPct.toFixed(0)}%`}</td><td className={`num ${cls(r.withTarget)}`}>{pct(r.withTarget)}</td><td className="num">{r.hits}</td><td className="num">{r.gapped}</td><td className="num">{pct(r.gapFill, 1)}</td></tr>)}</tbody>
    </table></div>
  );
}

function MarkedTable({ title, rows }: { title: string; rows: MarkedRow[] }) {
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>{title}</th><th className="num">Calls</th><th className="num">Ahead of SPY</th><th className="num">Share ahead</th><th className="num">Per call</th><th className="num">Middle call</th><th className="num">Closed (won)</th></tr></thead>
      <tbody>
        {rows.map((r) => <tr key={r.key}><td>{r.key}</td><td className="num">{r.calls}</td><td className="num">{r.ahead}</td><td className="num">{pc(r.aheadRate)}</td><td className={`num ${cls(r.avg)}`}>{pts(r.avg)}</td><td className={`num ${cls(r.median)}`}>{pts(r.median)}</td><td className="num">{r.closed} ({r.wins})</td></tr>)}
        {rows.length === 0 && <tr><td colSpan={7} className="muted small">No calls with a reading yet.</td></tr>}
      </tbody>
    </table></div>
  );
}

function Call({ r }: { r: Round }) {
  return <b className={r.direction === "long" ? "pos" : "neg"}>{r.direction === "long" ? "▲" : "▼"} {r.symbol}</b>;
}

function LinesTable({ lines, empty, dropped, board }: { lines: Line[]; empty: string; dropped: Map<string, number>; board: "leaderboard" | "study" }) {
  const firstOf = new Set<string>();
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Player</th><th>Side</th><th className="num">Stories closed</th><th className="num">Hit rate</th><th className="num">Median</th><th className="num">Mean without best and worst</th><th className="num">Banked</th><th className="num">In play</th><th>Luck check</th><th>Best · worst</th></tr></thead>
        <tbody>
          {lines.map((l) => {
            const first = !firstOf.has(l.player);
            firstOf.add(l.player);
            return (
              <tr key={`${l.player}${l.side}`}>
                <td>{first ? <b>{PLAYER_LABEL[l.player]}</b> : null}</td>
                <td className={l.side === "long" ? "pos" : "neg"}>{l.side === "long" ? "▲ longs" : "▼ shorts"}<div className="small muted">{l.stories} scored{(() => { const n = l.calls - l.stories + (dropped.get(`${l.player}|${l.side}|${board}`) ?? 0); return n ? ` · ${n} ${n === 1 ? "repeat" : "repeats"} not scored` : ""; })()} · {l.open} open</div></td>
                <td className="num">{l.closed || "—"}</td>
                <td className="num">{l.closed ? <>{pc(l.hitRate)}<div className="small muted">{l.wins} of {l.closed}</div></> : "—"}</td>
                <td className={`num ${cls(l.median)}`}><b>{pts(l.median)}</b></td>
                <td className={`num ${cls(l.trimmed)}`}>{pts(l.trimmed)}</td>
                <td className={`num ${cls(l.banked)}`}>{l.closed ? pts(l.banked) : "—"}<div className="small muted">{l.closed ? `${pts(l.bankedSpy)} vs SPY` : ""}</div></td>
                <td className={`num ${cls(l.inPlay)}`}>{l.open ? pts(l.inPlay) : "—"}</td>
                <td className="small secondary">{luckText(l)}</td>
                <td className="small">{l.best ? <><Call r={l.best} /> <span className={cls(score(l.best))}>{pts(score(l.best))}</span></> : "—"}{l.worst ? <> · <Call r={l.worst} /> <span className={cls(score(l.worst))}>{pts(score(l.worst))}</span></> : ""}</td>
              </tr>
            );
          })}
          {lines.length === 0 && <tr><td colSpan={10} className="muted">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function RulesTable({ rows }: { rows: RuleLine[] }) {
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>Rule</th><th>Side</th><th className="num">Trades</th><th className="num">Closed</th><th className="num">Hit rate</th><th className="num">Median</th><th className="num">Mean without best and worst</th><th className="num">Banked</th><th className="num">In play</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.rule}>
            <td><b>{r.rule}</b><div className="small muted">{r.about}</div></td>
            <td className={r.side === "long" ? "pos" : "neg"}>{r.side === "long" ? "▲ long" : "▼ short"}</td>
            <td className="num">{r.trades}<div className="small muted">{r.open} open</div></td><td className="num">{r.closed || "—"}</td>
            <td className="num">{r.closed ? <>{pc(r.hitRate)}<div className="small muted">{r.wins} of {r.closed}</div></> : "—"}</td>
            <td className={`num ${cls(r.median)}`}><b>{pts(r.median)}</b></td><td className={`num ${cls(r.trimmed)}`}>{pts(r.trimmed)}</td>
            <td className={`num ${cls(r.banked)}`}>{r.closed ? pts(r.banked) : "—"}</td><td className={`num ${cls(r.inPlay)}`}>{r.open ? pts(r.inPlay) : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

export default async function ScoreboardPage({ searchParams }: { searchParams: Promise<{ v?: string }> }) {
  if (!hasDatabase()) return <SetupNotice />;
  const asked = (await searchParams).v;
  // The frozen rules (config/freeze.ts) are the default view once a freeze is recorded: one set of rules per result.
  const frozen = await import("@/lib/scout/freeze").then(({ frozenVersion }) => frozenVersion()).catch(() => null);
  const view: "frozen" | "latest" | "all" = asked === "latest" ? "latest" : asked === "all" ? "all" : asked === "frozen" || frozen ? (frozen ? "frozen" : "all") : "all";
  const [cards, tracks, candidates, reviews, calibrated, versions, cardFiles, excursions, callEntries, noteTags, callFacts] = await Promise.all([store.allCards(), store.allTracks(), store.candidatesSince(3650), store.allReviews(), store.calibratedVersionIds(), store.listVersions(), store.allCardFiles().catch(() => [] as store.CardFile[]), store.callExcursions().catch(() => new Map<number, store.CallExcursion>()), store.callEntries().catch(() => [] as store.CallEntry[]), store.noteTags().catch(() => new Map<number, store.Whose>()), loadCallFacts().catch(() => null)]);
  const termByCard = new Map(candidates.filter((c) => c.cardId).map((c) => [c.cardId!, playerTerm(c)]));
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const ideas = await loadIdeas(cards, tracks);
  const everyRound = ideas.map((i) => {
    const c = cardById.get(i.cardId)!;
    return toRound(i, playerOf(c.origin, termByCard.get(c.id)), typeof c.card.confidence === "number" ? c.card.confidence : null, calibrated.has(c.versionId), { versionId: c.versionId, term: termByCard.get(c.id) });
  });
  // One version at a time, or all of them. Nothing is frozen yet, so "all versions" is the default view.
  const latest = versions.at(-1) ?? null;
  const rounds = view === "frozen" && frozen ? everyRound.filter((r) => r.versionId === frozen.versionId && (cardById.get(r.cardId)?.createdAt ?? "") >= frozen.frozenAt) : view === "latest" && latest ? everyRound.filter((r) => r.versionId === latest.id) : everyRound;
  const trials = frozen ? everyRound.filter((r) => r.versionId !== frozen.versionId && cardById.get(r.cardId) && cardById.get(r.cardId)!.createdAt >= frozen.frozenAt).length : 0;
  const board = rounds.filter((r) => !r.study), study = rounds.filter((r) => r.study);
  const lines = boardLines(board), studyLines = boardLines(study);
  // Repeats the loader leaves out before scoring (desks not exempt from the repeat check, such as the inbox bot),
  // counted as the calls file lists them, in the same view: with the story grouping's repeats they are "not scored".
  const inViewCard = (c: (typeof cards)[number]) => view === "all" || (view === "frozen" && frozen ? c.versionId === frozen.versionId && c.createdAt >= frozen.frozenAt : !latest || c.versionId === latest.id);
  const dropped = droppedRepeatCounts(cards.filter(inViewCard), new Map(tracks.map((t) => [t.cardId, t])), repeatCards(cards, termByCard, tracks), (id) => {
    const c = cardById.get(id); if (!c) return null;
    const pl = playerOf(c.origin, termByCard.get(id));
    return { player: pl, board: studyReason(pl, termByCard.get(id)) ? "study" : "leaderboard" };
  });
  const droppedOn = (b: "leaderboard" | "study") => [...dropped.entries()].filter(([k]) => k.endsWith(`|${b}`)).reduce((a, [, v]) => a + v, 0);
  const stories = storiesOf(board.filter((r) => score(r) !== null));
  const verdicts = byVerdict(board, (id) => reviews.get(id)?.verdict);
  const calib = calibration(rounds);
  const calibN = calib.reduce((a, b) => a + b.n, 0);
  const kinds = byKind(rounds);
  // Crowding and analyst coverage when each card was written (cards from before these were measured have none).
  const crowd = await crowdingFor(rounds.map((r) => r.cardId)).catch(() => new Map());
  const entryOf = (r: Round) => crowd.get(r.cardId)?.entry ?? null;
  const byTiming = splitBy(rounds, (r) => { const t = timing(entryOf(r)?.stage ?? null); return t; }, ["early", "middle", "late"]);
  const byStage = splitBy(rounds, (r) => { const s = entryOf(r)?.stage; return s === null || s === undefined ? null : `${s} · ${STAGE_LABEL[s]}`; }, STAGE_LABEL.map((l, i) => `${i} · ${l}`));
  const byCoverage = splitBy(rounds, (r) => entryOf(r)?.parts.coverage?.band ?? null, ["low", "moderate", "high"]);
  // Shorts by whether the shares could be borrowed when entered (read from the day this was first recorded).
  const borrowOf = new Map(tracks.map((t) => [t.cardId, t.borrow ?? null]));
  // Lateness: every version's calls, because the gate has measured the 30-day move the same way throughout.
  const towardOf = (r: Round) => { const c = cardById.get(r.cardId); return c ? moveBand(moveToward(c, r.direction)) : null; };
  const byMove = splitMarked(everyRound, towardOf, MOVE_BANDS), byMoveLong = splitMarked(everyRound.filter((r) => r.direction === "long"), towardOf, MOVE_BANDS), byMoveShort = splitMarked(everyRound.filter((r) => r.direction === "short"), towardOf, MOVE_BANDS);
  const byLateReason = splitMarked(everyRound, (r) => { const c = cardById.get(r.cardId); return c ? lateReason(c) : null; }, LATE_REASONS);
  const byBorrow = splitBy(rounds.filter((r) => r.direction === "short"), (r) => borrowOf.get(r.cardId) ?? null, ["easy", "hard", "not shortable"]);
  // The size gate and its two exceptions (from November 27, 2026), each scored as its own group.
  const bySize = splitBy(rounds, (r) => { const c = cardById.get(r.cardId); return c ? sizeGroup(c) : null; }, [...SIZE_GROUPS]);
  // Imported ideas by the exact file they came from, and by the bot that sent it (from the file name).
  const fileOf = new Map(cardFiles.filter((f) => f.filePath && (f.kind === "inbox" || f.kind === "upload")).map((f) => [f.cardId, f]));
  const fromFiles = rounds.filter((r) => fileOf.has(r.cardId));
  const sourceKey = (r: Round) => { const f = fileOf.get(r.cardId)!; return f.kind === "inbox" ? `Bot: ${botOf(f.filePath!)}` : "Uploaded documents"; };
  const fileKey = (r: Round) => { const f = fileOf.get(r.cardId)!; return `${f.filePath}${f.fileSha ? ` · ${f.fileSha.slice(0, 7)}` : ""}`; };
  const byCalls = (keyOf: (r: Round) => string) => { const n = new Map<string, number>(); for (const r of fromFiles) n.set(keyOf(r), (n.get(keyOf(r)) ?? 0) + 1); return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k); };
  const bySourceBot = splitBy(fromFiles, sourceKey, byCalls(sourceKey));
  const bySourceFile = splitBy(fromFiles, fileKey, byCalls(fileKey));
  const botRounds = rounds.filter((r) => r.player === "inbox_bot");
  const unlinked = botRounds.filter((r) => !fileOf.has(r.cardId)).length;
  const sourced = new Set(cardFiles.map((f) => f.cardId));
  const sourceOf = new Map(cardFiles.map((f) => [f.cardId, f]));
  const allKey = (r: Round) => { const f = sourceOf.get(r.cardId); if (!f) return null; return f.kind === "inbox" ? `Your bot · ${f.filePath ? botOf(f.filePath) : "file not recorded"}` : f.kind === "scout" || f.kind === "stream" ? (f.label ?? f.kind).replace(/\s\(.*\)$/, "") : f.kind === "site" ? `Website · ${f.label ?? ""}` : f.kind === "upload" ? "You · uploaded document" : f.kind === "pasted" ? "You · pasted text" : `You · a note · ${noteTags.get(r.cardId) === "own" ? "your own idea" : noteTags.get(r.cardId) === "passed_on" ? "passed on" : "not marked"}`; };
  const allKeys = (() => { const n = new Map<string, number>(); for (const r of rounds) { const k = allKey(r); if (k) n.set(k, (n.get(k) ?? 0) + 1); } return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k); })();
  const byEverySource = splitBy(rounds, allKey, allKeys);
  const missing = cards.filter((c) => !sourced.has(c.id)).length;
  // Every call as if it never exited (held-back cards too, on their shadow entry): by player, and the latest calls.
  const entryOfCall = new Map(callEntries.map((e) => [e.cardId, e]));
  const neverRows = cards.filter((c) => excursions.get(c.id)?.x).map((c) => ({ c, x: excursions.get(c.id)!.x!, e: entryOfCall.get(c.id), player: playerOf(c.origin, termByCard.get(c.id)) }));
  const neverBy = (rows: typeof neverRows, keyOf: (r: (typeof neverRows)[number]) => string = (r) => `${PLAYER_LABEL[r.player]}${r.c.status === "not_promoted" ? " · held back" : ""}`) => {
    const by = new Map<string, typeof neverRows>();
    for (const r of rows) { const k = keyOf(r); by.set(k, [...(by.get(k) ?? []), r]); }
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const median = (xs: number[]) => { const s2 = xs.slice().sort((a, b) => a - b), m = Math.floor(s2.length / 2); return s2.length % 2 ? s2[m] : (s2[m - 1] + s2[m]) / 2; };
    return [...by.entries()].map(([key, rs]) => ({ key, n: rs.length, gain: median(rs.map((r) => r.x.maxGainPct)), loss: median(rs.map((r) => r.x.maxLossPct)), held: mean(rs.map((r) => r.x.heldPct)), side: mean(rs.map((r) => r.x.sidePct ?? r.x.heldPct)), up10: rs.filter((r) => r.x.maxGainPct >= 10).length / rs.length, down10: rs.filter((r) => r.x.maxLossPct <= -10).length / rs.length })).sort((a, b) => b.n - a.n);
  };
  // Every call by side first (the side rule differs: longs held, shorts covered at 10%), then by player.
  const neverSummary = [...neverBy(neverRows, (r) => (r.c.direction === "long" ? "All ▲ longs" : "All ▼ shorts")), ...neverBy(neverRows)];
  const neverLatest = neverRows.slice().sort((a, b) => b.c.id - a.c.id).slice(0, 60);
  // Held-back cards (no paper track) on their recorded entry, read at their time limit like a track: never scored, not in the book.
  const heldCards = cards.filter((c) => c.status === "not_promoted" && !tracks.some((t) => t.cardId === c.id) && entryOfCall.has(c.id));
  const heldToday = toEt(new Date()).date;
  const heldFrom = heldCards.map((c) => entryOfCall.get(c.id)!.entryDate).sort()[0];
  const heldBars = heldFrom ? await store.loadBars([...new Set(heldCards.map((c) => entryOfCall.get(c.id)!.symbol))], heldFrom, heldToday).catch(() => []) : [];
  const heldBarsOf = new Map<string, typeof heldBars>();
  for (const b of heldBars) heldBarsOf.set(b.symbol, [...(heldBarsOf.get(b.symbol) ?? []), b]);
  const deskStats = markStats(await deskMarks().catch(() => [] as MarkRow[]));
  // The Daytrade page's 9:29 fade: its own study, kept apart from the scout's scored calls.
  const fades = await fadeRows(3650).catch(() => [] as FadeRow[]);
  const fadeRunning = fades.filter((r) => r.retPct === null && !r.note && r.entry && r.last).map((r) => fadeReturn(r.side, r.entry!, r.last!));
  const fadeGroups: Array<[string, FadeRow[]]> = [["All", fades], ["▼ Shorts (gapped up)", fades.filter((r) => r.side === "short")], ["▲ Longs (gapped down)", fades.filter((r) => r.side === "long")], ["$10 and up at the open", fades.filter((r) => (r.entry ?? 0) >= 10)], ["Under $10", fades.filter((r) => r.entry !== null && r.entry < 10)]];
  const heldStats = heldBackStats(heldCards.map((c) => { const e = entryOfCall.get(c.id)!; return { player: PLAYER_LABEL[playerOf(c.origin, termByCard.get(c.id))], direction: c.direction, r: heldBackResult(e, c.timeLimitDays, heldBarsOf.get(e.symbol) ?? [], heldToday) }; }));
  // Reports only (lib/scout/what-if.ts): the pass mark for the frozen batch, and what-if checks on the calls in view and on every call.
  const facts = callFacts ?? [];
  const ranks = dayRanks(facts, (id) => cardById.get(id)?.rankScore ?? null);
  const statusOf = (id: number) => cardById.get(id)?.status ?? null;
  // Opposite calls on one stock, paired over every call (a pair can start before the view does).
  const pairs = oppositePairs(facts);
  const paired = new Set(pairs.flatMap((p) => [p.first.cardId, p.second.cardId]));
  const noView = bothSides(facts);
  const whatIf = (fs: CallFact[]): WhatIfRow[] => {
    const once = oncePerStock(fs), unpaired = fs.filter((f) => !paired.has(f.cardId)), side = (d: string) => (f: CallFact) => f.direction === d;
    return [
      whatIfRow("All calls", fs), whatIfRow("Longs", fs.filter(side("long"))), whatIfRow("Shorts", fs.filter(side("short"))),
      whatIfRow("Opposite pairs left out · all", unpaired), whatIfRow("Opposite pairs left out · longs", unpaired.filter(side("long"))), whatIfRow("Opposite pairs left out · shorts", unpaired.filter(side("short"))),
      whatIfRow("Each stock once, its first call · all", once), whatIfRow("Each stock once · longs", once.filter(side("long"))), whatIfRow("Each stock once · shorts", once.filter(side("short"))),
      whatIfRow("Each stock once, stocks called both ways left out", once.filter((f) => !noView.has(f.symbol))),
      whatIfRow(`Top ${WHAT_IF.topOfDay} of the day by rank score`, fs.filter((f) => ranks.get(f.cardId) === "top")), whatIfRow("Rest of the day's upper half", fs.filter((f) => ranks.get(f.cardId) === "upper")), whatIfRow("The day's lower half", fs.filter((f) => ranks.get(f.cardId) === "lower")),
      whatIfRow("Promoted", fs.filter((f) => statusOf(f.cardId) === "promoted")), whatIfRow("Late", fs.filter((f) => statusOf(f.cardId) === "late")),
    ];
  };
  const deskOf = (id: number) => { const c = cardById.get(id); return c ? PLAYER_LABEL[playerOf(c.origin, termByCard.get(id))] : "unknown"; };
  const pairTables = (ps: OppositePair[]) => ({
    lines: [pairLine("All opposite pairs", ps), pairLine("Entered the same day", ps.filter((p) => p.sameDay)), pairLine("Entered on a later day", ps.filter((p) => !p.sameDay)), ...pairsByRank(ps, (id) => cardById.get(id)?.rankScore ?? null)],
    desks: pairsByDesk(ps, deskOf),
  });
  const factsInView = facts.filter((f) => { const c = cardById.get(f.cardId); return c ? inViewCard(c) : false; });
  const frozenFacts = frozen ? facts.filter((f) => { const c = cardById.get(f.cardId); return !!c && c.versionId === frozen.versionId && c.createdAt >= frozen.frozenAt; }) : [];
  const mark = passMarkRows(frozenFacts, statusOf, ranks);
  // Cards without a source yet: worked out after this page is sent (one run at a time).
  if (missing) after(async () => { if (await store.tryLock("lock:card-files", 300)) await import("@/lib/scout/card-files").then(({ backfillCardFiles }) => backfillCardFiles()).then((r) => console.log(`card files: ${r}`)).catch((err) => console.error(`card files failed: ${err instanceof Error ? err.message : String(err)}`)).finally(() => store.unlock("lock:card-files").catch(() => undefined)); });
  const measured = rounds.filter((r) => entryOf(r)).length;
  const active = PLAYERS.filter((p) => rounds.some((r) => r.player === p));
  const recent = rounds.filter((r) => r.closed && r.points !== null).sort((a, b) => (b.exitDate ?? "").localeCompare(a.exitDate ?? "")).slice(0, 40);
  const inPlay = rounds.filter((r) => !r.closed && r.points !== null).sort((a, b) => b.points! - a.points!);
  const rules = await ruleRows(cards, termByCard).catch(() => null);
  // Plain checks on these numbers, another AI's verdicts, the 90-day thesis checks and every idea turned away (7 Dec 2026).
  const { honestViews } = await import("@/lib/scout/honest-views");
  const trackById = new Map(tracks.map((t) => [t.cardId, t]));
  // An earnings bet: the company's next report after the card is its catalyst (the same test as the card page's).
  const { earningsGap, earningsPlay, reportDatesFor } = await import("@/lib/scout/earnings-gap");
  const reports = await reportDatesFor([...new Set(board.map((r) => r.symbol))]).catch(() => new Map());
  const earningsBet = (id: number) => { const c = cardById.get(id); if (!c) return null; const g = earningsGap(reports.get(c.primaryTicker) ?? [], toEt(new Date(c.createdAt)).date, null); return earningsPlay(c.card.catalyst, g.report); };
  const honest = honestViews(board, (id) => trackById.get(id), toEt(new Date()).date, earningsBet);
  const { query: dbq } = await import("@/lib/db");
  const [opinions, checks, marks] = await Promise.all([
    dbq(`SELECT card_id, verdict, provider FROM second_opinions`).catch(() => []),
    dbq(`SELECT card_id, verdict FROM thesis_checks`).catch(() => []),
    dbq(`SELECT kind, side_known, ex10, ex30, ex60, ex90 FROM idea_marks WHERE kind <> 'none'`).catch(() => []),
  ]);
  const opinionOf = new Map(opinions.map((o) => [Number(o.card_id), String(o.verdict)]));
  const OPINION_KEYS = ["Holds up", "Weak", "Broken"] as const;
  const byOpinion = splitMarked(rounds, (r) => { const v = opinionOf.get(r.cardId); return v === "holds" ? "Holds up" : v === "weak" ? "Weak" : v === "broken" ? "Broken" : null; }, OPINION_KEYS);
  const checkOf = new Map(checks.map((o) => [Number(o.card_id), String(o.verdict)]));
  const CHECK_KEYS = ["Thesis right", "Partly right", "Thesis wrong", "Unclear"] as const;
  const byCheck = splitMarked(rounds, (r) => { const v = checkOf.get(r.cardId); return v === "right" ? "Thesis right" : v === "partly" ? "Partly right" : v === "wrong" ? "Thesis wrong" : v === "unclear" ? "Unclear" : null; }, CHECK_KEYS);
  const { markGroups, MARK_DAYS } = await import("@/lib/scout/idea-marks");
  const markRows = markGroups(marks.map((m) => ({ kind: m.kind, sideKnown: !!m.side_known, ex: { 10: m.ex10 === null ? null : Number(m.ex10), 30: m.ex30 === null ? null : Number(m.ex30), 60: m.ex60 === null ? null : Number(m.ex60), 90: m.ex90 === null ? null : Number(m.ex90) } })));

  return (
    <>
      <h1>Scoreboard</h1>
      <section className="card notice small">
        The headline number is <b>points against the sector fund</b>: paper dollars beaten on a ${STAKE.toLocaleString("en-US")} stake against the fund of the call&apos;s own sector, so a chip stock is judged against chips, not the whole market (a call that does 3.2% better scores +32). <b>One result per story:</b> a player who calls the same stock the same way again within {STORY_DAYS} days is repeating one idea, and it counts once, at its first call. <b>Longs and shorts are on separate lines</b>, so a falling market cannot be read as skill. Read the median and the mean without the best and worst before the totals: one big winner can carry a total. Paper only.
        <div style={{ marginTop: 6 }}>
          View: <span className="filter-links">{frozen && <a className={`chip ${view === "frozen" ? "active" : ""}`} href="/scoreboard?v=frozen">Frozen rules (v{frozen.versionId}, frozen {frozen.frozenAt.slice(0, 10)})</a>} <a className={`chip ${view === "all" ? "active" : ""}`} href="/scoreboard?v=all">All versions</a> <a className={`chip ${view === "latest" ? "active" : ""}`} href="/scoreboard?v=latest">Latest version only{latest ? ` (v${latest.id}, since ${latest.createdAt.slice(0, 10)})` : ""}</a></span>
          <span className="muted"> · {versions.length} versions so far. {frozen ? <>The rules are frozen: results on the default view all come from v{frozen.versionId}{trials ? `; ${trials} call(s) since the freeze came from another version (a trial) and are left off it` : ""}.</> : <>The rules freeze from {FREEZE_FROM} (the version in use then is recorded); until then all versions is the default.</>} The formal pass/fail per version is on <a href="/scoring">Scoring</a>. Positions, sizes and exposure are on the <a href="/book">Book</a>.</span>
        </div>
      </section>

      <Suspense fallback={<section className="card small muted">Loading the paper book&apos;s equity curve…</section>}>
        <PaperCurve />
      </Suspense>

      {tracks.some((t) => t.priceCheck) && (
        <section className="card small warn">
          <b>Price unverified, left out of the points:</b> {tracks.filter((t) => t.priceCheck).map((t, i) => <span key={t.cardId}>{i ? "; " : ""}<a href={`/cards/${t.cardId}`}>card #{t.cardId}</a> ({t.priceCheck})</span>)}. A recorded entry has to sit inside the range the stock traded in that day, and a close more than 40% from the one before it has to agree with the whole market&apos;s close; these calls are &quot;price unverified&quot; until they do.
        </section>
      )}
      {tracks.some((t) => (t.splitFactor ?? 1) !== 1) && (
        <p className="small muted">Adjusted for stock splits since entry: {tracks.filter((t) => (t.splitFactor ?? 1) !== 1).map((t) => `${t.symbol} (card #${t.cardId}, ×${t.splitFactor})`).join(", ")}. The recorded entry is kept; returns use split-adjusted prices.</p>
      )}

      <section className="card">
        <h2>Leaderboard</h2>
        <p className="small secondary">{stories.length} scored calls{view === "latest" ? " in the latest version" : view === "frozen" ? " under the frozen rules" : ""}, one per story{(() => { const priced = board.filter((r) => score(r) !== null).length, rep = priced - stories.length + droppedOn("leaderboard"), noPrice = board.length - priced; return [rep ? `; ${rep} ${rep === 1 ? "repeat" : "repeats"} of a story not scored` : "", noPrice ? `; ${noPrice} with no result yet` : "", study.length ? `; ${study.length} study-only (below)` : ""].join(""); })()}. The calls file (CSV below) lists every one with the reason. Players are ordered by their closed points, longs and shorts together.</p>
        <LinesTable lines={lines} dropped={dropped} board="leaderboard" empty="No tracked calls yet. A call enters at the live price when the market is open, else at the next open." />
        <p className="small">Downloads (CSV): leaderboard <a href="/api/export/scoreboard?v=all">all versions</a> · <a href="/api/export/scoreboard?v=frozen">frozen rules</a>{view === "latest" ? <> · <a href="/api/export/scoreboard?v=latest">latest version</a></> : null}; every call behind it <a href="/api/export/scoreboard?rows=calls&v=all">all versions</a> · <a href="/api/export/scoreboard?rows=calls&v=frozen">frozen rules</a>; <a href="/api/export">every card and track</a> · <a href="/api/export?format=jsonl">the same with each card&apos;s full text, for an AI to read (JSON lines)</a>; <a href="/api/export/book">the book</a> · <a href="/api/export/book?table=daily">day by day</a>. The frozen files stay empty until the frozen version has results; the all-versions files are the history.</p>
        <p className="small secondary">Points are against each call&apos;s sector fund (against SPY for the few cards with no sector fund price); the small figure under Banked is the same stories against SPY. Hit rate = closed stories that beat their sector fund. The luck check asks how often a coin flipped once per story would win at least as many; under 5% starts to look like skill, and it needs at least 10 closed stories to say anything.</p>
      </section>

      <section className="card" id="pass-mark">
        <h2>The pass mark, fixed before the results</h2>
        <p className="small secondary">Set on {PASS_MARK.setOn}, when no call under the freeze had a result: a group passes when at least {PASS_MARK.minCards} of its calls have reached {PASS_MARK.days} days and either {PASS_MARK.winPct}% of them made money or they beat SPY by {PASS_MARK.overSpyPct} points on average. Only calls made under the frozen rules count{frozen ? ` (since ${toEt(new Date(frozen.frozenAt)).date})` : " (no freeze is recorded yet)"}; a new freeze starts the count again. Each call is read on its close {PASS_MARK.days} days after its entry, whatever its own exit did. With {PASS_MARK.groups.length} groups one can pass by luck, so a pass means look closer, not done.</p>
        {callFacts === null ? <p className="small muted">The stored prices could not be read just now.</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Group</th><th className="num">Reached {PASS_MARK.days} days</th><th className="num">Still waiting</th><th className="num">Made money</th><th className="num">Against SPY</th><th>Verdict</th></tr></thead>
            <tbody>{mark.map((m) => <tr key={m.group}><td>{m.group}</td><td className="num">{m.judged} of {PASS_MARK.minCards}</td><td className="num">{m.waiting}</td><td className="num">{m.winPct === null ? "—" : `${m.winPct.toFixed(0)}%`}</td><td className={`num ${cls(m.overSpyPct)}`}>{m.overSpyPct === null ? "—" : `${m.overSpyPct >= 0 ? "+" : "−"}${Math.abs(m.overSpyPct).toFixed(2)}`}</td><td className={m.verdict === "pass" ? "pos" : m.verdict === "fail" ? "neg" : "muted"}>{m.verdict === "waiting" ? "too early" : m.verdict}</td></tr>)}</tbody>
          </table></div>
        )}
        <h3 style={{ marginTop: "1rem" }}>What if: a {WHAT_IF.targetPct}% profit target, the scout&apos;s own top picks, one call per stock</h3>
        <p className="small secondary">Reports only: no rule and no recorded result depends on them. Every tracked call (promoted and late) is read as if it never exited, from its entry to the latest close. The target column sells at +{WHAT_IF.targetPct}% (a short covers at −{WHAT_IF.targetPct}%), looked for from the session after the entry day; a day that opens beyond the target fills at its open, which is the &quot;gapped&quot; count and its average fill. &quot;Each stock once&quot; keeps the first call on a stock, whichever side it took. Rank groups need a day with more than {WHAT_IF.topOfDay} ranked calls. These cuts were first looked at on 10 Dec 2026, so what stood out then is a question for the frozen batch, not a finding.</p>
        {callFacts === null ? null : (<>
          {view !== "all" && <><h3 style={{ marginTop: "0.6rem" }}>{view === "frozen" ? "Calls under the frozen rules" : "Calls in the latest version"}</h3><WhatIfTable rows={whatIf(factsInView)} /><h3 style={{ marginTop: "0.6rem" }}>Every call, all versions</h3></>}
          <WhatIfTable rows={whatIf(facts)} />
          <h3 style={{ marginTop: "1rem" }}>Opposite calls on one stock: which side won</h3>
          <p className="small secondary">A pair is a call that went against an earlier call on the same stock, entered within {WHAT_IF.pairDays} days of it (each such call is paired with the latest earlier one). From the second entry on, one side&apos;s gain is the other&apos;s loss, so the winner is read from the second call&apos;s return since its entry, held to the latest close. The last column is that return on average; the first call&apos;s over the same days is its negative. &quot;Opposite pairs left out&quot; in the table above drops both calls of every pair; &quot;each stock once&quot; keeps a stock&apos;s first call, whichever side it took.</p>
          {view !== "all" && <><h3 style={{ marginTop: "0.6rem" }}>{view === "frozen" ? "Second call made under the frozen rules" : "Second call in the latest version"}</h3><PairTables {...pairTables(pairs.filter((p) => factsInView.some((f) => f.cardId === p.second.cardId)))} /><h3 style={{ marginTop: "0.6rem" }}>Every pair, all versions</h3></>}
          <PairTables {...pairTables(pairs)} />
        </>)}
      </section>

      <section className="card" id="rules">
        <h2>Rules, with no model deciding</h2>
        <p className="small secondary">Each rule takes every trade its condition gives, with no AI choosing. These are what could one day be traded by fixed rules, so each has its own line. Points here are against SPY (these books keep no sector fund) and each trade counts once.</p>
        {rules ? <RulesTable rows={rules.lines} /> : <p className="small muted">The rule books could not be read just now.</p>}
        {rules && (
          <>
            <h3 style={{ marginTop: "1rem" }}>Down drift: the model&apos;s picks against the setups it passed on</h3>
            <p className="small secondary">Every Drift setup is shorted by the rule the moment it lists. Some of them the model also wrote a card on (its picks); the rest it passed on. Both groups are measured the same way, from the rule&apos;s own entry. If the picks do no better than the passes, the model&apos;s judgment adds nothing to the plain rule here. Too few closed trades to say anything yet: the first close on {rules.firstClose ?? "a date not set yet"}.</p>
            <RulesTable rows={rules.picks} />
          </>
        )}
      </section>

      <section className="card" id="verdicts">
        <h2>Did the thesis play out, and did the call make money?</h2>
        <p className="small secondary">The day after a card&apos;s catalyst, the scout reads what happened and gives a verdict on the thesis. Points and the verdict can disagree: a short that made money while its thesis did not play out was the market, not the idea. Closed stories on the leaderboard, by verdict.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Thesis</th><th className="num">Closed stories</th><th className="num">Beat the sector fund</th><th className="num">Hit rate</th><th className="num">Median points</th></tr></thead>
          <tbody>{verdicts.map((v) => <tr key={v.verdict}><td>{v.verdict}</td><td className="num">{v.n}</td><td className="num">{v.n ? `${v.wins} of ${v.n}` : "—"}</td><td className="num">{pc(v.hitRate)}</td><td className={`num ${cls(v.median)}`}>{pts(v.median)}</td></tr>)}</tbody>
        </table></div>
        <p className="small muted">&quot;Cannot tell&quot; is a mixed result or a check made too early. &quot;No check yet&quot; means no post-catalyst read was made (a card with no dated catalyst closes at its time limit only).</p>
      </section>

      <section className="card" id="checks">
        <h2>Plain checks on these numbers</h2>
        <p className="small secondary">The leaderboard&apos;s calls again, open ones at their latest close, against SPY. After an estimate of trading costs; without their five best calls (does the record rest on a few big winners?); longs and shorts apart; and by whether the market rose or fell over each call; and earnings bets (the company&apos;s report is the card&apos;s catalyst) apart from the rest. Stocks rise most years, so a long starts ahead and a short starts behind. Display only: nothing here changes a score.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Calls</th><th className="num">Calls</th><th className="num">Share ahead of SPY</th><th className="num">Per call</th><th className="num">Middle call</th><th className="num">Closed (won)</th></tr></thead>
          <tbody>{honest.map((r) => <tr key={r.key}><td>{r.key}{r.note ? <div className="small muted">{r.note}</div> : null}</td><td className="num">{r.calls}</td><td className="num">{pc(r.aheadRate)}</td><td className={`num ${cls(r.avg)}`}>{pts(r.avg)}</td><td className={`num ${cls(r.median)}`}>{pts(r.median)}</td><td className="num">{r.closed} ({r.wins})</td></tr>)}</tbody>
        </table></div>
        <p className="small muted">Costs: the bid-ask spread recorded at a live entry (else 0.10%), plus 0.10% for commissions and slippage; shorts also pay to borrow (0.5% a year when easy to borrow, 10% when hard, 3% when not read). An estimate, not a fill.</p>
      </section>

      <section className="card" id="second-opinion">
        <h2>Second opinion: did the calls another AI called broken do worse?</h2>
        <p className="small secondary">Minutes after each card (from 7 Dec 2026), a different AI reads the facts the card&apos;s writer had and argues the call is wrong. Its verdict is stored beside the card. From the evening of 7 Dec, with a Gemini (or OpenAI) key set, a card it calls broken is still posted but not promoted, and its note says whether that was the full reason or only part of it. If &quot;broken&quot; calls do no worse than &quot;holds up&quot;, the second opinion adds nothing. {opinions.length} cards have one{opinions.length ? ` (${[...new Set(opinions.map((o) => String(o.provider)))].join(", ")})` : ""}.</p>
        <MarkedTable title="Second opinion" rows={byOpinion} />
      </section>

      <section className="card" id="did-it-happen">
        <h2>90 days on: did the facts happen, whatever the price did?</h2>
        <p className="small secondary">Ninety days after each call&apos;s entry, the scout reads the news since and judges whether the thesis came true (the catalyst, the invalidation), without being shown the price. A right thesis that lost money was the market; a wrong one that made money was luck. {checks.length ? `${checks.length} calls checked.` : "The first checks are due 90 days after the first entries (mid-February 2027)."}</p>
        <MarkedTable title="The facts" rows={byCheck} />
      </section>

      <section className="card" id="turned-away">
        <h2>Every idea, carded or turned away</h2>
        <p className="small secondary">Every research request with a ticker, from the start: the ones that got a card at their card&apos;s entry, the ones turned away at the open after they were turned away. Return against SPY at the close 10, 30, 60 and 90 days on (average, and the share ahead of SPY). If turned-away ideas do as well as carded ones, the turning away costs nothing; if better, it is throwing winners out. An idea turned away with no side known is measured as a long. Never scored.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Ideas</th><th className="num">Ideas</th>{MARK_DAYS.map((d) => <th key={d} className="num">{d} days</th>)}</tr></thead>
          <tbody>{markRows.map((g) => <tr key={g.kind}><td>{g.label}{g.sideUnknown ? <div className="small muted">{g.sideUnknown} with no side known (measured as longs)</div> : null}</td><td className="num">{g.ideas}</td>{MARK_DAYS.map((d) => { const a = g.at[d]; return <td key={d} className={`num ${cls(a.avg)}`}>{a.n ? <>{a.avg! > 0 ? "+" : ""}{a.avg!.toFixed(1)}%<div className="small muted">{pc(a.ahead)} ahead · {a.n}</div></> : "—"}</td>; })}</tr>)}
          {markRows.length === 0 && <tr><td colSpan={6} className="muted small">Measured hourly; the first readings come after the first run.</td></tr>}</tbody>
        </table></div>
      </section>

      {studyLines.length > 0 && (
        <section className="card" id="study">
          <h2>Study only, off the leaderboard for now</h2>
          <p className="small secondary">These desks had a flaw in how their calls were made, so their results are kept apart until the desk has results under the fixed rule: rumors ({STUDY_ONLY.scout_rumors}), themes ({STUDY_ONLY.scout_themes}), and Congress clusters (clusters were built from small trades reported months late). The calls stay tracked and are never deleted.</p>
          <LinesTable lines={studyLines} dropped={dropped} board="study" empty="No study-only calls." />
        </section>
      )}

      <section className="card">
        <h2>Calibration: when a call said X%, did it win X% of the time?</h2>
        <p className="small secondary">Confidence is the model&apos;s stated chance that the call beats SPY over its holding period. The model sets it on every card, including the ones researched from your ideas. Only cards from versions that define it that way count ({calibN} closed so far). A well-calibrated player&apos;s two bars match; a longer &quot;said&quot; bar means overconfident.</p>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Stated chance</th><th className="num">Calls</th><th>Said vs. actually won</th></tr></thead>
            <tbody>
              {calib.map((b) => (
                <tr key={b.label}>
                  <td>{b.label}</td><td className="num">{b.n}</td>
                  <td>{b.n ? (
                    <div className="meters">
                      <div className="meter"><span className="meter-fill said" style={{ width: `${Math.round((b.said ?? 0) * 100)}%` }} /><span className="small">said {pc(b.said)}</span></div>
                      <div className="meter"><span className={`meter-fill ${b.hit !== null && b.said !== null && b.hit + 0.1 < b.said ? "over" : "won"}`} style={{ width: `${Math.round((b.hit ?? 0) * 100)}%` }} /><span className="small">won {pc(b.hit)}</span></div>
                    </div>
                  ) : <span className="muted small">no closed calls</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>Where the edge is: rounds won by kind of call</h2>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Kind</th>{active.map((p) => <th key={p} className="num">{PLAYER_LABEL[p]}</th>)}</tr></thead>
            <tbody>
              {(["consumer", "platform", "second_order", "rerating", "event"] as Kind[]).map((k) => (
                <tr key={k}><td>{KIND_LABEL[k]}</td>{active.map((p) => {
                  const c = kinds[k]?.[p];
                  return <td key={p} className="num">{c ? <><span>{c.wins} / {c.closed}</span> <span className={`small ${cls(c.points)}`}>{pts(c.points)}</span></> : <span className="muted">—</span>}</td>;
                })}</tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small secondary">Wins / closed calls, and points. Lean into the rows that win, and give the rows that keep losing to someone else.</p>
      </section>

      <section className="card" id="crowding">
        <h2>Does being early help? Results by crowding and analyst coverage when the card was written</h2>
        <p className="small secondary">The research behind it says edges live where attention is scarce: calls made while a stock is early (crowding stage 0–1) and thinly covered should do better than late, well-covered ones. These are rules of thumb until our own paper results agree. {measured} of {rounds.length} calls have a reading at entry (cards from before Nov 21, 2026 have none; they are never back-filled).</p>
        <SplitTable title="Timing" rows={byTiming} />
        <SplitTable title="Crowding stage" rows={byStage} />
        <SplitTable title="Analyst coverage" rows={byCoverage} />
        <h3 style={{ marginTop: "1rem" }}>Shorts by whether the shares could be borrowed when entered</h3>
        <p className="small secondary">A paper short ignores borrow. From November 26, 2026 each new short records the broker&apos;s reading on its entry day: on the easy-to-borrow list, shortable but hard to borrow (a fee, or no fill), or not shortable. Older shorts have no reading and are left out. If the money is in the hard-to-borrow rows, it is not money a real account could have made.</p>
        <SplitTable title="Borrow at entry" rows={byBorrow} />
      </section>

      <section className="card" id="late">
        <h2>When is a call late? Results by how far the stock had already moved</h2>
        <p className="small secondary">Every card records the stock&apos;s 30-day move when it was written. Here it is counted in the call&apos;s own direction: a long on a stock up 20% and a short on a stock down 20% have both moved 20% the call&apos;s way; a long on a stock down 20% goes 20% against. Today a card is marked late when the stock is up more than {SCOUT.lateStockMove30dPct}% (longs and shorts alike), on heavy news coverage, or when the scout itself says the idea is obvious. If the rows where the stock had already moved the call&apos;s way do worse, that is where &quot;late&quot; belongs; if they do not, the label is not earning its place. All versions, {everyRound.length} calls; open calls count at their latest close, so the numbers move until they close. Points are dollars ahead of SPY on a ${STAKE.toLocaleString("en-US")} stake.</p>
        <MarkedTable title="30-day move when written" rows={byMove} />
        <h3 style={{ marginTop: "1rem" }}>Longs</h3>
        <MarkedTable title="30-day move when written" rows={byMoveLong} />
        <h3 style={{ marginTop: "1rem" }}>Shorts</h3>
        <MarkedTable title="30-day move when written" rows={byMoveShort} />
        <h3 style={{ marginTop: "1rem" }}>By why the card was marked late</h3>
        <MarkedTable title="Reason" rows={byLateReason} />
      </section>

      <section className="card" id="size">
        <h2>Does the size gate cost money? Results by how big the idea is for the company</h2>
        <p className="small secondary">A card is promoted when the line it is about is at least {SCOUT.minRevenueSharePct}% of the company&apos;s revenue. From November 27, 2026 a smaller line is also promoted in two cases: the trade is decided by company-wide results (the theme is the reason to look), or the card gives a measured figure for the line itself (&quot;small today&quot;). Cards held back for size are still tracked on paper. If the two exception rows do no better than the held-back row, the exceptions are not earning their place.</p>
        <SplitTable title="Size" rows={bySize} />
      </section>

      <section className="card" id="files">
        <h2>Which sources produce what: results by the file an idea came from</h2>
        <p className="small"><a href="/inbox/results">Inbox results, idea by idea</a>: by author, kind of source, platform and domain cited, and more · <a href="/api/export/inbox">CSV of every inbox idea</a></p>
        <p className="small secondary">Every card from your inbox (and from a document uploaded on the Research tab) records the exact file it came from: its path and its version (the git blob sha). New cards record it when they are logged; older ones are linked from the import log. The file is kept on the card, in the CSV export (source_file, source_file_sha, source_bot) and below. The bot is read from the file name in the Inbox format (inbox/YYYY-MM-DD-&lt;bot&gt;.json). {botRounds.length ? `${botRounds.length - unlinked} of ${botRounds.length} inbox calls are linked to their file${unlinked ? `; ${unlinked} could not be matched in the import log` : ""}.` : "No inbox calls yet."} Few calls per file means little evidence: compare bots, not single files, until each has a dozen or more closed calls.</p>
        <SplitTable title="Source" rows={bySourceBot} />
        <h3 style={{ marginTop: "1rem" }}>Every card, by source</h3>
        <p className="small secondary">Each card&apos;s source as recorded: the inbox file&apos;s bot, the scout desk, your note, a paste, a website or the stream file. {missing ? `${missing} card(s) do not have one yet; they are being worked out now (reload in a minute).` : `All ${cards.length} cards have one.`}</p>
        <SplitTable title="Source" rows={byEverySource} />
        <h3 style={{ marginTop: "1rem" }}>By file</h3>
        <SplitTable title="File · version" rows={bySourceFile} />
      </section>

      <section className="card" id="held-back">
        <h2>Held back by the gates: as if taken</h2>
        <p className="small secondary">Cards the gates did not promote get no paper track, so they are not scored and are not in the book. Here each is read as if it had been taken: entry at the price when it was written during the session (else the next open), exit at the close on its time limit (or the latest close while it is still running), before costs and borrow. {heldCards.length} held-back cards with an entry.</p>
        {heldStats.length ? <div className="table-wrap"><table>
          <thead><tr><th>Player</th><th>Side</th><th className="num">Calls</th><th className="num">Closed</th><th className="num">Mean at time limit</th><th className="num">Right</th><th className="num">Mean so far (running)</th></tr></thead>
          <tbody>{heldStats.map((s) => (
            <tr key={`${s.player}|${s.side}`}><td>{s.player}</td><td className={s.side === "long" ? "pos" : "neg"}>{s.side === "long" ? "▲ long" : "▼ short"}</td><td className="num">{s.calls}</td><td className="num">{s.closed}</td>
              <td className={`num ${(s.meanClosed ?? 0) >= 0 ? "pos" : "neg"}`}>{s.meanClosed === null ? "–" : `${(s.meanClosed * 100).toFixed(1)}%`}</td><td className="num">{s.shareRight === null ? "–" : `${Math.round(s.shareRight * 100)}%`}</td>
              <td className={`num ${(s.meanOpen ?? 0) >= 0 ? "pos" : "neg"}`}>{s.meanOpen === null ? "–" : `${(s.meanOpen * 100).toFixed(1)}%`}</td></tr>
          ))}</tbody>
        </table></div> : <p className="small muted">None with a price since entry yet.</p>}
      </section>

      <section className="card" id="daytrade-fade">
        <h2>Daytrade: the 9:29 fade</h2>
        <p className="small secondary">The first five US stocks on Stocktwits&apos; trending list at 9:29 AM ET, each faded against its pre-market move: in at the 9:30 open, out at the 4:00 close, before costs and borrow. Its own study: no cards, not in the book or the scout&apos;s scores. Best and worst are the most the trade was up and down during the day (minute highs and lows). Every trade is on <a href="/daytrade#fade">Daytrade</a>.{fadeRunning.length ? ` ${fadeRunning.length} running today, ${fmtPct(fadeRunning.reduce((a, b) => a + b, 0) / fadeRunning.length)} on average at the last stored price.` : ""}</p>
        {fades.some((r) => r.retPct !== null) ? <div className="table-wrap"><table>
          <thead><tr><th></th><th className="num">Trades</th><th className="num">Mean</th><th className="num">Right</th><th className="num">Sum of returns</th><th className="num">Median best</th><th className="num">Median worst</th></tr></thead>
          <tbody>{fadeGroups.map(([label, rs]) => { const s = fadeStats(rs); const done = rs.filter((r) => r.retPct !== null); const med = (xs: number[]) => { const v = [...xs].sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; }; const best = med(done.flatMap((r) => (r.best === null ? [] : [r.best]))), worst = med(done.flatMap((r) => (r.worst === null ? [] : [r.worst]))); return (
            <tr key={label}><td>{label}</td><td className="num">{s.n}</td><td className={`num ${cls(s.mean ?? 0)}`}>{s.mean === null ? "–" : fmtPct(s.mean)}</td><td className="num">{s.right === null ? "–" : `${Math.round(s.right * 100)}%`}</td><td className={`num ${cls(s.sum)}`}>{s.n ? fmtPct(s.sum) : "–"}</td><td className="num pos">{best === null ? "–" : fmtPct(best)}</td><td className="num neg">{worst === null ? "–" : fmtPct(worst)}</td></tr>
          ); })}</tbody>
        </table></div> : <p className="small muted">No settled day yet: the first settles after 4:20 PM ET.</p>}
      </section>

      <section className="card" id="desk-marks">
        <h2>Desks marked by time: 5, 10, 20 and 60 sessions</h2>
        <p className="small secondary">For desks whose own exits are weeks away or that never had prices: every analyst-change and drift entry from its entry, and every insider buy and Congress buy from the open after it was filed (when it became public), marked at the close 5, 10, 20 and 60 sessions later. &quot;Against SPY&quot; is the return less SPY&apos;s over the same sessions, signed the trade&apos;s way; &quot;beat&quot; is the share that did better than SPY. Whole-market daily prices, before costs. A study: no cards, no book, never scored; the desks&apos; own exits are unchanged.</p>
        {deskStats.length ? <div className="table-wrap"><table>
          <thead><tr><th>Desk</th><th className="num">Entries</th>{MARKS.map((m) => <th key={m} className="num">{m} sessions: mean · vs SPY · beat</th>)}</tr></thead>
          <tbody>{deskStats.map((d) => (
            <tr key={d.desk}><td>{DESK_LABEL[d.desk]}</td><td className="num">{d.n}</td>{d.byMark.map((m, k) => <td key={k} className="num small" style={{ whiteSpace: "nowrap" }}>{m.n ? <><span className={cls(m.mean ?? 0)}>{fmtPct(m.mean!)}</span> · <span className={cls(m.vsSpy ?? 0)}>{fmtPct(m.vsSpy!)}</span> · {Math.round((m.beat ?? 0) * 100)}% <span className="muted">({m.n})</span></> : "—"}</td>)}</tr>
          ))}</tbody>
        </table></div> : <p className="small muted">Filling in: the hourly job marks a batch at a time.</p>}
      </section>

      <section className="card" id="never-exited">
        <h2>If no call had ever exited: the most each was up and down</h2>
        <p className="small secondary">Every call&apos;s entry is recorded once (the paper track&apos;s entry; for a card held back by the gates, a shadow entry at the open after it was written, never scored). From it the best and worst the trade reached on any day since, through the latest close, ignoring the time limit, invalidation and every other exit. Medians by side and per player; &quot;held&quot; is the mean return if still held today. &quot;Side rule&quot; (kept beside the scored result for every card, past and future): a long held with no stop, target or catalyst exit; a short covered at a 10% profit, at the open when it gaps past it (a 50% gap down counts as 50%). Daily highs and lows, before costs and borrow. {neverRows.length} of {cards.length} calls measured; the rest have no prices since entry yet, or a price series that cannot be compared (a split or a reused ticker).</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Player</th><th className="num">Calls</th><th className="num">Median best</th><th className="num">Median worst</th><th className="num">Ever up 10%+</th><th className="num">Ever down 10%+</th><th className="num">Mean if held today</th><th className="num" title="Longs held with no exits; shorts covered at a 10% profit (at the open when it gaps past)">Mean, side rule</th></tr></thead>
          <tbody>
            {neverSummary.map((r) => <tr key={r.key}><td>{r.key}</td><td className="num">{r.n}</td><td className={`num ${cls(r.gain)}`}>{r.gain.toFixed(1)}%</td><td className={`num ${cls(r.loss)}`}>{r.loss.toFixed(1)}%</td><td className="num">{pc(r.up10)}</td><td className="num">{pc(r.down10)}</td><td className={`num ${cls(r.held)}`}>{r.held > 0 ? "+" : ""}{r.held.toFixed(1)}%</td><td className={`num ${cls(r.side)}`}>{r.side > 0 ? "+" : ""}{r.side.toFixed(1)}%</td></tr>)}
            {neverSummary.length === 0 && <tr><td colSpan={8} className="muted small">Not measured yet: the hourly job records entries and fills this in.</td></tr>}
          </tbody>
        </table></div>
        <h3 style={{ marginTop: "1rem" }}>Latest calls</h3>
        <div className="table-wrap"><table>
          <thead><tr><th>Call</th><th>Entry</th><th className="num">Most up</th><th className="num">Most down</th><th className="num">If held today</th><th>Paper trade</th></tr></thead>
          <tbody>
            {neverLatest.map(({ c, x, e }) => {
              const t = tracks.find((tr) => tr.cardId === c.id);
              return (
                <tr key={c.id}>
                  <td><a href={`/cards/${c.id}#never-exited`}><b className={c.direction === "long" ? "pos" : "neg"}>{c.direction === "long" ? "▲" : "▼"} {c.primaryTicker}</b></a> <span className="small muted">#{c.id}{c.status === "not_promoted" ? " · held back" : ""}</span></td>
                  <td className="small">{e ? `$${e.entryPrice.toFixed(2)} · ${e.entryDate}` : "—"}</td>
                  <td className="num pos">{x.maxGainPct > 0 ? "+" : ""}{x.maxGainPct.toFixed(1)}%<div className="small muted">{x.maxGainDate}</div></td>
                  <td className="num neg">{x.maxLossPct.toFixed(1)}%<div className="small muted">{x.maxLossDate}</div></td>
                  <td className={`num ${cls(x.heldPct)}`}>{x.heldPct > 0 ? "+" : ""}{x.heldPct.toFixed(1)}%</td>
                  <td className="small">{t?.exitDate ? `exited ${t.exitDate} (${t.exitReason ?? "—"})` : t ? "open" : "no paper trade"}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </section>

      <section className="card">
        <h2>Recent closed calls, with the thesis verdict</h2>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Closed</th><th>Player</th><th>Call</th><th className="num">vs SPY</th><th className="num">vs sector fund</th><th>Thesis</th></tr></thead>
            <tbody>
              {recent.map((r) => {
                const rv = reviews.get(r.cardId);
                return (
                  <tr key={r.cardId}>
                    <td className="small">{r.exitDate}</td>
                    <td className="small">{PLAYER_LABEL[r.player]}</td>
                    <td><Call r={r} /> <span className="small secondary">{cardById.get(r.cardId)?.title}</span>{r.confidence !== null && r.calibrated && <span className="small muted"> · said {r.confidence}%</span>}</td>
                    <td className={`num ${cls(r.points)}`}><b>{pts(r.points)}</b></td>
                    <td className={`num ${cls(r.sectorPoints)}`}>{pts(r.sectorPoints)}</td>
                    <td className="small"><span className={`tag ${verdictGroup(rv?.verdict) === "played out" ? "ok" : verdictGroup(rv?.verdict) === "did not play out" ? "error" : ""}`}>{verdictGroup(rv?.verdict)}</span> {rv ? rv.summary : <span className="muted">no post-catalyst read was made</span>}</td>
                  </tr>
                );
              })}
              {recent.length === 0 && <tr><td colSpan={6} className="muted">No closed rounds yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>In play</h2>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Since</th><th>Player</th><th>Call</th><th className="num">Points now</th><th className="num">vs sector</th></tr></thead>
            <tbody>
              {inPlay.map((r) => (
                <tr key={r.cardId}><td className="small">{r.entryDate}</td><td className="small">{PLAYER_LABEL[r.player]}</td><td><Call r={r} /> <span className="small secondary">{cardById.get(r.cardId)?.title}</span></td><td className={`num ${cls(r.points)}`}>{pts(r.points)}</td><td className={`num ${cls(r.sectorPoints)}`}>{pts(r.sectorPoints)}</td></tr>
              ))}
              {inPlay.length === 0 && <tr><td colSpan={5} className="muted">Nothing open.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/** The paper book's equity curve (open trades marked at each close), with the same money in SPY. Paper only. */
async function PaperCurve() {
  const data = await loadBook().catch(() => null);
  if (!data) return <section className="card small muted">The paper book could not be loaded just now.</section>;
  const { book, curve, measures, marks, today } = data;
  // Each trade's card values for the filters, in the same bands as the Ideas filters.
  const ids = new Set(data.trades.map((t) => t.cardId));
  const cards = (await store.allCards().catch(() => [] as store.StoredCard[])).filter((c) => ids.has(c.id));
  const cardOf = new Map(cards.map((c) => [c.id, c]));
  const [profiles, excursions] = await Promise.all([profilesForCards(cards).catch(() => new Map()), store.callExcursions().catch(() => new Map<number, store.CallExcursion>())]);
  // Up 10% before down 10%, from each trade's entry through the latest close (excursion.ts firstTouch).
  const firstEntry = data.trades.map((t) => t.entryDate).sort()[0];
  const touchBars = firstEntry ? await store.loadBars([...new Set(data.trades.map((t) => t.symbol))], firstEntry, today).catch(() => []) : [];
  const touchBarsOf = new Map<string, typeof touchBars>();
  for (const b of touchBars) touchBarsOf.set(b.symbol, [...(touchBarsOf.get(b.symbol) ?? []), b]);
  const { firstTouch } = await import("@/lib/scout/excursion");
  const trades = data.trades.map((t0) => {
    const x = excursions.get(t0.cardId);
    const t = { ...t0, maxGainPct: x?.x?.maxGainPct ?? null, maxGainDate: x?.x?.maxGainDate ?? null, maxLossPct: x?.x?.maxLossPct ?? null, maxLossDate: x?.x?.maxLossDate ?? null,
      firstTen: firstTouch(t0.direction, { date: t0.entryDate, price: t0.entryPriceToday }, touchBarsOf.get(t0.symbol) ?? [], 10) };
    const c = cardOf.get(t.cardId);
    if (!c) return t;
    const pr = profiles.get(c.id);
    return { ...t, keys: {
      card: c.status, sector: c.sector || "unknown", kind: c.kind, deal: dealKey(c),
      // When it was published (ET), its own time limit, and how far off its catalyst was then: all known at publish.
      ...(() => { const e = toEt(new Date(c.createdAt)); const d = e.date; const away = c.catalystDate ? Math.round((Date.parse(`${c.catalystDate}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / 86400_000) : null;
        return { pub: e.weekday === 0 || e.weekday === 6 ? "weekend" : e.minutes < 570 ? "pre" : e.minutes < 960 ? "market" : "after", wd: String(e.weekday),
          limit: c.timeLimitDays < 15 ? "lt15" : c.timeLimitDays <= 30 ? "15" : c.timeLimitDays <= 60 ? "31" : "61",
          cat: away === null ? "none" : away < 0 ? "past" : away <= 7 ? "7" : away <= 30 ? "30" : "later" }; })(), conf: band(CONF_BANDS, typeof c.card.confidence === "number" ? c.card.confidence : null),
      cap: sizeKey(pr?.marketCap) ?? "unknown", short: band(SHORT_BANDS.filter((b) => b.key !== "unknown"), shortPct(pr)),
      ...Object.fromEntries(SCORE_FILTERS.map((f) => [f.param, band(SCORE_BANDS(f.param), f.get(c))])),
    } };
  });
  const groups = tradeGroups(trades, { conf: [...CONF_BANDS], cap: SIZE_KEYS.map((k) => ({ key: k.key, label: k.label })), short: [...SHORT_BANDS], scores: SCORE_FILTERS.map((f) => ({ param: f.param, label: f.label, bands: SCORE_BANDS(f.param) })), kind: KIND_LABEL }, today);
  const open = book.positions.filter((p) => !p.closed).length, closed = book.positions.length - open;
  const last = curve.at(-1);
  const pctOf = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(2)}%`;
  return (
    <section className="card">
      <h2 style={{ marginTop: 0 }}>Paper portfolio</h2>
      <p className="small secondary" style={{ marginTop: 0 }}>
        Account value at each close: closed trades at their exit, the {open} open position{open === 1 ? "" : "s"} marked at that close ({closed} closed so far). Start ${book.start.toLocaleString("en-US")}; now ${book.value.toLocaleString("en-US")} ({pctOf(book.value / book.start - 1)}){last?.spy ? <>, against {pctOf(last.spy / book.start - 1)} for the same money in SPY from the first entry</> : null}. Per call: {measures.all.calls} scored, {measures.all.shareRight !== null ? `${Math.round(measures.all.shareRight * 100)}% right` : "none right yet"}. Paper only, no real orders; size and filters on the <a href="/book">Book</a>, the values as a table in the <a href="/api/export/book?table=daily">daily CSV</a>. The filters below update the curve and the trade table as you click.
      </p>
      <PaperPortfolio trades={trades} marks={marks} start={book.start} today={today} groups={groups} />
    </section>
  );
}
