import { KIND_ABOUT, KIND_LABEL, SCOUT, type Kind } from "@/config/scout";
import { CardChip, splitBySymbol } from "@/components/CardChips";
import CardSignals from "@/components/CardSignals";
import CardNews from "@/components/CardNews";
import CardFundamentals from "@/components/CardFundamentals";
import { gateReason } from "@/lib/scout/gate-reason";
import { sizeTagOf } from "@/lib/scout/card";
import CardInvestigate from "@/components/CardInvestigate";
import CompanyLogo from "@/components/CompanyLogo";
import RecheckLine from "@/components/RecheckLine";
import { cardInvestigationText } from "@/lib/scout/card-investigate";
import Direction from "@/components/Direction";
import CardAsk from "@/components/CardAsk";
import CardCollapse from "@/components/CardCollapse";
import CapShort from "@/components/CapShort";
import CompanyAbout from "@/components/CompanyAbout";
import CardPdfLink from "@/components/CardPdfLink";
import StockChart from "@/components/StockChart";
import FavoriteStar from "@/components/FavoriteStar";
import Ticker from "@/components/Ticker";
import { chartUrl, tvSymbol } from "@/config/links";
import { cache, Suspense } from "react";
import Feedback from "@/components/Feedback";
import { after } from "next/server";
import { marketDataFromEnv } from "@/lib/alpaca";
import { quote, sessionLabel } from "@/lib/market/quotes";
import { hasDatabase } from "@/lib/db";
import { correctedTickers, namesMatch, notCommon } from "@/lib/scout/identity";
import * as store from "@/lib/scout/store";
import type { Feedback as FeedbackRow, StoredCard, StoredReview, Track } from "@/lib/scout/store";
import { addDays, daysBetween, fmtEtAgo, toEt, dayAgo } from "@/lib/time";
import { paperResult, vsSpy } from "@/lib/scout/paper-result";
import { CAUSES as LOSS_CAUSES } from "@/lib/scout/loss-review";
import { MISSED_CAUSES } from "@/lib/scout/missed-review";
import { scoreTone } from "@/lib/scout/score-tone";
import { thesisFor } from "@/lib/scout/thesis";

// One read per page render, shared by every card on it.
const recentBriefs = cache(() => store.cardBriefsSince(60).catch(() => [] as store.CardBrief[]));
// The stars of whoever is signed in (each login has its own Favorites).
const favoriteIds = cache(() => import("@/lib/who").then(({ currentWho }) => currentWho()).then((who) => store.favorites(who)).then((f) => new Set(f.map((x) => x.cardId))).catch(() => new Set<number>()));
/** Open calls and the industries on file, once per page, for the "opposite call on a peer" note. */
const openCallsNow = cache(() => store.allTracks().then(async (t) => (await import("@/lib/scout/conflicts")).openCalls(t)).catch(() => []));
const industriesNow = cache(() => import("@/lib/scout/peers").then(({ industries }) => industries()).catch(() => ({})));
const allTheses = cache(() => import("@/lib/scout/thesis").then(({ cardTheses }) => cardTheses()).catch(() => new Map<number, string>()));

const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) + ` (${dayAgo(d)})`;

