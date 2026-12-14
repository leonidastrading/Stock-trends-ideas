/**
 * Management-doubt desk (13 Dec 2026, at Vadim's instruction): a short when the market has reason to doubt the
 * people running the company. Paper only, like every card.
 *
 * When: an unplanned chief executive or finance chief exit (effective immediately, no successor named, "for cause",
 * poached by a rival, an interim named); management badly mishandling a scandal or crisis (misconduct, safety or
 * abuse cases, a lawsuit by a senior executive); or a founder-CEO committing to large, cash-burning bets the market
 * questions. Not: a planned retirement with a named successor, a routine board change, insider buying or selling.
 *
 * Before a card: no pending or reported takeover bid, the stock not already down more than 40% in one day on the
 * news, and no open card on the same stock and side from any player (else no card). Price at least $5, at least
 * 100,000 shares to borrow and a borrow fee of 10% a year or less (Schwab's quote), else the card is "watch only"
 * (logged, not promoted, not tracked). The card is a short with a 60-day time limit, its reason in one sentence that
 * quotes the filing or article word for word, graded unplanned exit, scandal handling, poached, founder bet or other.
 * "No trade" is an answer: thin evidence makes no card. Every card's term starts "mgmt-doubt:" and its first note
 * "mgmt-doubt", so they can be pulled into a report of their own.
 */
import type { MarketData, NewsItem } from "../alpaca";
import type { Signal } from "../sources/types";
import { addDays, toEt } from "../time";
import { isTakeoverCard } from "./deal-filter";
import { filingText, itemsOf, topOfficerLeaving } from "./primary";
import { researchCandidate, type ResearchDeps } from "./research";
import * as store from "./store";

import { MGMT_DOUBT, MGMT_GRADES, MGMT_TAG, type MgmtGrade } from "./mgmt-doubt-rules";
export { MGMT_DOUBT, MGMT_DOUBT_PROMPT, MGMT_DOUBT_SCHEMA, MGMT_GRADES, MGMT_TAG } from "./mgmt-doubt-rules";

const TOP = String.raw`\b(?:ceo|cfo|chief executive|chief financial|finance chief|founder|co-founder|chairman)\b`;
const EXIT = String.raw`\b(?:resign\w*|steps? down|stepping down|stepped down|ousted?|oust\w*|fired|firing|terminat\w*|departs?|departure|depart\w*|exits?|exiting|leaves|leaving|abrupt\w*|effective immediately|for cause|interim|poach\w*|joins|to join|hired away|replaced|removed|sacked|quits?)\b`;
const SCANDAL = String.raw`\b(?:misconduct|harass\w*|abuse\w*|safety|whistle-?blower|sues|sued|suing|lawsuit|probe|investigation|scandal|crisis|cover-?up|inappropriate|relationship|accus\w*|allegation\w*)\b`;
const BET = String.raw`\b(?:bet|bets|spend\w*|capex|capital spending|burn\w*|doubles? down|all-in|moonshot|billions?)\b`;
const MGMT_WORDS = String.raw`\b(?:ceo|cfo|chief executive|executive|executives|management|founder|board|chairman)\b`;

/** Pure: does a headline look like management news worth a read (the AI decides; this only keeps the bill down)? */
export function mgmtHeadline(text: string): boolean {
  const t = text.toLowerCase();
  const top = new RegExp(TOP).test(t);
  if (top && new RegExp(EXIT).test(t)) return true;
  if (new RegExp(MGMT_WORDS).test(t) && new RegExp(SCANDAL).test(t)) return true;
  return /\bfounder\b/.test(t) && new RegExp(BET).test(t);
}

/** Pure: the biggest one-day fall (%) among closes in date order, the last price counted against the last close. */
export function worstDayPct(closes: number[]): number {
  let worst = 0;
  for (let i = 1; i < closes.length; i++) if (closes[i - 1] > 0) worst = Math.min(worst, (closes[i] / closes[i - 1] - 1) * 100);
  return worst;
}

/** Pure: the borrow verdict from Schwab's quote fields (htbQuantity: shares to borrow; htbRate: the fee, % a year, sent negative). */
export function borrowProblem(q: { shortable: boolean | null; htbRate: number | null; borrowFields: Record<string, unknown> } | undefined, cfg = MGMT_DOUBT): string | null {
  if (!q || q.shortable === null) return "no borrow reading from Schwab";
  if (!q.shortable) return "not shortable at Schwab";
  const qty = Number(q.borrowFields.htbQuantity);
  if (!Number.isFinite(qty)) return "Schwab sent no count of shares to borrow";
  if (qty < cfg.minBorrowShares) return `${qty.toLocaleString("en-US")} shares to borrow, under ${cfg.minBorrowShares.toLocaleString("en-US")}`;
  const fee = Math.abs(q.htbRate ?? Number(q.borrowFields.htbRate ?? 0));
  if (fee > cfg.maxBorrowFeePct) return `borrow fee ${fee}% a year, over ${cfg.maxBorrowFeePct}%`;
  return null;
}

export interface MgmtVerdict { verdict: "card" | "no_trade"; grade: MgmtGrade; quote: string; reason: string; skip_reason: string }

