/**
 * The research step for one candidate: probe the sources, ask the model for a
 * card, measure lateness, apply the gates, and log the card (with model,
 * version and timestamp) before anything else happens.
 */
import type { Kind } from "@/config/scout";
import { SCOUT, SECTORS, type Sector } from "@/config/scout";
import type { MarketData } from "../alpaca";
import { probeAll, type Signal, type Source, type SourceResult } from "../sources";
import { addDays, toEt } from "../time";
import { applyGates, catalystDate, NoEvidenceError, parseCard, rankScore, type Card } from "./card";
import { measureLateness } from "./lateness";
import type { CallModel } from "./llm";
import { buildUserPrompt } from "./prompt";
import * as store from "./store";
import { versionHash, versionSpec } from "./version";

/** The Anthropic API account has no credit left (every AI call fails until it is topped up). */
export const CREDIT_OUT = /credit balance is too low|insufficient[_ ]credit|billing/i;

/** One phone alert a day while the API credit is empty. */
export async function alertCreditOut(env: NodeJS.ProcessEnv, etDate: string): Promise<void> {
  const { pushConfigured, sendPush } = await import("../notify");
  if (!pushConfigured(env) || !(await store.claimNotification(`credit-out:${etDate}`, "Anthropic API credit empty"))) return;
  await sendPush({ category: "system", title: "Trend scout: Anthropic API credit is empty", message: "Every AI call is failing (research, investigations, Dots…). Ideas wait in the catch-up queue. Add credit at console.anthropic.com → Plans & Billing (this is separate from your Claude Max plan).", tags: ["warning"], priority: 4, click: "https://console.anthropic.com/settings/billing" }, env);
}

export interface ResearchDeps {
  data: MarketData | null;
  sources: Source[];
  callModel: CallModel;
  now: Date;
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  /** A run's time budget (ms since epoch): research that would start after this is queued and done within minutes instead. */
  startBy?: number;
  /** The run's hard stop (ms since epoch): research still going then is put on the catch-up queue, so the run can end inside its 5 minutes. */
  finishBy?: number;
}

export interface ResearchInput {
  origin: "scout" | "human";
  term: string;
  kindHint: Kind | null;
  tickersHint: string[];
  observation: string | null;
  /** Extra context for the model (a story and the trade the story desk proposed). */
  context?: string;
  /** The page the idea was sent from, with a link back ("Dots", "/dots?run=12#dot-121"). */
  source?: { label: string; url?: string | null };
  trigger?: Signal[];
  /** Results already gathered by the scan for this term (skips re-probing). */
  results?: SourceResult[];
  /** The direction the desk proposes, when it proposes one: a short under SCOUT.minShortPrice is skipped before any AI call. */
  proposedDirection?: "long" | "short";
  /** Earnings reaction desk: the stock's move since the close before the report (%), for that desk's lateness rule. */
  reactionPct?: number | null;
  /** Run from the catch-up queue (not queued again when the cap turns it away). */
  queued?: boolean;
  /** Where an imported idea came from, in full (lib/scout/importer.ts ideaSource): put in the prompt so the card credits that source, not Vadim. */
  from?: string;
  /** An imported idea's exact source (inbox file path and sha, uploaded document): stored with the card, never put in the prompt. */
  provenance?: import("./importer").FileProvenance;
  /** The original item behind the idea when it came from a page's "Research it" button (a headline's outlet, link and time). */
  originSource?: import("./importer").OriginSource | null;
  /**
   * A desk's fixed terms (the management-doubt desk): the card must take this side (any other answer is "no trade",
   * no card), runs this many days, carries these notes first, and with `watchOnly` is logged but not promoted.
   */
  fixed?: { direction: "long" | "short"; timeLimitDays: number; notes: string[]; watchOnly?: string | null };
}

/** The latest price of a stock (snapshot, else the last daily close), or null. */
/** How far back "no real trades" looks: a stock with no trade on the whole US market in this many days gets no card. */
export const NO_TRADES_DAYS = 30;
/**
 * Pure: the stock traded once (bars in the year) but not in the last NO_TRADES_DAYS (no bar with volume since `since`),
 * e.g. EFTY, halted since Oct 2025 with its last price repeated. No bars at all is not this: the prices could not be read.
 */
export const noRealTrades = (bars: Array<{ symbol: string; date: string; v: number }>, symbol: string, since: string) => {
  const own = bars.filter((b) => b.symbol === symbol);
  return own.length > 0 && !own.some((b) => b.date >= since && b.v > 0);
};
/** The reason when a stock has had no real trade lately; null when it has, or when the prices could not be read. */
async function notTrading(data: ResearchDeps["data"], symbol: string | undefined, today: string): Promise<string | null> {
  if (!data || !symbol) return null;
  const bars = await data.getDailyBars([symbol], addDays(today, -400), today, { feed: "sip" }).catch(() => null);
  if (!bars || !noRealTrades(bars, symbol, addDays(today, -NO_TRADES_DAYS))) return null;
  return `no real trades: ${symbol} has not traded on any US exchange in the last ${NO_TRADES_DAYS} days (halted or no longer trading), so the card could never be entered: no card`;
}

