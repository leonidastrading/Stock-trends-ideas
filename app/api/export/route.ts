import { NextResponse } from "next/server";
import { bookSettings } from "@/lib/scout/book-settings";
import { LEDGER_COLUMNS, loadLedger } from "@/lib/scout/ledger";
import { PLAYER_LABEL, playerOf } from "@/lib/scout/scoreboard";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { botOf } from "@/lib/scout/card-files";
import * as store from "@/lib/scout/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Spreadsheet formula injection guard + CSV quoting. */
export function csvCell(v: unknown): string {
  // Numbers go out as numbers (a negative return must stay -57, not '-57); the formula guard is for text.
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  let s = v === null || v === undefined ? "" : String(v);
  // The database returns numeric columns as text ("-5.3"): a plain number stays a number, so a loss is not quoted into
  // text that spreadsheets and pandas read as blank (every losing row's % column, 21 Dec 2026).
  if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) return s;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One export row as a JSON line: every CSV column by name (empty cells as null), then the card as the scout wrote it. */
export const jsonLine = (head: string[], values: unknown[], card: unknown): string =>
  JSON.stringify({ ...Object.fromEntries(head.map((h, i) => [h, values[i] === undefined || values[i] === "" ? null : values[i]])), card });

/** Every card with its paper track: CSV, or with ?format=jsonl one JSON object per line that also holds the card's full text (for analysis by an AI). */
export async function GET(request: Request) {
  return cardsExport(request, null);
}

/** The Ideas page's "Download CSV": the cards it lists now (form field `ids`, comma-separated, in the page's order), same columns. */
export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const ids = String(form?.get("ids") ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return cardsExport(request, ids);
}

