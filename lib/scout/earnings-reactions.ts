/**
 * Earnings reaction desk (Scout · earnings reactions). Reads an earnings report and the stock's reaction the same
 * evening or the next morning, and researches the large reactions into cards before the next open.
 *
 * Why: the drift desk (earnings.ts) is a study of the full next-day reaction, so it reads an after-the-close report a
 * day later, covered only $1B to $200B until 3 Dec 2026, and logs a beat that is sold off as a paper short. Dell (24 Nov 2026, about
 * $227B) beat, was sold after hours, then rose about 30% in a week; the scout's only card came a day later from
 * Themes and was marked late. This desk has no upper size limit and leaves the direction to research.
 *
 * Two passes on trading days (New York time):
 * - evening, 5:30 PM to 7:50 PM: reports of today (after the close, and earlier ones not yet researched);
 * - morning, 8:30 AM to 10:30 AM: before-the-open reports of today and the previous evening's reports not yet
 *   researched, measured until 9:25 so cards are written before the open.
 * A report is researched once. Every move of REACT.minMovePct or more is researched, largest first; there is no limit
 * per pass (a limit of 5 was removed on its first morning, 3 Dec 2026, at Vadim's instruction).
 *
 * Not part of the frozen version (a desk, like Dots): it feeds research, whose prompt and rules are unchanged. The one
 * rule that differs for its cards is lateness (card.ts, GateOptions.reactionPct), added 3 Dec 2026 at Vadim's
 * instruction and recorded in the freeze note.
 */
import { query as q } from "../db";
import type { DailyBar, MarketData, MinuteBar, NewsItem } from "../alpaca";
import { calendarDay, finnhubRevenueFor, pressRelease, type EarningsReport, type Timing } from "../sources/earnings-data";
import { addDays, etToIso, toEt, type Session } from "../time";
import { guidanceFromText } from "./earnings";
import { companyKey } from "./tickers";

export const REACT = {
  /** Companies worth at least this (no upper limit). */
  minCap: 2e9,
  /** The stock must have moved at least this much (either way) since the close before the report. */
  minMovePct: 5,
  evening: { from: 17 * 60 + 30, to: 19 * 60 + 50 },
  morning: { from: 8 * 60 + 30, measureUntil: 9 * 60 + 25, to: 10 * 60 + 30 },
  /** A reading older than this many minutes is taken again just before research. */
  freshMin: 15,
  /** A small move is measured again within the same pass after this many minutes. */
  remeasureMin: 45,
  /** Stocks measured per call (one price request each). */
  measurePerCall: 120,
};

export type Pass = "evening" | "morning";

/** Pure: which pass a New York minute of the day falls in, if any. */
export function passAt(minutes: number): Pass | null {
  if (minutes >= REACT.evening.from && minutes <= REACT.evening.to) return "evening";
  if (minutes >= REACT.morning.from && minutes <= REACT.morning.to) return "morning";
  return null;
}

/**
 * Pure: the session whose close is the last price before the report was public. After the close: the report day's own
 * close. Before the open, or time not stated: the close of the session before the report day.
 */
export function baseSession(reportDate: string, timing: Timing, sessions: string[]): string | null {
  if (timing === "after_close") return sessions.includes(reportDate) ? reportDate : null;
  return sessions.filter((d) => d < reportDate).at(-1) ?? null;
}

/**
 * Pure: the reports a pass looks at. Evening: today's reports (a report with no stated time only once its EPS is on the
 * calendar). Morning: today's before-the-open reports, and the previous session's reports (after the close or no stated
 * time) that the evening did not research.
 */