async function lastPrice(data: ResearchDeps["data"], symbol: string | undefined, today: string): Promise<number | null> {
  if (!data || !symbol) return null;
  const snap = await data.getSnapshots?.([symbol]).catch(() => null);
  if (snap?.[symbol]?.price) return snap[symbol].price;
  const bars = await data.getDailyBars([symbol], addDays(today, -10), today).catch(() => []);
  return bars.filter((b) => b.symbol === symbol).sort((a, b) => a.date.localeCompare(b.date)).at(-1)?.c ?? null;
}

export type ResearchOutcome =
  | { outcome: "card"; card: store.StoredCard; candidate: store.Candidate }
  | { outcome: "rejected" | "error" | "capped"; reason: string; candidate: store.Candidate | null };

export async function currentVersion(settings: store.ScoutSettings): Promise<store.Version> {
  const spec = versionSpec(settings.model, settings.effort);
  const v = await store.ensureVersion(versionHash(spec), settings.model, settings.effort, spec);
  // The freeze (config/freeze.ts): the version in use when it starts is recorded once; later versions are trials.
  await import("./freeze").then(({ ensureFreeze }) => ensureFreeze(v, toEt(new Date()).date)).catch(() => undefined);
  return v;
}

const playerIsStory = (input: { origin: string; term: string }) => input.origin === "scout" && input.term.startsWith("story: ");

/** Record each source's status on the health panel. */
export async function recordHealth(results: SourceResult[]): Promise<void> {
  for (const r of results) await store.saveHealth(r.source, r.status, r.detail ?? null);
}

/** Why an idea was queued instead of researched when its run had no time left. */
export const OUT_OF_TIME = "waiting: this run was out of time; queued, researched within minutes";

/** Why an idea was queued when its research was still going at the run's hard stop. */
export const CUT_OFF = "waiting: this run reached its time limit mid-research; queued, researched again within minutes";

/**
 * Research one idea. With a hard stop (`finishBy`), research still going at that moment is left behind and the idea is
 * queued, so the run that called it ends cleanly instead of being killed at 5 minutes with nothing recorded.
 */
/**
 * An idea that cannot be researched now goes on the catch-up queue. When it is research you asked for, its line on
 * the Research tab stays open as waiting and gets the result when the queue runs it.
 */