const squash = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

/** Pure: the screen's reply, held to its own rule: a card needs a quote found word for word in the text it was given. */
export function parseVerdict(text: string, source: string): MgmtVerdict {
  const v = JSON.parse(text) as MgmtVerdict;
  if (!MGMT_GRADES.includes(v.grade)) v.grade = "other";
  if (v.verdict === "card" && (!v.quote?.trim() || !squash(source).includes(squash(v.quote)))) return { ...v, verdict: "no_trade", skip_reason: "the quote is not in the text, so the reason could not be checked" };
  if (v.verdict === "card" && !v.reason?.trim()) return { ...v, verdict: "no_trade", skip_reason: "no reason given" };
  return v;
}

export interface MgmtLead { symbol: string; what: string; url: string; text: string; ts: string; newsId: number }

/** Pure: the fresh news worth a read: single-company items, a top-officer 8-K (item 5.02), or a management headline. */
export function mgmtLeads(items: NewsItem[], now: Date, cfg = MGMT_DOUBT): NewsItem[] {
  const since = now.getTime() - cfg.lookHours * 3600_000;
  return items
    .filter((n) => n.symbols.length === 1 && /^[A-Z]{1,5}$/.test(n.symbols[0]) && Date.parse(n.ts) >= since)
    .filter((n) => (n.source === "SEC 8-K" ? itemsOf(n).includes("5.02") : mgmtHeadline(`${n.headline} ${n.summary ?? ""}`)))
    .sort((a, b) => b.ts.localeCompare(a.ts));
}

/** The checks that stop a card before any AI is paid: an open card on the stock's short side, a price under the floor, takeover talk, a 40% day. */
export async function hardStops(data: MarketData, symbol: string, now: Date, newsTs: string, cfg = MGMT_DOUBT): Promise<string | null> {
  const open = (await store.allTracks()).find((t) => t.symbol === symbol && t.direction === "short" && !t.exitDate && !t.excluded);
  if (open) return `an open card already shorts ${symbol} (#${open.cardId})`;
  const px = data.getSnapshots ? (await data.getSnapshots([symbol]).catch(() => ({})) as Record<string, { price: number }>)[symbol]?.price : undefined;
  if (px && px < cfg.minPrice) return `$${px.toFixed(2)}, under $${cfg.minPrice}`;
  const news = await data.getNews([symbol], new Date(now.getTime() - cfg.takeoverLookDays * 86400_000), now, 200).catch(() => [] as NewsItem[]);
  const bid = news.find((n) => isTakeoverCard(n.headline));
  if (bid) return `takeover talk: "${bid.headline.slice(0, 120)}"`;
  const day = toEt(new Date(newsTs)).date, today = toEt(now).date;
  const bars = await data.getDailyBars([symbol], addDays(day, -7), today).catch(() => []);
  const snap = data.getSnapshots ? (await data.getSnapshots([symbol]).catch(() => ({})) as Record<string, { price: number; sessionDate: string | null }>)[symbol] : undefined;
  const closes = bars.filter((b) => b.symbol === symbol).sort((a, b) => a.date.localeCompare(b.date));
  const from = Math.max(0, closes.findIndex((b) => b.date >= day) - 1);
  const series = closes.slice(from).map((b) => b.c);
  if (snap?.price && snap.sessionDate && snap.sessionDate > (closes.at(-1)?.date ?? "")) series.push(snap.price);
  const worst = worstDayPct(series);
  if (worst < -cfg.maxOneDayDropPct) return `already down ${Math.abs(worst).toFixed(1)}% in one day on the news (limit ${cfg.maxOneDayDropPct}%)`;
  return null;
}

/** Why the card can only be "watch only" (under the price floor, too few shares to borrow, or a fee over 10%), or null. */
export async function watchOnlyReason(data: MarketData, symbol: string, cfg = MGMT_DOUBT): Promise<string | null> {
  const snap = data.getSnapshots ? (await data.getSnapshots([symbol]).catch(() => ({})) as Record<string, { price: number }>)[symbol] : undefined;
  if (!snap?.price) return "no price for the stock";
  if (snap.price < cfg.minPrice) return `$${snap.price.toFixed(2)}, under $${cfg.minPrice}`;
  const { schwabQuotes } = await import("../sources/schwab");
  const q = (await schwabQuotes([symbol]).catch(() => new Map())).get(symbol);
  return borrowProblem(q);
}

/** Pure: what the research step reads for one lead. */
export function mgmtContext(lead: MgmtLead, v: MgmtVerdict): string {
  return [
    `A "management doubt" short in ${lead.symbol} (the management-doubt desk). The desk graded the reason "${v.grade}": ${v.reason}`,
    `Source: ${lead.what} (${lead.url}), ${lead.ts}.`,
    `The text:\n${lead.text.slice(0, 4000)}`,
    `The desk's terms: the card is a short with a 60-day time limit; a long is not this desk's trade. "No trade" is an allowed answer: if the evidence is thin, return an empty evidence array and no card is written. Weigh what could make the doubt fade (a strong successor named soon, a board that acts, a buyback), and what else is moving the stock.`,
  ].join("\n\n");
}

