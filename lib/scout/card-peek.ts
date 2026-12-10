/** Writes the cards named in config/card-peek.ts to the server log, once per revision (see that file for why). */
import { CARD_PEEK } from "@/config/card-peek";
import { cardForApi } from "./card-api";
import { crowdingFor } from "./crowding";
import { etLabel, toEt } from "../time";
import * as store from "./store";

/** Pure: a long text as numbered pieces short enough for one log line each. */
export function logPieces(label: string, text: string, size = 1500): string[] {
  const n = Math.max(1, Math.ceil(text.length / size));
  return Array.from({ length: n }, (_, i) => `${label} [${i + 1}/${n}] ${text.slice(i * size, (i + 1) * size)}`);
}

/** Pure: a card's JSON without the parts that only repeat or decorate (links, chart data), to keep the log short. */
export function slim(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(slim);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([k, v]) => v !== null && v !== "" && !/^(url|urls|links?|chart|logo|html)$/i.test(k)).map(([k, v]) => [k, slim(v)]));
}

const one = (t: string | null | undefined, n: number) => (t ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** What the scout did on a stock lately: its cards, the research attempts (with why one was turned away) and the story desk's reads. */
export async function peekSymbols(symbols: string[], days: number, now = new Date()): Promise<string[]> {
  const from = toEt(new Date(now.getTime() - days * 86400_000)).date;
  const [cards, cands, events] = await Promise.all([store.cardsSince(days).catch(() => []), store.candidatesSince(days).catch(() => []), store.storyEventsSince(from).catch(() => [])]);
  const out: string[] = [];
  for (const sym of symbols) {
    const mine = cards.filter((c) => c.primaryTicker === sym || c.card.tickers.some((t) => t.symbol === sym));
    const tried = cands.filter((c) => c.tickersHint.includes(sym) || new RegExp(`\\b${sym}\\b`).test(c.term));
    const read = events.filter((e) => e.symbols.includes(sym));
    out.push(`peek ${sym}: ${mine.length} cards, ${tried.length} research attempts, ${read.length} story-desk reads in ${days} days`);
    // The paper track beside each card, and the stock's recent closes as traded and split-adjusted (a gap between the two is a split).
    for (const c of mine) {
      const t = await store.getTrack(c.id).catch(() => null);
      if (t) out.push(`peek ${sym} track #${c.id}: ${t.direction} ${t.symbol}, card day ${t.cardDate}, entry ${t.entryDate ?? "pending"} @ ${t.entryPrice ?? "?"} (SPY ${t.spyEntry ?? "?"}), exit ${t.exitDate ?? "open"} @ ${t.exitPrice ?? "-"} ${t.exitReason ?? ""}, worst ${t.maxDrawdownPct ?? "?"}%${t.excluded ? `, EXCLUDED: ${t.excluded}` : ""}`);
    }
    try {
      const { marketDataFromEnv } = await import("../alpaca");
      const data = marketDataFromEnv();
      if (data) {
        const today = toEt(now).date, from = toEt(new Date(now.getTime() - 45 * 86400_000)).date;
        const [raw, adj] = await Promise.all([data.getDailyBars([sym], from, today, { feed: "sip", adjustment: "raw" }), data.getDailyBars([sym], from, today, { feed: "sip", adjustment: "all" })]);
        const line = (bars: typeof raw) => bars.filter((b) => b.symbol === sym).sort((a, b) => a.date.localeCompare(b.date)).map((b) => `${b.date.slice(5)} ${b.c}`).join(", ");
        out.push(`peek ${sym} closes as traded: ${line(raw).slice(0, 900)}`);
        out.push(`peek ${sym} closes split-adjusted: ${line(adj).slice(0, 900)}`);
      }
    } catch (e) { out.push(`peek ${sym} closes: ${e instanceof Error ? e.message : String(e)}`); }
    for (const c of mine) out.push(`peek ${sym} card #${c.id} ${etLabel(c.createdAt)} ${c.origin} ${c.direction} ${c.primaryTicker} ${c.status}: ${one(c.title, 140)} | ${one(c.card.thesis, 500)}`);
    for (const c of tried) out.push(`peek ${sym} attempt ${etLabel(c.createdAt)} ${c.origin} "${one(c.term, 100)}" [${c.tickersHint.join(",")}] -> ${c.outcome}${c.cardId ? ` #${c.cardId}` : ""}${c.reason ? `: ${one(c.reason, 600)}` : ""}`);
    for (const e of read) out.push(`peek ${sym} story ${e.etDate} ${e.key} stage ${e.stage} [${e.symbols.join(",")}]: ${one(e.summary, 700)}`);
  }
  return out;
}

/** Each earnings-drift row measured again on the report day: the first numbers and setup against the corrected ones, a line each. */
export async function peekEarningsFixes(): Promise<string[]> {
  const { query } = await import("../db");
  const rows = await query(`SELECT s.symbol, s.report_date::text AS report_date, s.reaction_date::text AS first_day, f.reaction_date::text AS fixed_day, s.setup AS setup0, f.setup AS setup1, s.numbers AS n0, f.numbers AS n1, f.created_at
    FROM earnings_scan_fixes f JOIN earnings_scans s ON s.id = f.scan_id ORDER BY s.report_date DESC, s.symbol LIMIT 80`);
  const v = (n: Record<string, unknown> | null, k: string) => (n && n[k] !== null && n[k] !== undefined ? String(n[k]) : "-");
  const out = [`peek earnings fixes: ${rows.length} rows measured again on the report day; setup changed on ${rows.filter((r) => (r.setup0 ?? null) !== (r.setup1 ?? null)).length}`];
  for (const r of rows) {
    const a = r.n0 as Record<string, unknown> | null, b = r.n1 as Record<string, unknown> | null;
    out.push(`peek earnings fix ${r.symbol} reported ${String(r.report_date).slice(0, 10)}: measured ${String(r.first_day).slice(0, 10)} -> ${String(r.fixed_day).slice(0, 10)}; setup ${r.setup0 ?? "none"} -> ${r.setup1 ?? "none"}; run-up 10d ${v(a, "runup_10d_pct")}% -> ${v(b, "runup_10d_pct")}%; reaction ${v(a, "reaction_pct")}% -> ${v(b, "reaction_pct")}%; volume x${v(a, "volume_ratio")} -> x${v(b, "volume_ratio")}`);
  }
  return out;
}

export async function runCardPeek(origin: string, peek: { rev: number; ids: number[]; symbols?: string[]; days?: number; earningsFixes?: boolean; lessons?: boolean; spend?: boolean; queue?: boolean; lateness?: boolean; inbox?: boolean; gemini?: boolean; bars?: string[]; dbload?: boolean } = CARD_PEEK): Promise<number> {
  if (!peek.ids.length && !peek.symbols?.length && !peek.earningsFixes && !peek.lessons && !peek.spend && !peek.queue && !peek.lateness && !peek.inbox && !peek.gemini && !peek.bars?.length && !peek.dbload) return 0;
  const key = `card-peek:${peek.rev}`;
  if (await store.cacheGet(key).catch(() => null)) return 0;
  await store.cachePut(key, { at: new Date().toISOString(), ids: peek.ids });
  let n = 0;
  // The daily bars a chart gets for a stock (SIP feed, the last 400 days): first and last day, and the close at each month end.
  for (const sym of peek.bars ?? []) {
    const data = (await import("../alpaca")).marketDataFromEnv();
    const { toEt, addDays } = await import("../time");
    const today = toEt(new Date()).date;
    const b = data ? await data.getDailyBars([sym], addDays(today, -400), today, { feed: "sip" }).catch((e) => { console.log(`card-peek bars ${sym}: failed ${e instanceof Error ? e.message : e}`); return []; }) : [];
    const months = new Map<string, string>(); for (const x of b) months.set(x.date.slice(0, 7), `${x.date} ${x.c}`);
    console.log(`card-peek bars ${sym}: ${b.length} bars, ${b[0]?.date ?? "none"} to ${b.at(-1)?.date ?? "none"}; month ends ${[...months.values()].join(", ")}`.slice(0, 1800)); n++;
  }
  if (peek.gemini) for (const line of await import("./second-opinion").then(({ probeGemini }) => probeGemini(process.env)).catch((e) => [`gemini probe failed: ${e instanceof Error ? e.message : e}`])) { console.log(line); n++; }
  // What reads the most out of the database: the largest cache entries, and the statements returning the most rows.
  if (peek.dbload) {
    const { query } = await import("../db");
    const cache = await query(`SELECT key, length(data::text) AS b, updated_at FROM dashboard_cache ORDER BY 2 DESC LIMIT 15`).catch((e) => [{ key: `failed: ${e instanceof Error ? e.message : e}`, b: 0 }]);
    console.log(`card-peek dbload cache: ${cache.map((r) => `${r.key} ${Math.round(Number(r.b) / 1e3)}KB`).join(", ")}`.slice(0, 1800)); n++;
    const st = await query(`SELECT calls, rows, round(total_exec_time) AS ms, left(regexp_replace(query, '\\s+', ' ', 'g'), 220) AS q FROM pg_stat_statements ORDER BY rows DESC LIMIT 25`).catch((e) => [{ calls: 0, rows: 0, ms: 0, q: `failed: ${e instanceof Error ? e.message : e}` }]);
    for (const r of st) { console.log(`card-peek dbload stmt: rows ${r.rows} calls ${r.calls} ms ${r.ms}: ${r.q}`); n++; }
  }
  if (peek.spend) {
    const { toEt } = await import("../time");
    const today = toEt(new Date()).date, settings = await store.loadSettings();
    const by = await import("../db").then(({ query }) => query(`SELECT et_date::text AS d, purpose, round(sum(cost_usd)::numeric, 2) AS c, count(*) AS n FROM llm_calls WHERE et_date >= $1::date - 1 GROUP BY 1, 2 ORDER BY 1, 3 DESC`, [today])).catch(() => []);
    const day = (d: string) => by.filter((r) => String(r.d).slice(0, 10) === d);
    for (const d of [...new Set(by.map((r) => String(r.d).slice(0, 10)))]) { console.log(`card-peek spend ${d} (cap $${settings.dailyCapUsd}): total $${day(d).reduce((a, r) => a + Number(r.c), 0).toFixed(2)}; ${day(d).map((r) => `${r.purpose} $${r.c} (${r.n})`).join(", ")}`.slice(0, 1800)); n++; }
  }
  if (peek.queue) {
    const { query } = await import("../db");
    const rows = await query(`SELECT id, created_at, kind, key, status, attempts, done_at, result FROM catchup_queue WHERE status = 'pending' OR created_at > now() - interval '36 hours' ORDER BY id DESC LIMIT 60`).catch(() => []);
    console.log(`card-peek queue: ${rows.filter((r) => r.status === "pending").length} waiting, ${rows.filter((r) => r.status === "done").length} done in the last 36 hours`); n++;
    for (const r of rows) { console.log(`card-peek queue #${r.id} ${r.kind} ${r.status} (tries ${r.attempts}) asked ${new Date(r.created_at as string).toISOString().slice(0, 16)}${r.done_at ? ` done ${new Date(r.done_at as string).toISOString().slice(0, 16)}` : ""}: ${String(r.key).slice(0, 140)} → ${String(r.result ?? "").slice(0, 400)}`); n++; }
    const reqs = await query(`SELECT id, created_at, finished_at, term, status, card_id, queue_id, reason FROM research_requests ORDER BY id DESC LIMIT 12`).catch(() => []);
    for (const r of reqs) { console.log(`card-peek request #${r.id} ${r.status}${r.card_id ? ` card #${r.card_id}` : ""}${r.queue_id ? ` queue #${r.queue_id}` : ""} asked ${new Date(r.created_at as string).toISOString().slice(0, 16)}${r.finished_at ? ` done ${new Date(r.finished_at as string).toISOString().slice(0, 16)}` : ""}: ${String(r.term).slice(0, 120)} → ${String(r.reason ?? "").slice(0, 300)}`); n++; }
  }
  if (peek.lessons) {
    const set = await import("./lessons").then(({ latestLessons }) => latestLessons()).catch(() => null);
    console.log(set ? `card-peek lessons set #${set.id} at ${set.at}: ${set.lessons.length} lessons, ${set.reviewsN} reviews (${set.knowableN} knowable), ${set.winnersN} winners; causes ${set.causes.map((c) => `${c.cause} ${c.n}`).join(", ")}` : "card-peek lessons: no set yet"); n++;
    for (const [i, l] of (set?.lessons ?? []).entries()) { console.log(`card-peek lesson ${i + 1} [${l.cause}; losers ${l.loserIds.join(",")}; winners ${l.winnerIds.join(",") || "none"}] ${l.rule} APPLIES TO: ${l.appliesWhen}`.slice(0, 1800)); n++; }
  }
  if (peek.inbox) {
    // Each inbox file read in the last day: ideas stored, how many have a result or a card, and how many were never researched.
    const { query } = await import("../db");
    const rows: Array<Record<string, unknown>> = await query(`SELECT file_path, left(coalesce(file_sha, ''), 7) AS sha, min(read_at) AS read_at, count(*) AS ideas, count(*) FILTER (WHERE merged_into IS NOT NULL) AS merged,
      count(*) FILTER (WHERE last_outcome IS NOT NULL) AS with_outcome, count(*) FILTER (WHERE card_id IS NOT NULL) AS with_card, count(*) FILTER (WHERE card_id IS NULL AND last_outcome IS NULL) AS never
      FROM inbox_idea_results WHERE read_at > now() - interval '1 day' GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 40`).catch((e: unknown) => [{ file_path: `failed: ${e instanceof Error ? e.message : String(e)}` }]);
    for (const r of rows) { console.log(`card-peek inbox ${r.file_path}@${r.sha ?? ""} read ${r.read_at ? new Date(r.read_at as string).toISOString().slice(11, 16) : "?"}Z | ideas ${r.ideas} | merged ${r.merged} | with a result ${r.with_outcome} | with a card ${r.with_card} | never researched ${r.never}`); n++; }
  }
  if (peek.lateness) {
    try {
      const [cards, tracks] = await Promise.all([store.allCards(), store.allTracks()]);
      const { loadIdeas } = await import("./ideas-load");
      const sb = await import("./scoreboard");
      const byId = new Map(cards.map((c) => [c.id, c]));
      const rounds = (await loadIdeas(cards, tracks)).map((i) => sb.toRound(i, "you", null, false));
      const band = (r: { cardId: number; direction: "long" | "short" }) => { const c = byId.get(r.cardId); return c ? sb.moveBand(sb.moveToward(c, r.direction)) : null; };
      const line = (r: import("./scoreboard").MarkedRow) => `${r.key}: ${r.calls} calls, ${r.ahead} ahead (${Math.round((r.aheadRate ?? 0) * 100)}%), per call ${r.avg}, middle ${r.median}, closed ${r.closed} (won ${r.wins})`;
      const tables: [string, import("./scoreboard").MarkedRow[]][] = [
        ["all", sb.splitMarked(rounds, band, sb.MOVE_BANDS)], ["longs", sb.splitMarked(rounds.filter((r) => r.direction === "long"), band, sb.MOVE_BANDS)], ["shorts", sb.splitMarked(rounds.filter((r) => r.direction === "short"), band, sb.MOVE_BANDS)],
        ["reason", sb.splitMarked(rounds, (r) => { const c = byId.get(r.cardId); return c ? sb.lateReason(c) : null; }, sb.LATE_REASONS)],
      ];
      console.log(`card-peek lateness: ${rounds.length} calls, points per $${sb.STAKE} vs SPY, open calls at the latest close`); n++;
      for (const [name, rows] of tables) for (const r of rows) { console.log(`card-peek lateness ${name} | ${line(r)}`); n++; }
    } catch (e) { console.log(`card-peek lateness failed: ${e instanceof Error ? e.message : String(e)}`); n++; }
  }
  if (peek.earningsFixes) for (const line of await peekEarningsFixes().catch((e) => [`peek earnings fixes failed: ${e instanceof Error ? e.message : e}`])) { console.log(line); n++; }
  if (peek.symbols?.length) for (const line of await peekSymbols(peek.symbols, peek.days ?? 10)) { console.log(line); n++; }
  for (const id of peek.ids) {
    const card = await store.getCard(id).catch(() => null);
    if (!card) { console.log(`card-peek #${id}: no such card`); continue; }
    const [track, crowd] = await Promise.all([store.getTrack(id).catch(() => null), crowdingFor([id]).then((m) => m.get(id) ?? null).catch(() => null)]);
    for (const line of logPieces(`card-peek #${id}`, JSON.stringify(slim(cardForApi(card, track, crowd, origin))))) console.log(line);
    // The invalidation watch on this card: each check it got and any event on its track.
    try {
      const { query } = await import("../db");
      const checks = await query(`SELECT checked_at, verdict, condition, reason FROM invalidation_checks WHERE card_id = $1 ORDER BY checked_at`, [id]);
      console.log(`card-peek #${id} invalidation checks: ${checks.length}`);
      for (const c of checks) console.log(`card-peek #${id} check ${etLabel(new Date(c.checked_at as string).toISOString())}: ${c.verdict} | ${one(String(c.condition ?? ""), 200)} | ${one(String(c.reason ?? ""), 400)}`);
      const events = await query(`SELECT at, kind, detail FROM track_events WHERE card_id = $1 ORDER BY at`, [id]).catch(() => []);
      for (const e of events) console.log(`card-peek #${id} event ${etLabel(new Date(e.at as string).toISOString())}: ${e.kind} | ${one(String(e.detail ?? ""), 300)}`);
      const daily = await query(`SELECT (checked_at AT TIME ZONE 'America/New_York')::date::text AS d, count(*) AS n, count(DISTINCT card_id) AS cards, count(*) FILTER (WHERE verdict = 'met') AS met, count(*) FILTER (WHERE verdict = 'unclear') AS unclear FROM invalidation_checks WHERE checked_at > now() - interval '8 days' GROUP BY 1 ORDER BY 1`);
      const open = await query(`SELECT count(*) AS n FROM tracks WHERE exit_date IS NULL`);
      console.log(`card-peek invalidation watch, last 8 days (open tracks now: ${open[0]?.n}): ${daily.map((r) => `${r.d}: ${r.n} checks on ${r.cards} cards, ${r.met} met, ${r.unclear} unclear`).join("; ")}`);
    } catch (e) { console.log(`card-peek #${id} invalidation checks failed: ${e instanceof Error ? e.message : String(e)}`); }
    n++;
  }
  return n;
}