async function queueForLater(input: ResearchInput, reason: string): Promise<void> {
  try {
    const { enqueue, queuedResearch, researchKey } = await import("./catchup");
    const id = await enqueue("research", researchKey(input), queuedResearch(input));
    if (id) await import("./research-requests").then(({ holdForQueue }) => holdForQueue(id, reason));
  } catch (err) {
    console.error(`queue failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function researchCandidate(input: ResearchInput, deps: ResearchDeps): Promise<ResearchOutcome> {
  const left = deps.finishBy ? deps.finishBy - Date.now() : Infinity;
  if (!Number.isFinite(left) || input.queued || left <= 0) return researchNow(input, deps);
  const work = researchNow(input, deps);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cut = new Promise<"cut">((resolve) => { timer = setTimeout(() => resolve("cut"), left); });
  const r = await Promise.race([work, cut]);
  clearTimeout(timer);
  if (r !== "cut") return r;
  work.catch(() => undefined);
  console.log(`research cut off at the run's time limit: ${input.term} (${input.tickersHint.join(",") || "no ticker"}); queued`);
  const version = await currentVersion(await store.loadSettings());
  await queueForLater(input, CUT_OFF);
  const candidate = await store.addCandidate({ versionId: version.id, origin: input.origin, term: input.term, kindHint: input.kindHint, tickersHint: input.tickersHint, observation: input.observation, trigger: input.trigger ?? null, cardId: null, sourceLabel: input.source?.label ?? null, sourceUrl: input.source?.url ?? null, outcome: "rejected", reason: CUT_OFF });
  return { outcome: "capped", reason: CUT_OFF, candidate };
}

async function researchNow(input: ResearchInput, deps: ResearchDeps): Promise<ResearchOutcome> {
  const settings = await store.loadSettings();
  const version = await currentVersion(settings);
  const et = toEt(deps.now);
  const base = { versionId: version.id, origin: input.origin, term: input.term, kindHint: input.kindHint, tickersHint: input.tickersHint, observation: input.observation, trigger: input.trigger ?? null, cardId: null, sourceLabel: input.source?.label ?? null, sourceUrl: input.source?.url ?? null };

  // Out of time in this run (a function is stopped at 5 minutes): the idea goes on the catch-up queue, worked through within minutes.
  if (deps.startBy && Date.now() > deps.startBy && !input.queued) {
    const reason = OUT_OF_TIME;
    await queueForLater(input, reason);
    return { outcome: "capped", reason, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason }) };
  }
  // Spend cap: logged as a rejection so the candidates page shows why nothing happened.
  const spend = await store.spendOn(et.date);
  if (spend.cost >= settings.dailyCapUsd) {
    const reason = `waiting: daily LLM cap reached ($${spend.cost.toFixed(2)} of $${settings.dailyCapUsd}); queued, researched as soon as there is budget again (a higher daily cap in Settings, or the midnight ET reset)`;
    // Nothing is skipped: the idea goes on the catch-up queue and is researched as soon as the budget allows.
    if (!input.queued) await queueForLater(input, reason);
    return { outcome: "capped", reason, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason }) };
  }

  // One card per stock and direction (14 days), whoever brings it: skip a repeat before spending anything on it.
  const { DUPLICATE_DAYS, duplicateOf, duplicateReason, existingCalls } = await import("./dedupe");
  // The window's cards, plus any older card whose paper track is still open (13 Dec 2026, Vadim: a held call is not
  // carded again on the same side, whoever brings it; RYTM #1067 came 25 days after #220, still held).
  const recentCalls = async () => {
    const [recent, cands, tracks] = await Promise.all([store.cardsSince(DUPLICATE_DAYS), store.candidatesSince(DUPLICATE_DAYS), store.allTracks()]);
    const have = new Set(recent.map((c) => c.id));
    const held = tracks.filter((t) => !t.exitDate && !t.excluded && !have.has(t.cardId)).map((t) => t.cardId);
    const older = held.length ? await store.cardsWithIds(held) : [];
    const olderCands = older.length ? (await store.candidatesSince(3650)).filter((c) => c.cardId !== null && held.includes(c.cardId)) : [];
    return existingCalls([...recent, ...older], [...cands, ...olderCands], tracks);
  };
  // The side is known up front for a desk that proposes it (the story desk): its repeat is caught before the model is paid.
  const early = duplicateOf(await recentCalls(), { origin: input.origin, term: input.term, symbol: input.tickersHint[0], direction: playerIsStory(input) ? input.proposedDirection : undefined, now: deps.now });
  if (early) {
    const reason = duplicateReason(early, input);
    return { outcome: "rejected", reason, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason }) };
  }

  // No card on a fund (lib/scout/funds.ts): checked before anything is spent on it.
  const { fundReason } = await import("./funds");
  const fund = await fundReason(input.tickersHint[0]);
  if (fund) return { outcome: "rejected", reason: fund, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason: fund }) };

  // No card on a company whose stock does not trade in the US (lib/scout/unlisted.ts): checked before anything is spent on it.
  const { unlistedReason } = await import("./unlisted");
  const unlisted = await unlistedReason(deps.data, input.tickersHint);
  if (unlisted) return { outcome: "rejected", reason: unlisted, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason: unlisted }) };

  // No card on a stock with no real trades (halted, dead listing): checked before anything is spent on it.
  const idle = await notTrading(deps.data, input.tickersHint[0], et.date);
  if (idle) return { outcome: "rejected", reason: idle, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason: idle }) };

  // No shorts under SCOUT.minShortPrice (hard to borrow, squeeze-prone): a proposed one is skipped before anything is spent on it.
  if (input.proposedDirection === "short") {
    const px = await lastPrice(deps.data, input.tickersHint[0], et.date);
    if (px !== null && px < SCOUT.minShortPrice) {
      const reason = `short under $${SCOUT.minShortPrice}: ${input.tickersHint[0]} at $${px.toFixed(2)} (no shorts under $${SCOUT.minShortPrice})`;
      return { outcome: "rejected", reason, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason }) };
    }
  }

  // A bare ticker is searched by the company's name (the letters "TXN" measure nothing about Texas Instruments).
  const subject = input.results ? { term: input.term } : await import("./probe-term").then(({ probeSubject }) => probeSubject(input.term, input.tickersHint)).catch(() => ({ term: input.term }));
  // YouTube's daily quota is kept for the watch-list's terms (the daily scan): a one-off research probe does not spend it.
  const results = input.results ?? (await probeAll(deps.sources.filter((s) => s.id !== "youtube"), { ...subject, kind: input.kindHint, tickers: input.tickersHint, now: deps.now, env: deps.env, fetchImpl: deps.fetchImpl }));
  if (!input.results) {
    await store.saveSignals(input.term, results.flatMap((r) => r.signals));
    await recordHealth(results);
  }

  const [optionsLine, positioning, known, backdrop, calls, priceNow, earningsCall, shareCount, lessons] = await Promise.all([
    readOptions(deps, input.tickersHint[0]),
    input.tickersHint[0] ? import("../market/positioning").then(({ positioningFor }) => positioningFor(input.tickersHint[0], deps.now, deps.fetchImpl)).catch(() => null) : Promise.resolve(null),
    // Investigations, earlier cards, themes, Dots, rumors, lawsuits, FDA dates, filings, insiders, Congress: background.
    input.tickersHint.length ? import("./known").then(({ whatTheScoutKnows }) => whatTheScoutKnows(input.tickersHint, deps.now)).catch(() => null) : Promise.resolve(null),
    // The bigger picture: what the AI trade as a whole is doing (AI-linked names move with the theme).
    import("./backdrop").then(async ({ aiBackdrop, backdropText }) => { const b = await aiBackdrop(deps.data, deps.now); return b ? backdropText(b) : null; }).catch(() => null),
    // Open paper calls, so a related ticker never contradicts one.
    store.allTracks().then(async (t) => (await import("./conflicts")).openCalls(t)).catch(() => []),
    // What the stock has already done, after hours and pre-market included, so news the market has reacted to is not called overlooked.
    import("./price-check").then(({ priceCheckLine }) => priceCheckLine(deps.data, input.tickersHint[0], deps.now)).catch(() => null),
    // The latest earnings call, when the stock reported in the last few weeks: guidance, tone and what analysts pressed on.
    import("./earnings-call").then(({ earningsCallText }) => earningsCallText(input.tickersHint[0], deps.now, deps.env, deps.fetchImpl)).catch(() => null),
    // Is the company buying itself back, or issuing? With the short interest beside it: a shrinking count is what squeezes a short.
    input.tickersHint[0] ? (async () => {
      const profile = await import("../market/profile").then(({ stockProfile }) => stockProfile(input.tickersHint[0], null, deps.fetchImpl)).catch(() => null);
      return import("./share-count").then(({ shareCountLine }) => shareCountLine(input.tickersHint[0], profile?.short?.pctFloat ?? profile?.short?.pctOutstanding ?? null, profile?.marketCap ?? null, deps.env, deps.now, deps.fetchImpl));
    })().catch(() => null) : Promise.resolve(null),
    // What the scout learned from its own losing cards (the latest lessons set), and its loss reviews on this stock.
    import("./lessons").then(({ lessonsBlock }) => lessonsBlock(input.tickersHint[0])).catch(() => ""),
  ]);
  // Name the page an idea was sent from, so the card credits it ("the scout's Dots tab found…"), not "Vadim reports".
  const sourceNote = input.source && input.source.label !== "Your note" ? `Where this idea came from: the ${input.source.label} tab of this scout${input.source.url ? ` (${input.source.url})` : ""}, sent to research by Vadim. Credit it to that page when you describe where the idea came from; the facts in it are what that page read. ` : "";
  const prompt = buildUserPrompt({ origin: input.origin, term: input.term, kindHint: input.kindHint, tickersHint: input.tickersHint, observation: input.observation ? `${sourceNote}${input.observation}` : input.observation, from: input.from, context: input.context, today: et.date, market: await import("./market-day").then(({ marketDay }) => marketDay(deps.data, deps.now)).catch(() => undefined), results, trigger: input.trigger })
    + (optionsLine ? `\n\nOptions pricing (for the "expression" note only; not evidence): ${optionsLine}` : "")
    + (positioning ? `\n\nPositioning (who is already in the trade; say whether the call goes with or against it, and treat a crowded side as a risk, not proof): ${positioning.text}` : "")
    + (known ? `\n\n${known}\nUse it to build a complete picture: say in the thesis or risks when it supports, contradicts or changes the call (an earlier card on the same stock that failed, an investigation's confirmed findings, a lawsuit, an FDA date), and never cite it as if it were news or a source.` : "")
    + (priceNow ? `\n\n${priceNow}` : "")
    + (earningsCall ? `\n\n${earningsCall}` : "")
    + (shareCount ? `\n\n${shareCount}` : "")
    + (backdrop ? `\n\n${backdrop}` : "")
    + (lessons ? `\n\n${lessons}` : "")
    + (await import("./conflicts").then(({ openCallsText }) => { const t = openCallsText(calls); return t ? `\n\n${t}` : ""; }))
    // Open calls on companies in the same industry: a call the other way from one of them has to be explained.
    + (input.tickersHint[0] ? await import("./peers").then(async ({ fillIndustries, industries, peerCalls, peersText }) => {
      await fillIndustries([input.tickersHint[0]], deps.env, 1, deps.fetchImpl);
      const peers = peerCalls(input.tickersHint[0], calls, await industries());
      if (!peers.length) return "";
      const theses = await import("./thesis").then(({ cardTheses }) => cardTheses()).catch(() => new Map<number, string>());
      const t = peersText(input.tickersHint[0].toUpperCase(), peers, (id) => theses.get(id));
      return t ? `\n\n${t}` : "";
    }).catch(() => "") : "");

  // Call the model; one retry on a parse/validation failure with the error fed back.
  let card: Card | null = null;
  let replyText = "";
  let modelServed: string | null = null;
  let usage: unknown = null;
  let costUsd = 0;
  let lastError = "";
  for (let attempt = 0; attempt < 2 && !card; attempt++) {
    const user = attempt === 0 ? prompt : `${prompt}\n\nA previous reply could not be used (${lastError}). Reply with only the JSON card.`;
    let reply;
    try {
      reply = await deps.callModel({ model: settings.model, effort: settings.effort, user, purpose: "research" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await store.logLlmCall({ etDate: et.date, model: settings.model, purpose: "research", usage: null, costUsd: null, ok: false });
      // The Anthropic API account is out of credit: nothing is lost, the idea waits in the catch-up queue like an over-budget one.
      if (CREDIT_OUT.test(msg)) {
        const reason = "waiting: daily AI cap reached in effect (the Anthropic API credit balance is empty; add credit at console.anthropic.com → Plans & Billing); queued, researched once there is credit";
        if (!input.queued) await queueForLater(input, reason);
        await alertCreditOut(deps.env, et.date).catch(() => undefined);
        return { outcome: "capped", reason, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason }) };
      }
      const reason = `model call failed: ${msg}`;
      return { outcome: "error", reason, candidate: await store.addCandidate({ ...base, outcome: "error", reason }) };
    }
    await store.logLlmCall({ etDate: et.date, model: settings.model, purpose: "research", usage: reply.usage, costUsd: reply.costUsd, ok: true });
    costUsd += reply.costUsd ?? 0;
    replyText = reply.text;
    modelServed = reply.modelServed;
    usage = reply.usage;
    try {
      card = parseCard(reply.text);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  if (!card) {
    const reason = `unusable reply after 2 attempts: ${lastError}`;
    return { outcome: "error", reason, candidate: await store.addCandidate({ ...base, outcome: "error", reason }) };
  }
  card = { ...card, origin: input.origin };

  // Fact check (lib/scout/fact-check.ts): another company's AI lists what is factually wrong in the draft; the scout gets
  // one rewrite, and the rewritten card goes through every check below like any other.
  let factCheck: import("./fact-check").StoredFactCheck | null = null;
  const factNotes: string[] = [];
  let factFailed = false;
  // Switched off from 14 Dec 2026 (fact-check.ts FACT_CHECK_ON).
  if ((await import("./fact-check")).FACT_CHECK_ON) {
    const fc = await import("./fact-check");
    const left = deps.finishBy ? deps.finishBy - Date.now() - 60_000 : Infinity;
    const got = await fc.checkFacts(card, prompt, deps, settings.dailyCapUsd, Math.min(120_000, left));
    if ("skipped" in got) { if (got.skipped) factNotes.push(got.skipped); if (got.failed) factFailed = true; }
    else {
      const draft = card;
      let rewritten = false, again: Awaited<ReturnType<typeof fc.rethink>> = null;
      // Only a serious point (fact-check.ts isSerious) is worth a rewrite; then the scout is given every point.
      if (got.result.errors.some((e) => fc.isSerious(e.kind))) {
        again = await fc.rethink(deps.callModel, settings.model, settings.effort, prompt, replyText, got.result.errors, et.date);
        if (again) {
          try {
            card = { ...parseCard(again.text), origin: input.origin };
            replyText = again.text; costUsd += again.costUsd ?? 0; rewritten = true;
          } catch { /* an unusable rewrite: the draft stands, and the note says so */ }
        }
      }
      factCheck = { result: got.result, draft, rewritten, rethinkInput: again?.input ?? null, rethinkReply: again?.text ?? null, rethinkCost: again?.costUsd ?? null };
      factNotes.push(fc.factCheckNote(got.result.provider.label, got.result.model, got.result.errors, got.result.errors.length ? rewritten : null));
    }
  }

  // A desk's fixed terms: its side or no trade, and its time limit.
  if (input.fixed) {
    if (card.direction !== input.fixed.direction) {
      const reason = `no trade: the research step would not take the ${input.fixed.direction} (it wrote a ${card.direction}), so no card`;
      return { outcome: "rejected", reason, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason }) };
    }
    card = { ...card, time_limit_days: input.fixed.timeLimitDays };
  }

  // Each ticker must still mean the company named (symbols get reused: SATS was EchoStar, now a Strive preferred).
  const identity = await verifyTickers(card, deps);
  card = identity.card;
  // A related ticker that an open call points the other way on is left out (the card would recommend both sides).
  const conflicts = (await import("./conflicts")).dropContradictions(card, calls);
  card = conflicts.card;
  identity.notes.push(...conflicts.notes);
  // A card that ends up opposite an open call on a company in the same industry says so (it is not blocked).
  await import("./peers").then(async ({ fillIndustries, industries, peerConflicts, peerNote }) => {
    await fillIndustries([card.tickers[0].symbol], deps.env, 1, deps.fetchImpl);
    const note = peerNote(peerConflicts(card.tickers[0].symbol, card.direction, calls, await industries()));
    if (note) identity.notes.push(note);
  }).catch(() => undefined);

  // Gates, with lateness measured by code for the ticker that will be tracked.
  const measured = await measureLateness(deps.data, card.tickers[0].symbol, deps.now);
  let gated;
  try {
    // A scout long on a company that filed a variable-price financing in the last 60 days (card.ts TOXIC_LONG).
    const toxicDeal = card.direction === "long" && card.origin === "scout" ? await import("./convert-deals").then((m) => m.recentDeal(card.tickers[0].symbol, deps.now)).catch(() => null) : null;
    gated = applyGates(card, measured, { wholeCompany: !!input.context, reactionPct: input.reactionPct, toxicDeal });
  } catch (err) {
    if (!(err instanceof NoEvidenceError)) throw err;
    // In plain words: what was missing, and for an idea typed in, what to try instead.
    const reason = `no evidence: the scout's sources (news, search interest, filings, prices) found no dated facts that back this up, so no card${input.origin === "human" ? ". The text you give is a lead, not evidence: name a US-listed ticker and a short term to search for (e.g. \"neuromorphic chips\"), or paste an article that has the facts and dates" : ""}.`;
    return { outcome: "rejected", reason, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason }) };
  }
  if (identity.notes.length) gated = { ...gated, notes: [...identity.notes, ...gated.notes] };
  if (factNotes.length) gated = { ...gated, notes: [...gated.notes, ...factNotes] };
  if (input.fixed) gated = { ...gated, notes: [...input.fixed.notes, ...gated.notes] };
  if (input.fixed?.watchOnly) gated = { ...gated, status: "not_promoted" as const, notes: [...gated.notes, `not promoted: watch only (${input.fixed.watchOnly})`] };
  // A fact check that failed holds the card back (fact-check.ts FACT_CHECK_REQUIRED).
  if (factFailed) gated = { ...gated, status: "not_promoted" as const, notes: [...gated.notes, (await import("./fact-check")).FACT_CHECK_FAILED_NOTE] };
  // The model chose a stock that does not trade (not listed, or the symbol is now something else): no card (unlisted.ts).
  if (identity.noValidTicker) {
    const reason = `not listed: none of the card's tickers is the company's own US-listed stock (${identity.notes.join("; ").slice(0, 300)}), so the call could never be entered: no card`;
    return { outcome: "rejected", reason, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason }) };
  }
  // No US price history for a listed symbol (NTZ, card #746): the call could never be tracked or scored, so no card is
  // written (4 Dec 2026, Vadim's choice).
  if (untrackable(measured.hasPrices, gated.notes)) {
    const reason = `no US price data for ${gated.card.tickers[0].symbol} (foreign or thinly traded), so it could not be tracked: no card`;
    return { outcome: "rejected", reason, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason }) };
  }

  // The model may have chosen a different stock than the hint, and that one may be a fund.
  const fundLate = await fundReason(gated.card.tickers[0].symbol, gated.card.tickers[0].company);
  if (fundLate) return { outcome: "rejected", reason: fundLate, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason: fundLate }) };

  // The model may have chosen a different stock than the hint: that one must have traded too.
  const idleLate = gated.card.tickers[0].symbol !== input.tickersHint[0] ? await notTrading(deps.data, gated.card.tickers[0].symbol, et.date) : null;
  if (idleLate) return { outcome: "rejected", reason: idleLate, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason: idleLate }) };

  // The model may have chosen a different stock than the hint, or a parallel import may have just logged the same call.
  const late = duplicateOf(await recentCalls(), { origin: input.origin, term: input.term, symbol: gated.card.tickers[0].symbol, direction: gated.card.direction, now: deps.now });
  if (late) {
    const reason = duplicateReason(late, input);
    return { outcome: "rejected", reason, candidate: await store.addCandidate({ ...base, outcome: "rejected", reason }) };
  }

  // The second opinion, before the card is logged: "broken" means posted but not promoted, and the card says whether
  // the other AI was the full reason or only part of it (other checks held it back too).
  // Off since 9 Dec 2026 (SECOND_OPINION_VETO): the background job writes the opinion afterwards, as a record only.
  let opinion: import("./second-opinion").OpinionResult | null = null;
  if ((await import("./second-opinion")).SECOND_OPINION_VETO) {
    const { opinionBeforeCard, brokenNote } = await import("./second-opinion");
    const left = deps.finishBy ? deps.finishBy - Date.now() - 20_000 : Infinity;
    const got = await opinionBeforeCard({ id: 0, createdAt: deps.now.toISOString(), direction: gated.card.direction, primaryTicker: gated.card.tickers[0].symbol, status: gated.status, timeLimitDays: gated.card.time_limit_days, prompt, card: gated.card }, deps, settings.model, settings.dailyCapUsd, Math.min(120_000, left));
    if ("result" in got) {
      opinion = got.result;
      if (got.result.opinion.verdict === "broken") gated = { ...gated, status: "not_promoted" as const, notes: [...gated.notes, brokenNote(got.result, gated.status === "not_promoted")] };
    } else if (got.skipped) gated = { ...gated, notes: [...gated.notes, got.skipped] };
  }

  // Log the card before anything else happens.
  const cDate = catalystDate(gated.card);
  const stored = await store.insertCard({
    versionId: version.id, origin: input.origin, card: gated.card, model: settings.model, modelServed, prompt, replyText, usage, costUsd: costUsd || null,
    status: gated.status, gateNotes: gated.notes, catalystDate: cDate, rankScore: rankScore(gated.card),
  });
  const candidate = await store.addCandidate({ ...base, outcome: "card", reason: gated.status, cardId: stored.id });
  if (factCheck) await import("./fact-check").then(({ saveFactCheck }) => saveFactCheck(stored.id, factCheck!)).catch((err) => console.error(`fact check not saved for #${stored.id}: ${err instanceof Error ? err.message : String(err)}`));
  if (opinion) await import("./second-opinion").then(({ saveOpinion }) => saveOpinion(stored.id, gated.card.confidence, opinion!)).catch((err) => console.error(`second opinion not saved for #${stored.id}: ${err instanceof Error ? err.message : String(err)}`));
  // The exact file the idea came from, written once with the card, so results can be scored by source file and bot.
  {
    const p = input.provenance;
    // An import knows its file; any other card (a scout desk, your note, a page that sent it) is described from its own record.
    const row = p
      ? { cardId: stored.id, kind: p.kind, filePath: p.path, fileSha: p.sha, repo: p.repo, label: p.label, ideaTerm: p.term, matched: "at creation" as const, origin: p.origin ?? input.originSource ?? null }
      : await import("./card-files").then(({ sourceFromRecord }) => ({ ...sourceFromRecord({ cardId: stored.id, origin: input.origin, createdAt: stored.createdAt, term: input.term, observation: input.observation, sourceLabel: input.source?.label ?? null }, [], null), matched: "at creation" as const, origin: input.originSource ?? null }));
    await store.addCardFile(row).catch((err) => console.error(`card source not saved for #${stored.id}: ${err instanceof Error ? err.message : String(err)}`));
  }
  // Save the card's sources to the Wayback Machine (in the background job), so they stay verifiable.
  await import("./evidence-archive").then(({ queueEvidence, urlsIn }) => queueEvidence(urlsIn(`${JSON.stringify(gated.card)} ${input.observation ?? ""} ${input.source?.url ?? ""}`), `card:${stored.id}`)).catch(() => undefined);
  // How crowded the stock is as the card is written (attention, news, searches, extension): recorded once, never back-filled.
  await import("./crowding").then(({ recordEntryCrowding }) => recordEntryCrowding(stored.id, stored.primaryTicker, deps.data, deps.now, deps.fetchImpl)).catch(() => undefined);
  // The name each symbol trades as and its next earnings, for the card's header.
  await import("./symbols").then(({ refreshSymbolInfo }) => refreshSymbolInfo(deps.data, deps.env, gated.card.tickers.map((t) => t.symbol), deps.now, 20, deps.fetchImpl)).catch(() => undefined);

  // Paper track for promoted and late cards: entry when the card is written, at the live price, if the market is open
  // (ENTRY_RULE "live_when_open"), else at the next open; exit at the card's time limit (or earlier when its
  // invalidation is marked). The catalyst date no longer ends the trade (it did before EXIT_RULE "time_limit").
  if (gated.status !== "not_promoted") {
    // The card's own time limit (counted from the entry: a next-open entry resets it when the track enters).
    const deadline = addDays(et.date, gated.card.time_limit_days);
    const sectorEtf = SECTORS[stored.sector as Sector];
    await store.insertTrack({ cardId: stored.id, symbol: stored.primaryTicker, sectorEtf, direction: stored.direction, cardDate: et.date, deadlineDate: deadline });
    // The entry moment is when the card is written (now), not when this run began.
    const { liveEntryDetail, logLiveMiss, liveEntryFields, brokerQuoteFields } = await import("./live-entry");
    // A late-open window (tracking.ts LATE_OPEN): no live entry; the evening tracker enters the card at that day's open.
    const lateOpen = (await import("./tracking")).inLateOpen(new Date());
    const live = lateOpen ? { ok: false as const, closed: true, reason: "late-open window: enters at today's open (Vadim's instruction)" } : await liveEntryDetail(deps.data, [stored.primaryTicker, "SPY", sectorEtf], new Date());
    if (live.ok) await store.setEntry(stored.id, { entryDate: toEt(new Date(live.at)).date, entryPrice: live.prices[stored.primaryTicker], spyEntry: live.prices.SPY ?? null, sectorEntry: live.prices[sectorEtf] ?? null, ...liveEntryFields(live), ...(await brokerQuoteFields(stored.primaryTicker)) });
    else logLiveMiss(stored.id, stored.primaryTicker, live);
  }

  // A card's title is not a watch-list term (no one searches for a headline): nothing is added to the list here.
  return { outcome: "card", card: stored, candidate };
}