/** One pass: read fresh management news, screen it, and research the ones that qualify. */
export async function runMgmtDoubt(deps: ResearchDeps, cfg = MGMT_DOUBT): Promise<string> {
  const settings = await store.loadSettings();
  if (!settings.enabled) return "management doubt: the scout is switched off in Settings";
  if (!deps.data) return "management doubt: waiting for market data (Alpaca keys)";
  const today = toEt(deps.now).date;
  const done = [...(await store.recentTerms(1))].filter((t) => t.startsWith(`${MGMT_TAG}: `)).length;
  if (done >= cfg.cardsPerDay) return `management doubt: ${done} researched today, the most a day`;
  const items = await deps.data.getNews([], new Date(deps.now.getTime() - cfg.lookHours * 3600_000), deps.now, 1000).catch(() => [] as NewsItem[]);
  const leads = mgmtLeads(items, deps.now, cfg);
  const recent = await store.recentTerms(30);
  const log: string[] = [];
  let reads = 0, cards = 0;
  for (const n of leads) {
    if (reads >= cfg.readsPerRun || cards >= cfg.cardsPerRun || done + cards >= cfg.cardsPerDay) break;
    const sym = n.symbols[0];
    if ([...recent].some((t) => t.startsWith(`${MGMT_TAG}: ${sym.toLowerCase()} `))) continue;
    // Each news item is read once, and a stock at most once a day.
    if (!(await store.tryLock(`mgmt:${n.id}`, 7 * 24 * 60).catch(() => false))) continue;
    if (!(await store.tryLock(`mgmt:${sym}:${today}`, 24 * 60).catch(() => false))) continue;
    const stop = await hardStops(deps.data, sym, deps.now, n.ts, cfg);
    if (stop) { log.push(`${sym}: no card (${stop})`); continue; }
    let text = `${n.headline}\n${n.summary ?? ""}`.trim(), what = `${n.source}: ${n.headline}`;
    if (n.source === "SEC 8-K") {
      const ua = deps.env.SEC_USER_AGENT?.trim();
      const body = ua ? await filingText(n.url, ua, deps.fetchImpl).catch(() => null) : null;
      if (!body || !topOfficerLeaving(body)) { log.push(`${sym}: 8-K 5.02 with no chief executive or finance chief leaving`); continue; }
      text = body; what = "8-K, item 5.02 (an officer change)";
    }
    reads++;
    let v: MgmtVerdict;
    try {
      const reply = await deps.callModel({ model: settings.model, effort: "low", purpose: "mgmt_doubt", user: `Company: ${sym}\nSource: ${what}\nPublished: ${n.ts}\n\nTEXT:\n${text.slice(0, 6000)}\n\nReply with the JSON object.` });
      await store.logLlmCall({ etDate: today, model: settings.model, purpose: "mgmt_doubt", usage: reply.usage, costUsd: reply.costUsd, ok: true });
      v = parseVerdict(reply.text, text);
    } catch (err) {
      await store.logLlmCall({ etDate: today, model: settings.model, purpose: "mgmt_doubt", usage: null, costUsd: null, ok: false }).catch(() => undefined);
      log.push(`${sym}: screen failed (${err instanceof Error ? err.message.slice(0, 80) : err})`);
      continue;
    }
    if (v.verdict !== "card") { log.push(`${sym}: no trade (${v.skip_reason || "does not qualify"})`); continue; }
    const lead: MgmtLead = { symbol: sym, what, url: n.url, text, ts: n.ts, newsId: n.id };
    const watchOnly = await watchOnlyReason(deps.data, sym, cfg);
    const term = `${MGMT_TAG}: ${sym} ${v.grade}`.slice(0, 80);
    const trigger: Signal[] = [{ source: "news", metric: `${MGMT_TAG}:${sym}`, value: 1, baseline: null, changeVs12m: null, asOf: toEt(new Date(n.ts)).date, note: `${what}: "${v.quote.slice(0, 300)}"`, detail: { url: n.url, grade: v.grade } }];
    const note = `${MGMT_TAG}: ${v.grade}: ${v.reason.slice(0, 400)}`;
    const r = await researchCandidate({
      origin: "scout", term, kindHint: "event", tickersHint: [sym], observation: null, trigger, context: mgmtContext(lead, v),
      // Watch only (borrow), not skipped: the research step is not told the side up front.
      proposedDirection: watchOnly ? undefined : "short",
      fixed: { direction: "short", timeLimitDays: cfg.timeLimitDays, notes: [note], watchOnly },
    }, deps);
    cards++;
    log.push(`${sym} (${v.grade}): ${r.outcome === "card" ? `card #${r.card.id}, ${r.card.status}${watchOnly ? ` (watch only: ${watchOnly})` : ""}` : `${r.outcome}${r.reason ? ` (${r.reason.slice(0, 100)})` : ""}`}`);
  }
  return `management doubt: ${leads.length} lead${leads.length === 1 ? "" : "s"} in the last ${cfg.lookHours} hours, ${reads} read, ${cards} researched${log.length ? `; ${log.join("; ").slice(0, 900)}` : ""}`;
}