export function passReports(pass: Pass, today: string, prev: string | null, reports: EarningsReport[], capOf: (r: EarningsReport) => number | null): EarningsReport[] {
  const out = reports.filter((r) => {
    const cap = capOf(r);
    if (cap === null || cap < REACT.minCap) return false;
    if (r.reportDate === today) {
      if (r.timing === "unknown") return r.epsActual !== null;
      return pass === "evening" ? true : r.timing === "before_open";
    }
    return pass === "morning" && r.reportDate === prev && r.timing !== "before_open";
  });
  const seen = new Set<string>();
  return out.filter((r) => { const k = `${r.symbol}|${r.reportDate}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

export interface Reaction { baseDate: string; baseClose: number; price: number; at: string; pct: number; session: "after-hours" | "pre-market" | "regular" }

const r1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Pure: the move since the close before the report. The latest price is the last 1-minute bar after that close (any
 * hours); when there are no minute bars, a later daily close.
 */
export function reactionOf(symbol: string, daily: DailyBar[], minute: MinuteBar[], baseDate: string): Reaction | null {
  const bars = daily.filter((b) => b.symbol === symbol).sort((a, b) => a.date.localeCompare(b.date));
  const base = bars.find((b) => b.date === baseDate);
  if (!base || !(base.c > 0)) return null;
  const after = minute.filter((m) => { const t = toEt(new Date(m.t)); return t.date > baseDate || (t.date === baseDate && t.minutes >= 16 * 60); });
  const last = after.at(-1);
  if (last && last.c > 0) {
    const t = toEt(new Date(last.t));
    const session = t.minutes >= 16 * 60 ? "after-hours" : t.minutes < 9 * 60 + 30 ? "pre-market" : "regular";
    return { baseDate, baseClose: base.c, price: last.c, at: last.t, pct: r1((last.c / base.c - 1) * 100), session };
  }
  const later = bars.filter((b) => b.date > baseDate).at(-1);
  if (!later) return null;
  return { baseDate, baseClose: base.c, price: later.c, at: etToIso(later.date, "16:00"), pct: r1((later.c / base.c - 1) * 100), session: "regular" };
}

/** Pure: the reports to research, largest moves first, from those that moved enough. */
export function pickReactions<T extends { pct: number; symbol?: string }>(rows: T[], slots = Infinity): T[] {
  // One company once, whatever the share class (HEI and HEI.A were both carded on 16 Dec 2026): its biggest move.
  const seen = new Set<string>();
  return rows.filter((r) => Math.abs(r.pct) >= REACT.minMovePct).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))
    .filter((r) => { if (!r.symbol) return true; const k = companyKey(r.symbol); if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, Math.max(0, slots));
}

const signed = (x: number, d = 1) => `${x > 0 ? "+" : ""}${x.toFixed(d)}%`;
const usd = (x: number) => (Math.abs(x) >= 1e9 ? `$${(x / 1e9).toFixed(2)} billion` : `$${(x / 1e6).toFixed(0)} million`);
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
const TIMING_LABEL: Record<Timing, string> = { after_close: "after the close", before_open: "before the open", unknown: "at a time the calendar does not state" };

export interface ReactionFacts {
  symbol: string; name: string; reportDate: string; timing: Timing; quarterEnd: string | null; marketCap: number | null;
  epsActual: number | null; epsEstimate: number | null; estimateFrozen: boolean; lastYearEps: number | null;
  revenueActual: number | null; revenueEstimate: number | null;
  guidance: "raised" | "cut" | "reaffirmed" | "unknown"; pressUrl: string | null;
  reaction: Reaction; headlines: Array<{ at: string; headline: string }>;
}

/** Pure: what the desk measured, as the context block handed to research. */
export function reactionContext(f: ReactionFacts): string {
  const lines: string[] = [];
  lines.push(`EARNINGS REACTION (gathered and measured by the scout's code; not a source). ${f.name} (${f.symbol})${f.marketCap ? `, worth about ${usd(f.marketCap)},` : ""} reported${f.quarterEnd ? ` results for the quarter ended ${f.quarterEnd}` : " quarterly results"} ${TIMING_LABEL[f.timing]} on ${f.reportDate}.`);
  if (f.epsActual !== null) {
    const vs = f.epsEstimate !== null ? ` against $${f.epsEstimate.toFixed(2)} expected (${f.estimateFrozen ? "the estimate recorded before the release" : "the estimate on the calendar now"}${f.epsEstimate !== 0 ? `; ${signed(((f.epsActual - f.epsEstimate) / Math.abs(f.epsEstimate)) * 100)}` : ""})` : ", with no estimate on file";
    lines.push(`EPS: $${f.epsActual.toFixed(2)}${vs}${f.lastYearEps !== null ? `; a year earlier $${f.lastYearEps.toFixed(2)}` : ""}.`);
  } else {
    lines.push(`EPS: not on the earnings calendar yet${f.epsEstimate !== null ? ` (expected $${f.epsEstimate.toFixed(2)})` : ""}. Confirm from the release that the company has reported; if it has not, write no card.`);
  }
  if (f.revenueActual !== null || f.revenueEstimate !== null) {
    lines.push(`Revenue: ${f.revenueActual !== null ? usd(f.revenueActual) : "not on file yet"}${f.revenueEstimate !== null ? ` against ${usd(f.revenueEstimate)} expected${f.revenueActual !== null ? ` (${signed((f.revenueActual / f.revenueEstimate - 1) * 100)})` : ""}` : ""}.`);
  }
  lines.push(f.pressUrl
    ? `Outlook, read by code from the press release (${f.pressUrl}): ${f.guidance === "unknown" ? "no clear statement found; read it yourself" : f.guidance}.`
    : "The press release was not found on SEC EDGAR yet; find the release and what management said about the outlook.");
  const r = f.reaction;
  lines.push(`The stock closed at $${r.baseClose.toFixed(2)} on ${r.baseDate}, the last close before the report. It last traded at $${r.price.toFixed(2)} at ${clock(r.at)} ET on ${toEt(new Date(r.at)).date} (${r.session}${r.session === "regular" ? "" : ", thin"}; prices are 15 minutes delayed): ${signed(r.pct)} since that close.`);
  if (f.headlines.length) lines.push(`Headlines since the release:\n${f.headlines.slice(0, 12).map((h) => `- ${clock(h.at)} ET ${toEt(new Date(h.at)).date}: ${h.headline}`).join("\n")}`);
  lines.push("The question for this card: is the market's first reaction right? A stock sold on results and an outlook that are in fact good can be a long; a stock bought on results that do not hold up can be a short; when the move fits the news there is no card. Read the release and the outlook before deciding. The direction is yours to decide. Judge everything against the price after the move, not the close before it.");
  return lines.join("\n");
}

const day = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const num = (v: unknown): number | null => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));

export interface ReactionRow {
  symbol: string; reportDate: string; timing: Timing; pass: Pass; passDate: string; marketCap: number | null;
  baseDate: string | null; baseClose: number | null; price: number | null; priceAt: string | null; reactionPct: number | null;
  measuredAt: string; outcome: string; cardId: number | null; reason: string | null; at: string;
}

const toRow = (r: Record<string, unknown>): ReactionRow => ({
  symbol: String(r.symbol), reportDate: day(r.report_date)!, timing: r.timing as Timing, pass: r.pass as Pass, passDate: day(r.pass_date)!, marketCap: num(r.market_cap),
  baseDate: day(r.base_date), baseClose: num(r.base_close), price: num(r.price), priceAt: r.price_at ? new Date(r.price_at as string).toISOString() : null, reactionPct: num(r.reaction_pct),
  measuredAt: new Date(r.measured_at as string).toISOString(), outcome: String(r.outcome), cardId: num(r.card_id), reason: (r.reason as string) ?? null, at: new Date(r.at as string).toISOString(),
});

/** Rows not yet sent to research: they may be measured again and picked. */
const OPEN = ["small move", "no price", "moved"];

/** The desk's recent rows, newest reports first (the Earnings page). */
export async function recentReactions(days = 14, today = toEt(new Date()).date): Promise<ReactionRow[]> {
  const rows = await q(`SELECT * FROM earnings_reactions WHERE report_date >= $1 ORDER BY report_date DESC, abs(coalesce(reaction_pct, 0)) DESC`, [addDays(today, -days)]);
  return rows.map(toRow);
}

/**
 * Research that ran out of time is finished from the catch-up queue: its card (or rejection) is linked back to the
 * desk's row here. A row left "researching" by a call that was stopped is opened again.
 */
async function reconcile(today: string): Promise<void> {
  const { CUT_OFF, OUT_OF_TIME } = await import("./research");
  await q(`WITH hit AS (
      SELECT DISTINCT ON (r.symbol, r.report_date) r.symbol, r.report_date, c.outcome, c.reason, c.card_id, k.status
      FROM earnings_reactions r
      JOIN candidates c ON c.origin = 'scout' AND c.term LIKE 'earnings reaction: ' || r.symbol || ' %' AND c.term LIKE '%' || to_char(r.report_date, 'YYYY-MM-DD') || ' report' AND c.created_at > r.at
      LEFT JOIN cards k ON k.id = c.card_id
      WHERE r.outcome IN ('queued', 'researching') AND r.report_date >= $1 AND NOT (c.outcome = 'rejected' AND (c.reason = $2 OR c.reason = $3 OR c.reason LIKE 'waiting:%')) AND NOT (c.outcome = 'card' AND c.card_id IS NULL)
      ORDER BY r.symbol, r.report_date, c.created_at DESC)
    UPDATE earnings_reactions r SET outcome = CASE WHEN hit.card_id IS NOT NULL THEN 'card: ' || coalesce(hit.status, 'logged') ELSE hit.outcome END, card_id = hit.card_id, reason = left(hit.reason, 300), at = now()
    FROM hit WHERE r.symbol = hit.symbol AND r.report_date = hit.report_date`, [addDays(today, -7), CUT_OFF, OUT_OF_TIME]);
  await q(`UPDATE earnings_reactions SET outcome = 'moved' WHERE outcome = 'researching' AND at < now() - interval '15 minutes' AND report_date >= $1`, [addDays(today, -3)]);
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

/** One call of the desk: measure what is due, then research the largest moves while there is time. */
export async function runEarningsReactions(deps: import("./research").ResearchDeps, deadline = Date.now() + 240_000): Promise<string> {
  const data = deps.data;
  const et = toEt(deps.now);
  const pass = et.weekday >= 1 && et.weekday <= 5 ? passAt(et.minutes) : null;
  await reconcile(et.date).catch((e) => console.warn(`earnings reactions: linking queued research failed: ${e instanceof Error ? e.message : String(e)}`));
  if (!pass) return "earnings reactions: outside the passes";
  if (!data?.getMinuteBars) return "earnings reactions: no market data client (Alpaca keys missing)";
  const today = et.date;
  const sessionRows: Session[] = await data.getCalendar(addDays(today, -10), today);
  const sessions = sessionRows.map((s) => s.date);
  if (!sessions.includes(today)) return "earnings reactions: no session today";
  const prev = sessions.filter((d) => d < today).at(-1) ?? null;

  // The reports of this pass, with the market cap and estimate recorded before the release where there is one.
  const listed = [...(await calendarDay(today, deps.fetchImpl, true).catch(() => [] as EarningsReport[])), ...(pass === "morning" && prev ? await calendarDay(prev, deps.fetchImpl, true).catch(() => [] as EarningsReport[]) : [])];
  const frozen = new Map((listed.length ? await q(`SELECT * FROM earnings_consensus WHERE symbol = ANY($1) AND report_date = ANY($2::date[])`, [[...new Set(listed.map((r) => r.symbol))], [...new Set(listed.map((r) => r.reportDate))]]) : []).map((r) => [`${r.symbol}|${day(r.report_date)}`, r]));
  const key = (r: { symbol: string; reportDate: string }) => `${r.symbol}|${r.reportDate}`;
  const capOf = (r: EarningsReport) => num(frozen.get(key(r))?.market_cap) ?? r.marketCap;
  const reports = passReports(pass, today, prev, listed, capOf).sort((a, b) => (capOf(b) ?? 0) - (capOf(a) ?? 0));
  if (!reports.length) return "earnings reactions: no reports in this pass";
  const reportBy = new Map(reports.map((r) => [key(r), r]));
  const load = async () => new Map((await q(`SELECT * FROM earnings_reactions WHERE symbol = ANY($1) AND report_date = ANY($2::date[])`, [reports.map((r) => r.symbol), [...new Set(reports.map((r) => r.reportDate))]])).map(toRow).map((r) => [key(r), r]));
  let have = await load();

  // 1. Measure: reports never measured, and open rows from an earlier pass or measured a while ago.
  const canMeasure = pass === "evening" || et.minutes <= REACT.morning.measureUntil;
  const stale = (r: ReactionRow) => OPEN.includes(r.outcome) && (r.pass !== pass || r.passDate !== today || deps.now.getTime() - Date.parse(r.measuredAt) > REACT.remeasureMin * 60_000);
  const due = canMeasure ? reports.filter((r) => { const h = have.get(key(r)); return !h || stale(h); }).slice(0, REACT.measurePerCall) : [];
  let measured = 0;
  if (due.length) {
    const daily = await data.getDailyBars([...new Set(due.map((r) => r.symbol))], addDays(today, -12), today, { feed: "sip", adjustment: "raw" });
    await pool(due, 4, async (r) => {
      if (Date.now() > deadline - 90_000) return;
      const base = baseSession(r.reportDate, r.timing, sessions);
      let x: Reaction | null = null;
      if (base) {
        const close = sessionRows.find((s) => s.date === base)?.close ?? "16:00";
        const minute = await data.getMinuteBars!(r.symbol, new Date(etToIso(base, close)), deps.now, "sip").catch(() => [] as MinuteBar[]);
        x = reactionOf(r.symbol, daily, minute, base);
      }
      const outcome = !x ? "no price" : Math.abs(x.pct) >= REACT.minMovePct ? "moved" : "small move";
      await q(`INSERT INTO earnings_reactions (symbol, report_date, timing, pass, pass_date, market_cap, base_date, base_close, price, price_at, reaction_pct, measured_at, outcome)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now(), $12)
        ON CONFLICT (symbol, report_date) DO UPDATE SET timing = excluded.timing, pass = excluded.pass, pass_date = excluded.pass_date, market_cap = excluded.market_cap, base_date = excluded.base_date, base_close = excluded.base_close, price = excluded.price, price_at = excluded.price_at, reaction_pct = excluded.reaction_pct, measured_at = now(), outcome = excluded.outcome
        WHERE earnings_reactions.outcome = ANY($13)`,
        [r.symbol, r.reportDate, r.timing, pass, today, capOf(r), base, x?.baseClose ?? null, x?.price ?? null, x?.at ?? null, x?.pct ?? null, outcome, OPEN]);
      measured++;
    });
    have = await load();
  }

  // 2. Research every move of this pass that is large enough, largest first.
  const mine = [...have.values()].filter((r) => r.pass === pass && r.passDate === today);
  const used = mine.filter((r) => !OPEN.includes(r.outcome)).length;
  const picked = pickReactions(mine.filter((r) => r.outcome === "moved" && r.reactionPct !== null).map((r) => ({ ...r, pct: r.reactionPct! })), Infinity);
  const out: string[] = [];
  if (picked.length) {
    const { researchCandidate } = await import("./research");
    for (const row of picked) {
      if (Date.now() > deadline - 75_000) break;
      const rep = reportBy.get(key(row));
      if (!rep || !row.baseDate || row.baseClose === null || row.price === null || !row.priceAt) continue;
      // Claimed first, so two calls never research the same report.
      const claim = await q(`UPDATE earnings_reactions SET outcome = 'researching', at = now() WHERE symbol = $1 AND report_date = $2 AND outcome = 'moved' RETURNING symbol`, [row.symbol, row.reportDate]);
      if (!claim.length) continue;
      // A reading older than REACT.freshMin minutes is taken again, so research and the late rule see the price now.
      if (Date.now() - Date.parse(row.measuredAt) > REACT.freshMin * 60_000) {
        const close = sessionRows.find((s) => s.date === row.baseDate)?.close ?? "16:00";
        const [d1, m1] = await Promise.all([
          data.getDailyBars([row.symbol], addDays(today, -12), today, { feed: "sip", adjustment: "raw" }).catch(() => [] as DailyBar[]),
          data.getMinuteBars!(row.symbol, new Date(etToIso(row.baseDate, close)), new Date(), "sip").catch(() => [] as MinuteBar[]),
        ]);
        const x = reactionOf(row.symbol, d1, m1, row.baseDate);
        if (x) {
          const still = Math.abs(x.pct) >= REACT.minMovePct;
          await q(`UPDATE earnings_reactions SET price = $3, price_at = $4, reaction_pct = $5, measured_at = now(), outcome = $6 WHERE symbol = $1 AND report_date = $2`, [row.symbol, row.reportDate, x.price, x.at, x.pct, still ? "researching" : "small move"]);
          if (!still) { out.push(`${row.symbol} now ${signed(x.pct)}, under ${REACT.minMovePct}%: not researched`); continue; }
          row.price = x.price; row.priceAt = x.at; row.pct = x.pct;
        }
      }
      const snap = frozen.get(key(row));
      const releasedAt = new Date(etToIso(row.baseDate, "16:00"));
      const [pr, news, rev] = await Promise.all([
        pressRelease(row.symbol, row.reportDate, deps.env.SEC_USER_AGENT?.trim(), deps.fetchImpl ?? fetch).catch(() => null),
        data.getNews([row.symbol], releasedAt, deps.now, 25).catch(() => [] as NewsItem[]),
        finnhubRevenueFor(row.symbol, row.reportDate, deps.env, deps.fetchImpl ?? fetch).catch(() => null),
      ]);
      const frozenEps = num(snap?.eps_estimate);
      const session = (() => { const t = toEt(new Date(row.priceAt!)); return t.minutes >= 16 * 60 ? "after-hours" as const : t.minutes < 9 * 60 + 30 ? "pre-market" as const : "regular" as const; })();
      const facts: ReactionFacts = {
        symbol: row.symbol, name: rep.name || row.symbol, reportDate: row.reportDate, timing: rep.timing, quarterEnd: rep.quarterEnd, marketCap: row.marketCap,
        epsActual: rep.epsActual, epsEstimate: frozenEps ?? rep.epsEstimate, estimateFrozen: frozenEps !== null, lastYearEps: num(snap?.last_year_eps) ?? rep.lastYearEps,
        revenueActual: rev?.revenueActual ?? null, revenueEstimate: num(snap?.revenue_estimate) ?? rev?.revenueEstimate ?? null,
        guidance: guidanceFromText(pr?.text ?? null), pressUrl: pr?.url ?? null,
        reaction: { baseDate: row.baseDate, baseClose: row.baseClose, price: row.price, at: row.priceAt, pct: row.pct, session },
        headlines: [...news].sort((a, b) => a.ts.localeCompare(b.ts)).map((n) => ({ at: n.ts, headline: n.headline })),
      };
      const term = `earnings reaction: ${row.symbol} ${signed(row.pct)} after its ${row.reportDate} report`.slice(0, 80);
      const res = await researchCandidate({ origin: "scout", term, kindHint: null, tickersHint: [row.symbol], observation: null, context: reactionContext(facts), source: { label: "Earnings reactions", url: "/earnings#reactions" }, reactionPct: row.pct }, { ...deps, now: new Date(), startBy: deadline - 60_000, finishBy: deadline })
        .catch((e) => ({ outcome: "error" as const, reason: e instanceof Error ? e.message : String(e) }));
      const cardId = res.outcome === "card" ? (res as { card: { id: number } }).card.id : null;
      const outcome = res.outcome === "card" ? `card: ${(res as { card: { status: string } }).card.status}` : res.outcome === "capped" ? "queued" : res.outcome;
      const reason = "reason" in res ? String(res.reason).slice(0, 300) : null;
      await q(`UPDATE earnings_reactions SET outcome = $3, card_id = $4, reason = $5, at = now() WHERE symbol = $1 AND report_date = $2`, [row.symbol, row.reportDate, outcome, cardId, reason]);
      out.push(`${row.symbol} ${signed(row.pct)} ${cardId ? `card #${cardId}` : `${outcome}${reason ? ` (${reason.slice(0, 80)})` : ""}`}`);
    }
  }
  const moved = mine.filter((r) => r.outcome === "moved").length - out.length;
  if (!measured && !out.length) return `earnings reactions: nothing to do (${pass} pass, ${reports.length} reports, ${used} researched, ${Math.max(0, moved)} moved and waiting)`;
  return `earnings reactions: ${pass} pass, ${reports.length} reports, measured ${measured}; researched ${out.join(", ") || "none this call"}; ${Math.max(0, moved)} moved and waiting for research`;
}