async function cardsExport(request: Request, only: number[] | null) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  const [everyCard, tracks, files, entries, excursions] = await Promise.all([store.allCards(), store.allTracks(), store.allCardFiles().catch(() => [] as store.CardFile[]), store.callEntries().catch(() => [] as store.CallEntry[]), store.callExcursions().catch(() => new Map<number, store.CallExcursion>())]);
  const byId = new Map(everyCard.map((c) => [c.id, c]));
  const cards = only ? only.map((id) => byId.get(id)).filter((c) => c !== undefined) : everyCard;
  // Whose idea a note was (own or passed_on), where Vadim has said.
  const whose = await store.noteTags().catch(() => new Map<number, store.Whose>());
  const en = new Map(entries.map((x) => [x.cardId, x]));
  // The source in full detail: the research term and page that sent the idea, and for an inbox idea the author, kind of source and link the file gave.
  const [cands, ideas] = await Promise.all([store.candidatesSince(3650).catch(() => [] as store.Candidate[]), store.inboxIdeaResults().catch(() => [] as Array<Record<string, unknown>>)]);
  const cand = new Map<number, store.Candidate>();
  for (const x of cands) if (x.cardId !== null && !cand.has(x.cardId)) cand.set(x.cardId, x);
  const idea = new Map<number, Record<string, unknown>>();
  for (const r of ideas) { const id = r.card_id === null || r.card_id === undefined ? null : Number(r.card_id); if (id !== null && r.merged_into === null && !idea.has(id)) idea.set(id, r); }
  const { originLink } = await import("@/lib/scout/origin-tag");
  const t = new Map(tracks.map((x) => [x.cardId, x]));
  const f = new Map(files.map((x) => [x.cardId, x]));
  const head = ["card_id", "created_at", "version", "origin", "player", "kind", "status", "title", "thesis", "direction", "ticker", "sector", "novelty", "materiality", "breadth", "lateness_score", "confidence", "rank", "expression", "move_30d_pct", "news_30d", "time_limit_days", "catalyst_date", "entry_date", "entry_price", "exit_date", "exit_price", "exit_reason", "spy_entry", "spy_exit", "sector_entry", "sector_exit", "max_drawdown_pct", "tapped_at", "gate_notes", "source_kind", "source_file", "source_file_sha", "source_bot", "source_label", "source_linked", "never_exit_entry_basis", "never_exit_entry_date", "never_exit_entry_price", "never_exit_max_gain_pct", "never_exit_max_gain_date", "never_exit_max_gain_price", "never_exit_max_loss_pct", "never_exit_max_loss_date", "never_exit_max_loss_price", "never_exit_held_pct", "never_exit_through", "never_exit_note", "never_exit_recovered_date", "never_exit_days_underwater", "return_10d", "return_30d", "return_60d", "return_90d", "source_term", "source_tag", "source_link", "source_outlet", "source_author", "source_type", "source_url", "source_published_at", "source_domains", "source_idea_no", ...LEDGER_COLUMNS.map(([h]) => h), "note_whose"];
  // One ledger for what is scored, the book, the exits and the freeze (lib/scout/ledger.ts): the same one the calls
  // export, the Scoreboard and the Book read, so the files cannot disagree.
  const ledger = await loadLedger(bookSettings((k) => new URL(request.url).searchParams.get(k)));
  const blank = (id: number) => LEDGER_COLUMNS.map(([h]) => (h === "scored" ? false : h === "not_scored_because" ? "no price: the card was never tracked" : h === "version" ? cards.find((c) => c.id === id)?.versionId ?? "" : ""));
  const jsonl = new URL(request.url).searchParams.get("format") === "jsonl";
  const rows = cards.map((c) => {
    const k = c.card;
    const x = t.get(c.id);
    const s = f.get(c.id);
    const e = en.get(c.id), ex = excursions.get(c.id), xx = ex?.x;
    const sc = cand.get(c.id), o = originLink(c.origin, sc?.term, sc?.observation, sc ? { label: sc.sourceLabel ?? null, url: sc.sourceUrl ?? null } : null), d = idea.get(c.id);
    const arr = (v: unknown) => (Array.isArray(v) ? v.join(" | ") : "");
    const values = [c.id, c.createdAt, c.versionId, c.origin, ledger.rows.get(c.id)?.player ?? PLAYER_LABEL[playerOf(c.origin, sc?.term)], c.kind, c.status, k.title, k.thesis, c.direction, c.primaryTicker, c.sector, k.scores.novelty, k.scores.materiality, k.scores.breadth_of_evidence, k.scores.lateness, k.confidence, c.rankScore, k.expression ?? "", k.lateness.stock_move_30d_pct, k.lateness.news_stories_30d, c.timeLimitDays, c.catalystDate, x?.entryDate, x?.entryPrice, x?.exitDate, x?.exitPrice, x?.exitReason, x?.spyEntry, x?.spyExit, x?.sectorEntry, x?.sectorExit, x?.maxDrawdownPct, x?.tappedAt, c.gateNotes.join(" | "), s?.kind, s?.filePath, s?.fileSha, s?.kind === "inbox" && s.filePath ? botOf(s.filePath) : "", s?.label, s?.matched, e?.basis, e?.entryDate, e?.entryPrice, xx?.maxGainPct, xx?.maxGainDate, xx?.maxGainPrice, xx?.maxLossPct, xx?.maxLossDate, xx?.maxLossPrice, xx?.heldPct, xx?.throughDate, ex?.note, xx?.recoveredDate ?? "", xx ? xx.daysUnderwater ?? "" : "", xx?.ret10 ?? "", xx?.ret30 ?? "", xx?.ret60 ?? "", xx?.ret90 ?? "", sc?.term, o.tag, o.url, s?.origin?.outlet ?? (d?.source_url ? (() => { try { return new URL(String(d.source_url)).hostname.replace(/^www\./, ""); } catch { return ""; } })() : ""), d?.author ?? s?.origin?.author, d?.source_type, d?.source_url ?? s?.origin?.url, d?.published_at ?? s?.origin?.publishedAt, arr(d?.source_domains), d?.idea_no,
      ...(() => { const l = ledger.rows.get(c.id); return l ? LEDGER_COLUMNS.map(([, f]) => f(l)) : blank(c.id); })(), whose.get(c.id) ?? ""];
    return jsonl ? jsonLine(head, values, k) : values.map(csvCell).join(",");
  });
  if (jsonl) return new NextResponse(rows.join("\n"), { headers: { "content-type": "application/x-ndjson; charset=utf-8", "content-disposition": `attachment; filename="trend-scout-cards.jsonl"` } });
  return new NextResponse([head.join(","), ...rows].join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${only ? "trend-scout-ideas" : "trend-scout-cards"}.csv"` } });
}