const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}%`);

/** One thesis card, fully laid out. Server component; actions are passed in. */
const VERDICT: Record<string, [string, string]> = { played_out: ["✓ played out", "pos"], did_not: ["✗ did not play out", "neg"], mixed: ["~ mixed", "warn"], too_early: ["… too early to tell", "muted"] };

export default async function CardView({ c, track, actions, feedback, opposing, review, startOpen }: { c: StoredCard; track?: Track | null; actions?: React.ReactNode; feedback?: FeedbackRow | null; opposing?: number[]; review?: StoredReview | null; /** The card's own page: it opens whole, whatever was folded on the lists. */ startOpen?: boolean }) {
  const k = c.card;
  // The card's own reads (reviews, fact check, filings, earnings dates) depend only on the card, so they all start now and
  // run side by side; each is awaited further down where it is used. One after another they were most of the wait.
  const srcP = store.cardSource(c.id).catch(() => null);
  const filingP = hasDatabase() ? import("@/lib/scout/filing-watch").then(({ latestFilingWatch }) => latestFilingWatch([c.primaryTicker])).then((m) => m.get(c.primaryTicker) ?? null).catch(() => null) : null;
  // What went wrong, when the stock went 10% or more against the card (lib/scout/loss-review.ts).
  const lossReviewP = hasDatabase() ? import("@/lib/db").then(({ query }) => query(`SELECT cause, knowable, paragraph, missed, lesson, worst_pct, worst_date::text AS worst_date, at FROM loss_reviews WHERE card_id = $1 ORDER BY prompt_version DESC LIMIT 1`, [c.id])).then((r) => r[0] ?? null).catch(() => null) : null;
  // What the card left on the table, when the stock went on to give far more than the closed trade made (lib/scout/missed-review.ts).
  const missedReviewP = hasDatabase() ? import("@/lib/db").then(({ query }) => query(`SELECT cause, knowable, paragraph, missed, lesson, exit_pct, best_pct, best_date::text AS best_date, at FROM missed_reviews WHERE card_id = $1 ORDER BY prompt_version DESC LIMIT 1`, [c.id])).then((r) => r[0] ?? null).catch(() => null) : null;
  // The fact check before the card was logged, and whether the scout rewrote it (lib/scout/fact-check.ts).
  const factCheckP = hasDatabase() ? import("@/lib/db").then(({ query }) => query(`SELECT provider, model, errors, draft, rewritten, at FROM fact_checks WHERE card_id = $1`, [c.id])).then((r) => r[0] ?? null).catch(() => null) : null;
  // Another AI's case against the card, and (90 days after entry) whether its facts happened: records, never changes.
  const opinionP = hasDatabase() ? import("@/lib/db").then(({ query }) => Promise.all([
    query(`SELECT provider, model, verdict, confidence, strongest_objection, objections, missing_check, at FROM second_opinions WHERE card_id = $1`, [c.id]).then((r) => r[0] ?? null),
    query(`SELECT verdict, catalyst_happened, invalidation_met, paragraph, at FROM thesis_checks WHERE card_id = $1`, [c.id]).then((r) => r[0] ?? null),
  ])).catch(() => [null, null]) : [null, null];
  // Days from the entry (or the card, before it enters) to the next earnings report after it: stated on every card.
  const earnP = hasDatabase() ? import("@/lib/scout/earnings-gap").then(async ({ reportDatesFor, earningsGap, gapLine, earningsPlay }) => {
    const g = earningsGap((await reportDatesFor([c.primaryTicker])).get(c.primaryTicker) ?? [], toEt(new Date(c.createdAt)).date, track?.deadlineDate ?? null);
    const play = earningsPlay(k.catalyst, g.report);
    // A report after the time limit cannot be the trade's catalyst, whatever the catalyst text says (#955).
    const after = play && g.beforeLimit === false;
    return { g, play, line: `${gapLine(g, false)}${play === null ? "" : after ? " · not an earnings play (the report falls after the time limit)" : play ? " · an earnings play (the report is the catalyst)" : " · not an earnings play"}` };
  }).catch(() => null) : null;
  let info = hasDatabase() ? (await store.symbolInfo([c.primaryTicker]).catch(() => new Map())).get(c.primaryTicker) ?? null : null;
  // Not looked up yet (an older card): look it up now, for at most a few seconds; anything slower finishes after the response.
  if (hasDatabase() && !info) {
    const lookup = import("@/lib/scout/symbols").then(({ refreshSymbolInfo }) => refreshSymbolInfo(marketDataFromEnv(), process.env, [c.primaryTicker], new Date())).catch((err) => console.warn(`card #${c.id} symbol lookup: ${err}`));
    const done = await Promise.race([lookup.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 4000))]);
    if (done) info = (await store.symbolInfo([c.primaryTicker]).catch(() => new Map())).get(c.primaryTicker) ?? null;
    else after(() => lookup);
  }
  const q = await quote(c.primaryTicker);
  // Where the idea came from, in a word or two (YouTube, Discord, News scan, Rumors…).
  const src = await srcP;
  let from = (await import("@/lib/scout/origin-tag")).originLink(c.origin, src?.term, src?.observation, src ? { label: src.sourceLabel, url: src.sourceUrl } : null);
  // Cards sent before the buttons recorded their page: a Dots idea on the same stock and side just before the card.
  if (c.origin === "human" && !src?.sourceLabel && /^(Your note|Your image)$/.test(from.tag)) {
    const dot = await import("@/lib/scout/dots").then(async ({ dotsIdeaFor, recentDotsRuns }) => dotsIdeaFor(await recentDotsRuns(), c.primaryTicker, c.direction, c.createdAt)).catch(() => null);
    if (dot) from = { tag: "Dots", note: `Most likely the Dots idea "${dot.title}" (posted ${fmtEtAgo(dot.postedAt)})`, url: dot.url };
  }
  // "Your note" opens the note itself, on this card.
  const fromUrl = from.tag === "Your note" || from.tag === "Your image" ? `#obs-${c.id}` : from.url;
  // A 5%+ move on the card's stock (today, or after hours / pre-market against the last close): a banner with the most likely reason.
  const ext = q?.extPct !== null && q?.extPct !== undefined && Math.abs(q.extPct) >= 5 ? q.extPct : null;
  const bigMove = ext ?? (q?.changePct !== null && q?.changePct !== undefined && Math.abs(q.changePct) >= 5 && sessionLabel(q) === "today" ? q.changePct : null);
  const moveWhen = ext !== null ? q!.extLabel! : "today";
  // The day's headlines (since 4 AM ET, not just the last 3 hours: the banner is read in the evening too), then an
  // earnings release; failing those, a move in the card's favour is most likely still the card's own story.
  const moveReason = bigMove !== null ? await (async () => {
    const data = marketDataFromEnv();
    if (!data) return null;
    const now = new Date();
    const dayStart = new Date(Math.min(now.getTime() - 3 * 3600_000, Date.parse(`${toEt(now).date}T09:00:00Z`)));
    const news = await data.getNews([c.primaryTicker], dayStart, now, 30).catch(() => []);
    const fast = await import("@/lib/sources/wires").then(({ fastNews }) => fastNews()).catch(() => []);
    return (await import("@/lib/scout/price-watch")).reasonFor({ symbol: c.primaryTicker, pct: bigMove ?? undefined, phase: moveWhen === "pre-market" ? "pre" : moveWhen === "after hours" ? "post" : "regular" }, [...news, ...fast], now, now.getTime() - dayStart.getTime()).catch(() => null);
  })() : null;
  const ownStory = bigMove !== null && !moveReason && (bigMove < 0) === (c.direction === "short") && Date.now() - Date.parse(c.createdAt) < 10 * 86400_000;
  // Where the paper entry will be: the same day's open for a card written before 9:30 AM ET, else the next session's.
  const cardDay = toEt(new Date(c.createdAt)).date;
  const pendingEntryDay = (await import("@/lib/scout/tracking")).beforeOpen(cardDay, c.createdAt) ? cardDay : addDays(cardDay, 1);
  const briefs = hasDatabase() ? await recentBriefs() : [];
  const starred = hasDatabase() ? (await favoriteIds()).has(c.id) : false;
  const thesis = thesisFor(c, k.thesis ? undefined : hasDatabase() ? (await allTheses()).get(c.id) : undefined);
  const otherCards = (sym: string) => briefs.filter((b) => b.id !== c.id && (b.primaryTicker === sym || b.tickers.includes(sym)));
  const filing = await filingP;
  // The paper result so far: the stock against SPY since the entry (open tracks use the live price).
  const spyNow = track?.entryPrice && !track.exitDate ? await quote("SPY").catch(() => null) : null;
  const result = track ? paperResult(track, q?.price ?? null, spyNow?.price ?? null) : null;
  // A card held back by the gates has no paper track: its recorded entry (the next open) and result at its time limit, never scored.
  const heldBack = !track && c.status === "not_promoted" && hasDatabase() ? await (async () => {
    const st = await import("@/lib/scout/store");
    const { entry } = await st.callOf(c.id);
    if (!entry) return null;
    const bars = await st.loadBars([entry.symbol], entry.entryDate, toEt(new Date()).date).catch(() => []);
    return { ...(await import("@/lib/scout/held-back")).heldBackResult(entry, c.timeLimitDays, bars, toEt(new Date()).date), whenWritten: entry.basis.includes("when written") };
  })().catch(() => null) : null;
  // The original item behind the idea (outlet, author, link, publish time), from whichever route brought it in.
  const originSrc = hasDatabase() ? await import("@/lib/scout/store").then((st) => st.cardFile(c.id)).then((f) => f?.origin ?? null).catch(() => null) : null;
  // Every card's own record from its entry, whatever its exits: the best run-up, the worst drawdown and the side rule.
  const excursion = hasDatabase() ? await import("@/lib/scout/store").then((st) => st.callOf(c.id)).then((r) => r.excursion?.x ?? null).catch(() => null) : null;
  const company = k.tickers.find((t) => t.symbol === c.primaryTicker)?.company ?? null;
  // Warn when the symbol trades as something other than the company's stock (a reused ticker).
  const wrong = !!info?.name && (info.tradable === false || !!notCommon(info.name) || (!!company && !namesMatch(company, info.name)));
  // Open calls the other way on companies in the same industry (only while this card's own call is open).
  const peerAgainst = hasDatabase() && track && !track.exitDate ? (await import("@/lib/scout/peers")).peerConflicts(c.primaryTicker, c.direction, (await openCallsNow()).filter((x) => x.cardId !== c.id), await industriesNow()) : [];
  const today = toEt(new Date()).date;
  const nextE = info?.nextEarnings && daysBetween(today, info.nextEarnings) >= -3 ? info.nextEarnings : null;
  const beforeExit = nextE && track && !track.exitDate && nextE <= track.deadlineDate;
  const lossReview = await lossReviewP, missedReview = await missedReviewP, factCheck = await factCheckP;
  const [opinion, thesisCheck] = await opinionP;
  const earn = await earnP;
  return (
    <CardCollapse id={c.id} startOpen={startOpen}>
      <div>
        <div className="inline">
          {hasDatabase() && <FavoriteStar cardId={c.id} initial={starred} />}
          <a className="tag card-number" href={`/cards/${c.id}`} title="Link to this card">#{c.id}</a>
          <span className={`tag ${c.status}`}>{c.status.replace("_", " ")}</span>
          {c.status === "not_promoted" && track && <span className="tag late" title="Not promoted when written because the stock did not trade yet; the paper track started at the next open after it listed (scored with the late cards)">tracked from listing</span>}
          {sizeTagOf(c.gateNotes) === "small_today" && <span className="tag warn" title="The line this card is about is under 10% of the company's revenue today. It was promoted on a measured figure for the line itself (see the gate notes) and is scored as its own group on the Scoreboard." style={{ cursor: "help" }}>small today</span>}
          {sizeTagOf(c.gateNotes) === "whole_company" && <span className="tag" title="The theme is under 10% of the company's revenue today, but the trade is decided by company-wide results (see the gate notes). Scored as its own group on the Scoreboard." style={{ cursor: "help" }}>whole-company trade</span>}
          <span className="tag" title={KIND_ABOUT[c.kind as Kind] ?? "The kind of idea"} style={{ cursor: "help" }}>{KIND_LABEL[c.kind as Kind] ?? c.kind}</span>
          <a className="tag source-tag" href={fromUrl} target={/^https?:/.test(fromUrl) ? "_blank" : undefined} rel="noreferrer" title={`${from.note} · ${c.origin === "human" ? "human-originated" : "found by the scout"} · click to open`}>{from.tag} ↗</a>
          <span className="small muted" title={`card #${c.id} · ${c.model} · version ${c.versionId}`}>{fmtEtAgo(c.createdAt)}</span>
        </div>
        <CardPdfLink cardId={c.id} />
        {gateReason(c.status, c.gateNotes) && <div className="small warn" style={{ marginTop: 4 }}><b>{c.status === "late" ? "Late" : "Not promoted"}:</b> {gateReason(c.status, c.gateNotes)}.</div>}
        {heldBack && <div className="small" style={{ marginTop: 2 }}><span className="muted">Held back, so not scored. If taken {heldBack.whenWritten ? "when written" : "at the next open"} (${heldBack.entryPrice.toFixed(2)} on {heldBack.entryDate}): </span>{heldBack.ret !== null ? <b className={heldBack.ret >= 0 ? "pos" : "neg"}>{pct(heldBack.ret * 100)} {heldBack.closed ? `at its time limit (${heldBack.exitDate})` : `through ${heldBack.exitDate}, time limit ${heldBack.deadlineDate}`}</b> : <span className="muted">no close since entry yet</span>}</div>}
        {track?.invalidatedAt && (
          <div className="invalidated-banner">
            <div className="invalidated-label">✗ INVALIDATED</div>
            <div className="invalidated-note">{(track.invalidatedNote ?? "").replace(/^automatic: /, "") || "Marked by you."}</div>
            <div className="small">{track.invalidatedNote?.startsWith("automatic: ") ? "Found by the scout's invalidation watch" : "Marked by you"} · {fmtEtAgo(track.invalidatedAt)} · {track.exitDate ? `paper trade exited ${track.exitDate}` : "paper trade exits at the next open"}</div>
          </div>
        )}
        {lossReview && (
          <div className="loss-review">
            <div className="loss-review-label">What went wrong · {Number(lossReview.worst_pct).toFixed(1)}% against the card at its worst ({String(lossReview.worst_date).slice(0, 10)})</div>
            {result && track?.entryPrice ? <div><b className={result.ret >= 0 ? "pos" : "neg"}>{result.closed ? "Result since" : "Now"}: {pct(result.ret * 100)}</b> <span className="muted">from the ${track.entryPrice.toFixed(2)} entry{result.ret > 0 ? " · the trade has turned in the card's favour since this review" : ""}</span></div> : null}
            <div><b>{LOSS_CAUSES[lossReview.cause as keyof typeof LOSS_CAUSES] ?? lossReview.cause}</b> <span className="muted">· knowable when the card was written: {lossReview.knowable}</span></div>
            <div style={{ marginTop: 4 }}>{lossReview.paragraph}</div>
            <div className="small" style={{ marginTop: 4 }}><b>What the card missed:</b> {lossReview.missed}</div>
            {lossReview.lesson && lossReview.lesson.toLowerCase() !== "none" ? <div className="small"><b>Lesson:</b> {lossReview.lesson}</div> : null}
            <div className="small muted">Written by the scout&apos;s loss review {fmtEtAgo(lossReview.at instanceof Date ? lossReview.at.toISOString() : lossReview.at)}. It changes no card or score; the scout draws its <a href="/signals#lessons">lessons</a> from these reviews.</div>
          </div>
        )}
        {missedReview && (
          <div className="loss-review">
            <div className="loss-review-label">What the card left on the table · closed {pct(Number(missedReview.exit_pct))}, best +{Number(missedReview.best_pct).toFixed(1)}% ({String(missedReview.best_date).slice(0, 10)})</div>
            <div><b>{MISSED_CAUSES[missedReview.cause as keyof typeof MISSED_CAUSES] ?? missedReview.cause}</b> <span className="muted">· knowable when the card was written: {missedReview.knowable}</span></div>
            <div style={{ marginTop: 4 }}>{missedReview.paragraph}</div>
            <div className="small" style={{ marginTop: 4 }}><b>What the card missed:</b> {missedReview.missed}</div>
            {missedReview.lesson && missedReview.lesson.toLowerCase() !== "none" ? <div className="small"><b>Lesson:</b> {missedReview.lesson}</div> : null}
            <div className="small muted">Written by the scout&apos;s missed-move review {fmtEtAgo(missedReview.at instanceof Date ? missedReview.at.toISOString() : missedReview.at)}. It changes no card or score; the scout&apos;s <a href="/signals#lessons">lessons</a> read these too.</div>
          </div>
        )}
        {filing && filing.status !== "ok" && (
          <div className={`filing-banner ${filing.status === "late_vs_usual" ? "" : "severe"}`}>
            <div className="filing-label">⚠ {filing.status === "red_flag" ? "SEC RED FLAG" : filing.status === "past_due" ? "REPORT PAST DUE" : filing.status === "nt_filed" ? "LATE-FILING NOTICE" : "REPORT LATER THAN USUAL"}</div>
            <div>{filing.message}</div>
            <div className="small">Filing watch · checked {fmtEtAgo(filing.checkedAt)}{filing.cik ? <> · <a href={`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${filing.cik}&type=&dateb=&owner=include&count=40`} target="_blank" rel="noreferrer">SEC filings</a></> : null}</div>
          </div>
        )}
        {bigMove !== null && (
          <div className={`move-banner ${(bigMove < 0) === (c.direction === "long") ? "against" : "with"}`}>
            <b>{bigMove < 0 ? "📉" : "📈"} {c.primaryTicker} {bigMove > 0 ? "+" : "−"}{Math.abs(bigMove).toFixed(1)}% {moveWhen}</b>
            <span className="small"> · {(bigMove < 0) === (c.direction === "long") ? `against this ${c.direction}` : `in this ${c.direction}'s favour`}</span>
            <div className="small">{moveReason ? <>Likely reason: {moveReason.url.startsWith("http") ? <a href={moveReason.url} target="_blank" rel="noreferrer">{moveReason.headline}</a> : moveReason.headline} <span className="muted">({moveReason.source})</span></> : ownStory ? <>No new headline today: most likely still this card&apos;s own story, &ldquo;{c.card.title}&rdquo; ({from.tag}, card written {fmtEtAgo(c.createdAt)}).</> : "No headline in the scout's feeds today: the news may be on X, in a short report or a niche outlet."}</div>
          </div>
        )}
        {track?.excluded && <div className="small neg" style={{ marginTop: 6 }}><b>Excluded from scoring: wrong security.</b> {track.excluded}</div>}
        <div style={{ margin: "8px 0 4px" }}><CompanyLogo symbol={c.primaryTicker} name={info?.name ?? company ?? c.primaryTicker} variant="card" /><Direction direction={c.direction} ticker={c.primaryTicker} name={info?.name ?? company ?? (info ? "company name unavailable" : "company name loading — reload in a moment")} warn={wrong} />
          {q ? (
            <span className="quote" title={`Last trade ${q.at ? fmtEtAgo(q.at) : ""} (IEX feed; may differ slightly from the consolidated price). Change vs the previous session's close.`}>
              <b>${q.price.toFixed(q.price < 1 ? 4 : 2)}</b>
              {q.changePct !== null && <span className={q.changePct >= 0 ? "pos" : "neg"}> {pct(q.changePct, 2)} {sessionLabel(q)}</span>}
              {q.extPct !== null && q.extPct !== undefined && <span className={q.extPct >= 0 ? "pos" : "neg"} title={`Last trade ${q.extLabel} (thin trading on IEX), against the last regular close`}> · {pct(q.extPct, 2)} {q.extLabel}</span>}
            </span>
          ) : null}
          {hasDatabase() && <Suspense fallback={null}><CapShort symbol={c.primaryTicker} price={q?.price ?? null} /></Suspense>}
          {c.direction === "short" && q && (q.price < SCOUT.minShortPrice || (q.changePct ?? 0) >= 15) ? (
            <span className="tag not_promoted wrap" style={{ marginLeft: 8 }} title="Cheap or fast-rising stocks are often hard and costly to borrow and can squeeze far past a stop; losses on a short are open-ended.">
              ⚠ dangerous to short: {q.price < SCOUT.minShortPrice ? `under $${SCOUT.minShortPrice}` : `up ${q.changePct}% ${sessionLabel(q)}`}; defined-risk puts or no trade
            </span>
          ) : null}
          {peerAgainst.length > 0 && <span className="tag warn wrap" style={{ marginLeft: 8 }} title="Companies in the same industry mostly rise and fall together. Held at once, opposite calls on two of them largely cancel into 'this one beats that one'.">⚠ opposite call on a peer ({peerAgainst[0].label || "same industry"}): {peerAgainst.slice(0, 5).map((p) => <a key={p.cardId} href={`/cards/${p.cardId}`}>#{p.cardId} {p.direction} {p.symbol} </a>)}</span>}
          {opposing?.length ?<span className="tag warn wrap" style={{ marginLeft: 8 }}>⚠ opposite call on {c.primaryTicker}: {opposing.map((id) => <a key={id} href={`/cards/${id}`}>#{id} </a>)}</span> : null}</div>
        <div className="small secondary">
          {nextE ? <>Next earnings <b>about {fmtDay(nextE)}</b> <span className="muted">({info!.nextBasis})</span></>
            : info?.lastEarnings ? <>Next earnings: not enough history to estimate <span className="muted">(last release {fmtDay(info.lastEarnings)})</span></>
            : info ? <>Next earnings: unknown <span className="muted">(no earnings releases on file at the SEC — a fund, an ADR or a new listing)</span></>
            : <>Next earnings: loading — reload in a moment</>}
          {beforeExit ? <span className="tag warn wrap" style={{ marginLeft: 6 }}>before this card&apos;s exit ({fmtDay(track!.deadlineDate)})</span> : null}
        </div>
        {earn ? <div className="small" style={{ marginTop: 2 }}><span className={earn.g.days !== null && earn.g.days <= 7 && earn.play === false ? "tag warn wrap" : "secondary"} title="Calendar days from the card being written to the stock's next earnings report. Entering before a report is allowed; it is stated (with whether the report is the card's catalyst) so trades caught by a report they did not plan for can be told apart.">{earn.line}</span></div> : null}
        {/* No headline here: it nearly always repeated the thesis just below (the title still names the card in lists and links). */}
        {hasDatabase() && <Suspense fallback={null}><CompanyAbout symbol={c.primaryTicker} sector={c.sector} /></Suspense>}
        <div className={`card-thesis card-thesis-${c.direction}`}><span className="card-thesis-label">{c.direction === "long" ? "▲" : "▼"} Thesis</span> {thesis}</div>
        {/* A card logged before corrected symbols were also rewritten in its text: the text is kept as written, with the correction said beside it. */}
        {correctedTickers(c.gateNotes).filter((x) => new RegExp(`(?<![A-Za-z0-9])${x.from.replace(/[.]/g, "\\.")}(?![A-Za-z0-9])`).test(thesis)).map((x) => <div key={x.from} className="small warn"><b>Correction:</b> the thesis says {x.from}; the company trades as {x.to}, which is the stock this card tracks.</div>)}
        {/* Every score as a percentage (the 0-10 ratings x 10); tap the row for what they mean. "lateness" is shown as "early" (100% = nobody is talking about it yet). */}
        <details className="scores-details">
          <summary className="scores">
            <span title="How far ahead of consensus">novelty <b className={scoreTone(Math.round(k.scores.novelty * 10))}>{Math.round(k.scores.novelty * 10)}%</b></span><span title="How much it moves the company's numbers">materiality <b className={scoreTone(Math.round(k.scores.materiality * 10))}>{Math.round(k.scores.materiality * 10)}%</b></span><span title="How many independent sources back it">evidence <b className={scoreTone(Math.round(k.scores.breadth_of_evidence * 10))}>{Math.round(k.scores.breadth_of_evidence * 10)}%</b></span>
            <span title="How early: 100% = nobody is talking about it yet, 0% = everyone is">early <b className={scoreTone(Math.round(k.scores.lateness * 10))}>{Math.round(k.scores.lateness * 10)}%</b></span><span title="The AI's stated chance the trade beats the S&P 500 over the time limit">confidence <b className={scoreTone(k.confidence)}>{k.confidence}%</b></span><span title="novelty x materiality, used to order cards">rank <b className={scoreTone(Math.round(c.rankScore), "rank")}>{Math.round(c.rankScore)}%</b></span>
          </summary>
          <ul className="small secondary" style={{ margin: "4px 0 8px", paddingLeft: 18 }}>
            <li><b>Novelty</b>: how far ahead of what most people already think (100% = hardly anyone has this idea).</li>
            <li><b>Materiality</b>: how much it moves the company&apos;s revenue or profit (100% = changes the whole business).</li>
            <li><b>Evidence</b>: how many independent sources back it up (100% = many, 20% = one or two).</li>
            <li><b>Early</b>: how early the idea is (100% = nobody is talking about it yet, 0% = everyone is). Measured separately below under Lateness.</li>
            <li><b>Confidence</b>: the AI&apos;s stated chance that the trade beats the S&amp;P 500 within the card&apos;s time limit. The Scoreboard checks whether these chances come true (calibration).</li>
            <li><b>Rank</b>: novelty × materiality, used to sort cards. It ignores confidence and evidence.</li>
            <li>Novelty, materiality, evidence and early are the AI&apos;s own ratings when it writes the card, not measurements.</li>
            <li>Colours: <b className="pos">green</b> 70% and up, <b className="warn">amber</b> 50 to 69%, <b className="neg">red</b> under 50% (for rank: 50% and up, 30 to 49%, under 30%). Higher is better for every score; the Ideas page&apos;s filters split the top band further (70 to 79%, 80 to 89%, 90% and up).</li>
          </ul>
        </details>
      </div>
      <dl>
        <dt id={`obs-${c.id}`}>Observation <span className="muted small">({from.note})</span></dt><dd>{k.observation}</dd>
        <dt>Why not priced</dt><dd>{k.why_not_priced}</dd>
        <dt>Tickers</dt>
        <dd>{k.tickers.map((t, i) => <div key={t.symbol}><b><Ticker symbol={t.symbol} className={c.direction === "long" ? "pos" : "neg"}>{c.direction === "long" ? "▲" : "▼"} {t.symbol}</Ticker></b> {i === 0 ? <span className="tag">tracked on paper</span> : null}
          {(() => {
            // Cards written about this stock first; cards that only name it as a related stock are marked as such.
            const { direct, related } = splitBySymbol(otherCards(t.symbol.toUpperCase()), t.symbol);
            const day = (b: { createdAt: string }) => fmtDay(toEt(new Date(b.createdAt)).date).replace(/, \d{4}$/, "");
            return [...direct.map((b) => <CardChip key={b.id} c={b} label={day(b)} />), ...related.map((b) => <CardChip key={b.id} c={b} related label={day(b)} />)].slice(0, 6);
          })()} <span className="small muted">({t.sector.replace("_", " ")}{t.revenue_share_pct === null ? ", share unknown" : `, ${t.revenue_share_pct}% of revenue${t.share_is_estimate ? " (estimate)" : ""}`})</span> — {t.why}</div>)}</dd>
        <dt>Lateness</dt>
        <dd className={k.lateness.already_obvious ? "warn" : ""}>{pct(k.lateness.stock_move_30d_pct)} over 30 days, {pct(k.lateness.stock_move_90d_pct)} over 90 days, {k.lateness.news_stories_30d} mainstream stories in 30 days{k.lateness.already_obvious ? " — already obvious" : ""}</dd>
        <CardSignals cardId={c.id} symbol={c.primaryTicker} />
        <dt>Catalyst</dt><dd>{k.catalyst.what} <span className="muted">({k.catalyst.date})</span></dd>
        <dt>Invalidation</dt><dd>{k.invalidation}</dd>
        <dt>Time limit</dt><dd>{k.time_limit_days} days</dd>
        {k.expression && <><dt>How to trade it</dt><dd>{k.expression} <span className="small muted">(timing note, not a recommendation; tracked in shares)</span></dd></>}
        {k.must_go_right && k.must_go_right.length > 0 && <><dt>Must go right</dt><dd>{k.must_go_right.length} thing{k.must_go_right.length === 1 ? "" : "s"}: {k.must_go_right.join("; ")}</dd></>}
        {k.unknowns.length > 0 && <><dt>Unknowns</dt><dd>{k.unknowns.join("; ")}</dd></>}
        {factCheck && (factCheck.errors as unknown[]).length > 0 && (() => {
          const errs = factCheck.errors as Array<{ quote: string; kind: string; problem: string; facts_say: string }>;
          const draft = factCheck.draft as { direction?: string; confidence?: number; title?: string } | null;
          return (
            <><dt>Fact check</dt><dd>
              <div className="small muted">Before logging · {errs.length} {errs.length === 1 ? "point" : "points"} · {String(factCheck.model)}</div>
              <ol className="small" style={{ margin: "4px 0", paddingLeft: 18 }}>
                {errs.map((e, i) => <li key={i}><b>&ldquo;{e.quote}&rdquo;</b>: {e.problem} <span className="muted">The facts said: {e.facts_say}</span></li>)}
              </ol>
              <div className="small">{factCheck.rewritten ? <>The scout checked each point and rewrote the card{draft ? <> (draft: {String(draft.direction ?? "").toUpperCase()}, confidence {draft.confidence ?? "n/a"}{draft.title && draft.title !== c.card.title ? <>, &ldquo;{draft.title}&rdquo;</> : null})</> : null}. Points it kept are answered under Unknowns (&ldquo;Fact check: …&rdquo;).</> : errs.some((e) => e.kind !== "unsupported") ? "The rewrite failed, so this is the draft card." : "None of these is a factual error (the facts say nothing on them), so the card was not rewritten."}</div>
            </dd></>
          );
        })()}
        {opinion && <><dt>Second opinion</dt><dd><b className={opinion.verdict === "holds" ? "pos" : opinion.verdict === "broken" ? "neg" : ""}>{opinion.verdict === "holds" ? "Holds up" : opinion.verdict === "broken" ? "Broken" : "Weak"}</b> <span className="muted">· its odds {Math.round(Number(opinion.confidence))}/100 against the card&apos;s {Math.round(k.confidence)} · {opinion.provider === "claude" ? "Claude" : opinion.provider === "openai" ? "OpenAI" : opinion.provider === "gemini" ? "Gemini" : "Grok"} {opinion.model ?? ""}</span><div>{opinion.strongest_objection}</div>{Array.isArray(opinion.objections) && opinion.objections.length > 0 && <div className="small">Also: {opinion.objections.join("; ")}</div>}{opinion.missing_check && <div className="small"><b>Not checked:</b> {opinion.missing_check}</div>}<div className="small muted">Another AI argued against the card from the facts its writer had. It changes no card or score.</div></dd></>}
        {thesisCheck && <><dt>Did it happen?</dt><dd><b>{thesisCheck.verdict === "right" ? "Thesis right" : thesisCheck.verdict === "partly" ? "Partly right" : thesisCheck.verdict === "wrong" ? "Thesis wrong" : "Unclear"}</b> <span className="muted">· catalyst: {thesisCheck.catalyst_happened} · invalidation met: {thesisCheck.invalidation_met} (90 days after entry, judged from the news without the price)</span><div>{thesisCheck.paragraph}</div></dd></>}
        {c.gateNotes.length > 0 && <><dt>Gate notes</dt><dd className="small secondary">{c.gateNotes.join(" · ")}</dd></>}
        {track && <><dt>Paper track</dt><dd className="small">
          {track?.borrow && c.direction === "short" && <div className={`small ${track.borrow === "easy" ? "muted" : "warn"}`} title="The broker's reading on the day the paper short was entered. A paper short ignores borrow; a real one may cost a fee or not be possible.">{track.borrow === "easy" ? "Easy to borrow when entered." : track.borrow === "hard" ? "Hard to borrow when entered: a real short would pay a fee, or might not be filled." : "Not shortable when entered: this short could not have been placed for real."}</div>}
          {track?.corrections && <div className="small warn"><b>Correction:</b> {track.corrections}</div>}
          {track?.priceCheck && <div className="small warn" title="Left out of the Scoreboard's points until the price passes the check."><b>Price unverified:</b> {track.priceCheck}.</div>}
          {!track?.priceCheck && track && !track.exitDate && result && q?.changePct != null && Math.abs(q.changePct) > 40 && <div className="small muted" title="A move this large is checked against the whole market's prices and for a split before it counts."><b>Price unverified:</b> the stock shows a {pct(q.changePct)} move today; the result below waits for the price check.</div>}
          {result && <div className={`paper-result ${result.ret >= 0 ? "pos" : "neg"}`}><b>{result.closed ? "Result" : "So far"}: {pct(result.ret * 100)}</b>{result.spy !== null && <span className="muted"> · SPY {pct(result.spy * 100)} · </span>}{result.spy !== null && <b className={vsSpy(c.direction, result)! >= 0 ? "pos" : "neg"}>{pct(vsSpy(c.direction, result)! * 100)} vs SPY</b>}<span className="muted"> · {c.direction === "short" ? "short" : "long"}, {result.days} day{result.days === 1 ? "" : "s"}{result.closed ? "" : " (live price)"}</span></div>}
          {trackLine(track)}</dd></>}
        {originSrc && <><dt>Original source</dt><dd className="small">{[originSrc.outlet, originSrc.author].filter(Boolean).join(" · ") || "a link"}{originSrc.publishedAt ? <span className="muted"> · published {originSrc.publishedAt.slice(0, 16).replace("T", " ")}</span> : null}{originSrc.url ? <> · <a href={originSrc.url} target="_blank" rel="noreferrer">{originSrc.url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 70)}</a></> : null}</dd></>}
        {excursion && <><dt>Since entry</dt><dd className="small">
          <span title="The best and worst the call has been on any day since its entry (intraday highs and lows), whatever its exits did">Best run-up <b className="pos">{pct(excursion.maxGainPct)}</b> ({excursion.maxGainDate}) · worst drawdown <b className="neg">{pct(excursion.maxLossPct)}</b> ({excursion.maxLossDate})</span>
          {excursion.sidePct !== undefined && <div title="The side rule, kept beside the scored result: a long is held with no stop, target or catalyst exit; a short is covered at a 10% profit, at the open when it gaps past it">Side rule ({c.direction === "long" ? "held, no exits" : "short covered at 10% profit"}): <b className={excursion.sidePct >= 0 ? "pos" : "neg"}>{pct(excursion.sidePct)}</b> {excursion.sideDate ? <span className="muted">covered {excursion.sideDate}{excursion.sideGap ? ` at a gap open ($${excursion.sideFill?.toFixed(2)})` : ""}</span> : <span className="muted">open, through {excursion.throughDate}</span>}</div>}
        </dd></>}
        {review && <><dt>After the catalyst</dt><dd className="small"><b className={VERDICT[review.verdict]?.[1] ?? ""}>{VERDICT[review.verdict]?.[0] ?? review.verdict}</b> <span className="muted">({fmtEtAgo(review.createdAt)}{review.moveSinceEntryPct !== null ? `; trade ${review.moveSinceEntryPct >= 0 ? "+" : ""}${review.moveSinceEntryPct}% since entry` : ""})</span> — {review.summary}{review.evidence.length ? <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>{review.evidence.map((e, i) => <li key={i} className="muted">{e.date} [{e.source}] {e.headline}</li>)}</ul> : null}</dd></>}
      </dl>
      <div>
        <h3>Evidence</h3>
        <ul className="evidence">{k.evidence.map((e, i) => <li key={i}><span className="src">{e.source}</span>{e.metric}: {e.value} <span className="muted">({e.change_vs_12m} vs 12m, as of {e.as_of})</span></li>)}</ul>
      </div>
      <CardNews symbols={[...new Set([c.primaryTicker, ...k.tickers.map((t) => t.symbol)])].slice(0, 3)} since={c.createdAt} />
      <CardFundamentals symbol={c.primaryTicker} />
      <div className="card-chart">
        <div className="small muted card-chart-head"><span>{c.primaryTicker} · chart</span><a href={chartUrl(c.primaryTicker)} target="_blank" rel="noreferrer">Open full chart →</a></div>
        <StockChart card symbol={c.primaryTicker} tvSymbol={tvSymbol(c.primaryTicker, info?.exchange)} entry={track?.entryDate && track.entryPrice ? { date: track.entryDate, price: track.entryPrice, direction: track.direction, exitDate: track.exitDate, exitPrice: track.exitPrice, exitReason: track.exitReason, label: "scout entry", cardId: c.id } : heldBack ? { date: heldBack.entryDate, price: heldBack.entryPrice, direction: c.direction, ...(heldBack.closed ? { exitDate: heldBack.exitDate, exitPrice: heldBack.exitPrice, exitReason: "time_limit" } : { exitBy: heldBack.deadlineDate }), label: "held back: entry if taken (not scored)", cardId: c.id } : { date: pendingEntryDay, price: null, direction: c.direction, label: "entry at the next open", cardId: c.id }} />
      </div>
      <div className="actions">{actions}<CardInvestigate text={cardInvestigationText({ id: c.id, title: k.title, ticker: c.primaryTicker, company: info?.name ?? company, direction: c.direction, thesis, observation: k.observation, whyNotPriced: k.why_not_priced, unknowns: k.unknowns })} /><CardAsk cardId={c.id} symbol={c.primaryTicker} tickers={k.tickers.map((t) => t.symbol)} /></div>
      <Suspense fallback={null}><RecheckLine cardId={c.id} /></Suspense>
      <Feedback target={`card:${c.id}`} initial={feedback ? { vote: feedback.vote, note: feedback.note } : null} />
    </CardCollapse>
  );
}

function trackLine(t: Track): string {
  if (!t.entryDate) return `entry pending: next open after ${t.cardDate}; exit by ${t.deadlineDate}`;
  const entry = `entered ${t.entryDate} at ${t.entryPrice?.toFixed(2)}`;
  if (t.exitDate) return `${entry}; exited ${t.exitDate} at ${t.exitPrice?.toFixed(2)} (${t.exitReason}); worst drawdown ${pct(t.maxDrawdownPct)}`;
  return `${entry}; open, exit by ${t.deadlineDate}; worst drawdown so far ${pct(t.maxDrawdownPct)}${t.tappedAt ? "; sent to the Swing ideas log" : ""}`;
}