/** The options read for the primary ticker, recorded in source health; never fails the research. */
async function readOptions(deps: ResearchDeps, ticker: string | undefined): Promise<string | null> {
  if (!ticker || !deps.data?.getOptionSnapshots) return null;
  try {
    const { optionsRead } = await import("./options");
    const o = await optionsRead(deps.data, ticker, deps.now);
    await store.saveHealth("options", "ok", o ? o.line.slice(0, 300) : `${ticker}: no near-the-money contracts 20-60 days out`);
    return o?.line ?? null;
  } catch (err) {
    await store.saveHealth("options", "down", `${ticker}: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`).catch(() => undefined);
    return null;
  }
}

/** Check every ticker against what it trades as now; correct, drop or flag. Skipped when asset lookups are unavailable. */
export async function verifyTickers(card: Card, deps: ResearchDeps): Promise<{ card: Card; notes: string[]; noValidTicker: boolean }> {
  const data = deps.data;
  if (!data?.getAsset) return { card, notes: [], noValidTicker: false };
  const { checkTicker, notCommon } = await import("./identity");
  const ua = deps.env.SEC_USER_AGENT?.trim();
  const sec = ua ? await import("../sources/edgar").then(({ secTickerList }) => secTickerList(ua, deps.fetchImpl)).catch(() => null) : null;
  const notes: string[] = [];
  const kept: Card["tickers"] = [];
  for (const t of card.tickers) {
    let asset;
    try {
      asset = await data.getAsset(t.symbol);
    } catch {
      kept.push(t); // lookup failed: keep, the price checks still apply
      continue;
    }
    const c = checkTicker(t.symbol, t.company ?? null, asset, sec);
    if (c.action === "corrected" && c.to) {
      const a = await data.getAsset(c.to).catch(() => null);
      if (a && a.tradable && !notCommon(a.name)) {
        if (!kept.some((k) => k.symbol === c.to)) kept.push({ ...t, symbol: c.to });
        notes.push(c.note!);
        continue;
      }
      notes.push(`${t.symbol}: ${asset?.name ? `now trades as "${asset.name}"` : "not listed"}; the company's symbol ${c.to} could not be confirmed either; dropped`);
      continue;
    }
    if (c.action === "dropped") {
      notes.push(c.note!);
      continue;
    }
    if (c.action === "unconfirmed") notes.push(c.note!);
    kept.push(t);
  }
  if (!kept.length) return { card, notes, noValidTicker: true };
  // A corrected symbol is written the new way in the card's text too, so the thesis does not name a symbol the card no longer tracks.
  const { renameTickerInText, correctedTickers } = await import("./identity");
  let fixed: Card = { ...card, tickers: kept };
  for (const c of correctedTickers(notes)) fixed = { ...renameTickerInText(fixed, c.from, c.to), tickers: kept };
  return { card: fixed, notes, noValidTicker: false };
}

/** Pure: a call on a listed symbol with no US price history. It cannot be tracked, so it gets no card; a symbol not listed yet does (it is followed once it trades). */
export function untrackable(hasPrices: boolean | undefined, notes: string[]): boolean {
  return hasPrices === false && !notes.some((n) => /is not a listed symbol now|does not trade/.test(n));
}
