/**
 * Signal studies: four logs kept beside the scout, never read by it. They change no card, rule or score (nothing here
 * is part of the version spec, so the freeze is untouched). Each asks whether a source leads prices before it is
 * ever allowed to shape a card, at a planned re-freeze:
 *
 * 1. Options-implied odds for each new card: what the options market said, minutes after the card was written, about
 *    the chance of a move in the card's direction (0%, 5%, 10%, 20%) by its time limit.
 * 2. Prediction-market odds: Kalshi and Polymarket prices read hourly, and big one-day swings tagged to the stocks and
 *    sectors they touch.
 * 3. Federal Register: documents filed for public inspection (a day before publication) and published, tagged to
 *    companies and sectors.
 * 4. Bluesky: how many posts a day mention each open card's stock and the trend desk's terms.
 *
 * Paper and read-only throughout; free public endpoints, no keys.
 */
import type { Sector } from "@/config/scout";
import { query as q } from "../db";
import { getJson } from "../http";
import { impliedVol } from "../sources/nasdaq-options";
import type { Chain } from "../sources/cboe-options";
import { mentionsCompany } from "./company-match";

const DAY_MS = 86400_000;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

/* ------------------------------------------------------------------------------------------------------------ */
/* 1. Options-implied odds                                                                                        */
/* ------------------------------------------------------------------------------------------------------------ */

/** Pure: the standard normal distribution function (Abramowitz and Stegun 7.1.26, error under 1e-7). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

export const MOVE_STEPS = [0, 0.05, 0.1, 0.2] as const;

export interface OptionOdds {
  expiry: string; daysToExpiry: number; atmIv: number; sdMovePct: number;
  /** Chance of finishing at least this far in the card's direction by the expiry (0, 5%, 10%, 20%). */
  p: Record<"0" | "5" | "10" | "20", number>;
}

/**
 * Pure: the options market's odds of the card's move. The expiry is the first on or after the card's time limit
 * (else the last listed); each strike's own implied volatility is used (so the skew counts), solved from the mid when
 * the chain gives none; odds are lognormal: P(S_T > K) = N(d2). Null when the chain is too thin to read.
 */
export function optionOdds(chain: Chain, direction: "long" | "short", horizonDays: number, now: Date, r = 0.04): OptionOdds | null {
  const spot = chain.spot;
  if (!(spot > 0)) return null;
  const today = now.toISOString().slice(0, 10);
  const days = (d: string) => Math.round((Date.parse(`${d}T20:00:00Z`) - Date.parse(`${today}T20:00:00Z`)) / DAY_MS);
  const expiries = [...new Set(chain.contracts.map((c) => c.expiry))].filter((e) => days(e) >= 1).sort();
  if (!expiries.length) return null;
  const expiry = expiries.find((e) => days(e) >= horizonDays) ?? expiries[expiries.length - 1];
  const T = days(expiry) / 365;
  const at = chain.contracts.filter((c) => c.expiry === expiry && c.strike > 0);
  // Out-of-the-money side for each strike (calls above spot, puts below): their prices carry the most information.
  const ivAt = (k: number): number | null => {
    const side = k >= spot ? "call" : "put";
    const rows = at.filter((c) => c.type === side).sort((a, b) => Math.abs(a.strike - k) - Math.abs(b.strike - k));
    for (const c of rows.slice(0, 3)) {
      const iv = c.iv && c.iv > 0 && c.iv < 5 ? c.iv : c.mid && c.mid > 0 ? impliedVol(c.type, c.mid, spot, c.strike, T, r) : null;
      if (iv && iv > 0 && iv < 5) return iv;
    }
    return null;
  };
  const atm = ivAt(spot);
  if (!atm) return null;
  const pBeyond = (move: number) => {
    const k = direction === "long" ? spot * (1 + move) : spot * (1 - move);
    const vol = ivAt(k) ?? atm;
    const d2 = (Math.log(spot / k) + (r - vol * vol / 2) * T) / (vol * Math.sqrt(T));
    const up = normCdf(d2);
    return r4(direction === "long" ? up : 1 - up);
  };
  return {
    expiry, daysToExpiry: days(expiry), atmIv: r4(atm), sdMovePct: r4(atm * Math.sqrt(T)),
    p: { "0": pBeyond(0), "5": pBeyond(0.05), "10": pBeyond(0.1), "20": pBeyond(0.2) },
  };
}

/** Cards written in the last three days with a paper track and no reading yet: read their options, 12 a run. */
export async function runOptionOdds(now: Date, deadline = Date.now() + 200_000): Promise<string> {
  const rows = await q(`SELECT c.id, c.primary_ticker, c.direction, c.time_limit_days, c.created_at FROM cards c JOIN tracks t ON t.card_id = c.id
    WHERE c.created_at >= now() - interval '3 days' AND NOT EXISTS (SELECT 1 FROM study_option_odds o WHERE o.card_id = c.id) ORDER BY c.id DESC LIMIT 12`);
  if (!rows.length) return "signal studies, options odds: nothing new";
  const { optionChain } = await import("../sources/cboe-options");
  let done = 0, none = 0, failed = 0, gaveUp = 0, lastError = "";
  for (const c of rows) {
    if (Date.now() > deadline) break;
    let chain: Chain | null = null;
    let readError: string | null = null;
    try { chain = await optionChain(String(c.primary_ticker)); } catch (e) { readError = e instanceof Error ? e.message.slice(0, 160) : String(e); lastError = readError; }
    // Tried for three hours (about 18 runs) and still unreadable: recorded with the reason, so it no longer blocks newer cards.
    if (readError && Date.now() - new Date(c.created_at).getTime() < 3 * 3600_000) { failed++; continue; }
    if (readError) gaveUp++;
    const o = chain ? optionOdds(chain, c.direction, Number(c.time_limit_days), now) : null;
    await q(`INSERT INTO study_option_odds (card_id, symbol, direction, card_at, chain_as_of, spot, expiry, days_to_expiry, horizon_days, atm_iv, sd_move_pct, p_0, p_5, p_10, p_20, note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT (card_id) DO NOTHING`,
    [c.id, c.primary_ticker, c.direction, c.created_at, chain?.asOf ?? null, chain?.spot ?? null, o?.expiry ?? null, o?.daysToExpiry ?? null, Number(c.time_limit_days), o?.atmIv ?? null, o?.sdMovePct ?? null, o?.p["0"] ?? null, o?.p["5"] ?? null, o?.p["10"] ?? null, o?.p["20"] ?? null,
      o ? null : readError ? `option chain could not be read: ${readError}` : chain ? "option chain too thin to read" : "no listed options"]);
    if (o) done++; else if (!readError) none++;
  }
  return `signal studies, options odds: ${done} cards read, ${none} without usable options${failed ? `, ${failed} not read yet (tried again next run: ${lastError})` : ""}${gaveUp ? `, ${gaveUp} recorded as unreadable after three hours` : ""}`;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Tagging text to stocks and sectors (prediction markets and the Federal Register)                              */
/* ------------------------------------------------------------------------------------------------------------ */

/** Topics that move whole sectors or named stocks, read from a market's question or a document's title. */
const TOPICS: Array<[RegExp, Sector[], string[]]> = [
  [/\b(fed|fomc|federal funds|interest rates?|rate (cut|hike)s?|basis points)\b/i, ["financials", "real_estate", "utilities"], []],
  [/\b(tariffs?|trade (deal|war|agreement)|import (duties|duty)|section 232|section 301)\b/i, ["industrials", "materials", "consumer_discretionary"], []],
  [/\b(oil|crude|opec|gasoline|natural gas|brent|wti|refiner(y|ies))\b/i, ["energy"], []],
  [/\b(bitcoin|btc|ethereum|eth|crypto(currency)?|stablecoin)\b/i, ["financials"], ["COIN", "MSTR", "HOOD"]],
  [/\b(fda|drug pric\w*|vaccine|medicare|medicaid|pharma\w*|biosimilar)\b/i, ["health_care"], []],
  [/\b(recession|gdp|unemployment|jobs report|payrolls|cpi|inflation|pce)\b/i, ["financials", "consumer_discretionary"], []],
  [/\b(semiconductors?|chips?|export controls?|entity list|nvidia|openai|artificial intelligence)\b/i, ["technology"], []],
  [/\b(government shutdown|debt ceiling|treasury yields?)\b/i, ["financials"], []],
  [/\b(hurricane|tropical storm|wildfire|flood)\b/i, ["utilities", "financials"], []],
  [/\b(tesla|spacex|elon musk|musk)\b/i, ["consumer_discretionary"], ["TSLA"]],
  [/\b(housing|mortgage rates?|home sales|homebuilders?)\b/i, ["real_estate", "consumer_discretionary"], []],
  [/\b(defen[cs]e (budget|spending)|pentagon|nato|missile)\b/i, ["industrials"], []],
  [/\b(iran|israel|gaza|russia|ukraine|taiwan|ceasefire|invasion|airstrikes?|military strikes?|strait of hormuz)\b/i, ["energy", "industrials"], []],
  [/\b(airlines?|faa|air traffic)\b/i, ["industrials"], []],
  [/\b(bank(s|ing)?|fdic|capital requirements?|basel)\b/i, ["financials"], []],
  [/\b(electric(ity)? grid|power plants?|nuclear (power|reactor)|ferc)\b/i, ["utilities"], []],
  [/\b(spectrum|broadband|fcc|telecom\w*)\b/i, ["communication"], []],
];

/** Federal agencies whose documents move a sector. */
export const AGENCY_SECTORS: Array<[RegExp, Sector[]]> = [
  [/food and drug|medicare|medicaid|health and human|centers for disease/i, ["health_care"]],
  [/energy regulatory|department of energy|nuclear regulatory|bureau of ocean energy|pipeline and hazardous/i, ["energy", "utilities"]],
  [/environmental protection/i, ["energy", "materials", "utilities"]],
  [/communications commission/i, ["communication"]],
  [/aviation administration|transportation security/i, ["industrials"]],
  [/highway traffic safety/i, ["consumer_discretionary"]],
  [/industry and security|international trade administration|trade representative|international trade commission/i, ["technology", "industrials", "materials"]],
  [/securities and exchange|commodity futures|federal deposit|comptroller of the currency|federal reserve|consumer financial protection|financial crimes/i, ["financials"]],
  [/defense|army|navy|air force/i, ["industrials"]],
  [/agriculture|agricultural marketing/i, ["consumer_staples"]],
  [/housing and urban|federal housing finance/i, ["real_estate", "financials"]],
];

export interface Tags { symbols: string[]; sectors: Sector[] }

/** Pure: the stocks (named as companies, by the shared matcher) and sectors a text touches. */
/** Routine paperwork that moves nothing, whatever the agency: never tagged. */
export const ROUTINE = /^(agency information collection|information collection|sunshine act|meetings?;|notice of (public )?meeting|privacy act of 1974|submission for omb review)/i;

export function tagText(text: string, names: Array<{ symbol: string; name: string }>, agencies: string[] = []): Tags {
  const symbols = new Set<string>(), sectors = new Set<Sector>();
  if (ROUTINE.test(text.trim())) return { symbols: [], sectors: [] };
  for (const [re, secs, syms] of TOPICS) if (re.test(text)) { secs.forEach((s) => sectors.add(s)); syms.forEach((s) => symbols.add(s)); }
  for (const a of agencies) for (const [re, secs] of AGENCY_SECTORS) if (re.test(a)) secs.forEach((s) => sectors.add(s));
  for (const n of names) if (n.name && mentionsCompany(text, n.name)) symbols.add(n.symbol);
  return { symbols: [...symbols].sort(), sectors: [...sectors].sort() };
}

/** Company names to tag with: open cards' stocks and the baseline universe, from the names the scout has looked up. */
async function companyNames(): Promise<Array<{ symbol: string; name: string }>> {
  const { UNIVERSE } = await import("@/config/universe");
  const open = (await q(`SELECT DISTINCT symbol FROM tracks WHERE exit_date IS NULL`)).map((r) => String(r.symbol));
  const syms = [...new Set([...Object.values(UNIVERSE).flat(), ...open])];
  const rows = await q(`SELECT symbol, name FROM symbol_info WHERE symbol = ANY($1::text[]) AND name IS NOT NULL`, [syms]);
  return rows.map((r) => ({ symbol: String(r.symbol), name: String(r.name) }));
}

/* ------------------------------------------------------------------------------------------------------------ */
/* 2. Prediction-market odds                                                                                      */
/* ------------------------------------------------------------------------------------------------------------ */

export interface PmMarket { venue: "kalshi" | "polymarket"; id: string; title: string; category: string | null; url: string; yes: number | null; bid: number | null; ask: number | null; volume24h: number; dayChangePts: number | null }

/** A swing worth logging: this many points in a day, on a market with at least this much traded in 24 hours. */
export const SWING_POINTS = 10;
export const MIN_VOLUME = { kalshi: 500, polymarket: 50_000 } as const;

/** Counting markets (how many posts or mentions in a window) swing on every post and say nothing about a stock: never logged as swings. */
export const COUNTING_MARKET = /\b(tweets?|posts?|mentions?|say|says)\b[^?]{0,40}\b\d+\b|\b\d+\s*(-|to|–)\s*\d+\s+(tweets?|posts?|times)\b/i;

const num = (x: unknown) => (x === null || x === undefined || x === "" ? null : Number.isFinite(Number(x)) ? Number(x) : null);

/** Pure: Polymarket's Gamma market list (yes price, one-day change, dollars traded in 24 hours). */
export function parsePolymarket(rows: unknown): PmMarket[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((m: Record<string, unknown>) => {
    let prices: number[] = [], outcomes: string[] = [];
    try { prices = JSON.parse(String(m.outcomePrices ?? "[]")).map(Number); outcomes = JSON.parse(String(m.outcomes ?? "[]")); } catch { /* not a yes/no market */ }
    const i = outcomes.findIndex((o) => String(o).toLowerCase() === "yes");
    const yes = i >= 0 && Number.isFinite(prices[i]) ? prices[i] : null;
    if (yes === null || !m.question) return [];
    const ch = num(m.oneDayPriceChange);
    return [{ venue: "polymarket" as const, id: String(m.id), title: String(m.question), category: (m.category as string) ?? null, url: `https://polymarket.com/market/${m.slug}`, yes, bid: num(m.bestBid), ask: num(m.bestAsk), volume24h: num(m.volume24hr) ?? 0, dayChangePts: ch === null ? null : Math.round(ch * 1000) / 10 }];
  });
}

/** Pure: Kalshi's events with their markets (prices in dollars as strings; volume in contracts). Sports are left out. */
export function parseKalshiEvents(json: unknown): PmMarket[] {
  const events = (json as { events?: Array<Record<string, unknown>> })?.events ?? [];
  return events.flatMap((e) => {
    const category = (e.category as string) ?? null;
    if (category === "Sports") return [];
    return ((e.markets as Array<Record<string, unknown>>) ?? []).flatMap((m) => {
      const bid = num(m.yes_bid_dollars), ask = num(m.yes_ask_dollars), last = num(m.last_price_dollars), prev = num(m.previous_price_dollars);
      const yes = bid !== null && ask !== null && ask > 0 && ask >= bid ? (bid + ask) / 2 : last;
      if (yes === null || m.status !== "active") return [];
      const title = [String(m.title ?? e.title ?? ""), m.yes_sub_title && !String(m.title ?? "").includes(String(m.yes_sub_title)) ? `(${m.yes_sub_title})` : ""].filter(Boolean).join(" ");
      return [{ venue: "kalshi" as const, id: String(m.ticker), title, category, url: `https://kalshi.com/markets/${String(e.series_ticker ?? e.event_ticker ?? "").toLowerCase()}`, yes, bid, ask, volume24h: num(m.volume_24h_fp) ?? 0, dayChangePts: last !== null && prev !== null && prev > 0 ? Math.round((last - prev) * 1000) / 10 : null }];
    });
  });
}

/** Read both venues, keep the traded markets' prices, and log the day's big swings tagged to stocks and sectors. */
export async function runPmOdds(now: Date, deadline = Date.now() + 200_000, fetchImpl?: typeof fetch): Promise<string> {
  const out: PmMarket[] = [];
  const errors: string[] = [];
  try {
    for (let offset = 0; offset < 500 && Date.now() < deadline; offset += 100) {
      const page = parsePolymarket(await getJson(`https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume24hr&ascending=false&limit=100&offset=${offset}`, { fetchImpl, cacheMs: 0 }));
      out.push(...page.filter((m) => m.volume24h >= MIN_VOLUME.polymarket));
      if (page.length < 100 || page.some((m) => m.volume24h < MIN_VOLUME.polymarket)) break;
    }
  } catch (e) { errors.push(`Polymarket failed: ${e instanceof Error ? e.message.slice(0, 120) : e}`); }
  try {
    let cursor = "";
    for (let page = 0; page < 60 && Date.now() < deadline; page++) {
      const j = await getJson<{ cursor?: string }>(`https://api.elections.kalshi.com/trade-api/v2/events?status=open&with_nested_markets=true&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { fetchImpl, cacheMs: 0, minIntervalMs: 200 });
      out.push(...parseKalshiEvents(j).filter((m) => m.volume24h >= MIN_VOLUME.kalshi));
      cursor = j.cursor ?? "";
      if (!cursor) break;
    }
  } catch (e) { errors.push(`Kalshi failed: ${e instanceof Error ? e.message.slice(0, 120) : e}`); }
  if (!out.length) return `signal studies, prediction markets: nothing read${errors.length ? ` (${errors.join("; ")})` : ""}`;
  const at = now.toISOString(), day = at.slice(0, 10);
  // Prices, one row per market per read (the history a later desk would be tested on).
  for (let i = 0; i < out.length; i += 200) {
    const b = out.slice(i, i + 200);
    await q(`INSERT INTO study_pm_prices (venue, market_id, read_at, title, category, url, yes, bid, ask, volume_24h)
      SELECT * FROM unnest($1::text[], $2::text[], $3::timestamptz[], $4::text[], $5::text[], $6::text[], $7::float8[], $8::float8[], $9::float8[], $10::float8[]) ON CONFLICT DO NOTHING`,
    [b.map((m) => m.venue), b.map((m) => m.id), b.map(() => at), b.map((m) => m.title), b.map((m) => m.category), b.map((m) => m.url), b.map((m) => m.yes), b.map((m) => m.bid), b.map((m) => m.ask), b.map((m) => m.volume24h)]);
  }
  const big = out.filter((m) => m.dayChangePts !== null && Math.abs(m.dayChangePts) >= SWING_POINTS && !COUNTING_MARKET.test(m.title));
  const names = big.length ? await companyNames() : [];
  let logged = 0;
  for (const m of big) {
    const t = tagText(m.title, names);
    if (!t.symbols.length && !t.sectors.length) continue;
    const r = await q(`INSERT INTO study_pm_swings (venue, market_id, day, at, title, category, url, from_yes, to_yes, change_pts, volume_24h, symbols, sectors)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (venue, market_id, day) DO NOTHING RETURNING id`,
    [m.venue, m.id, day, at, m.title, m.category, m.url, m.yes! - m.dayChangePts! / 100, m.yes, m.dayChangePts, m.volume24h, t.symbols, t.sectors]);
    if (r.length) logged++;
  }
  return `signal studies, prediction markets: ${out.length} traded markets read (${out.filter((m) => m.venue === "kalshi").length} Kalshi, ${out.filter((m) => m.venue === "polymarket").length} Polymarket), ${big.length} moved ${SWING_POINTS}+ points in a day, ${logged} new swings tagged to stocks or sectors${errors.length ? `; ${errors.join("; ")}` : ""}`;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* 3. Federal Register                                                                                            */
/* ------------------------------------------------------------------------------------------------------------ */

export interface FedDoc { number: string; stage: "public inspection" | "published"; filedAt: string | null; publicationDate: string | null; type: string; title: string; agencies: string[]; url: string; abstract: string | null; significant: boolean | null }

/** Pure: the public-inspection list (documents filed before publication) and the published list. */
export function parseFedReg(json: unknown, stage: FedDoc["stage"]): FedDoc[] {
  const rows = (json as { results?: Array<Record<string, unknown>> })?.results ?? [];
  return rows.map((d) => ({
    number: String(d.document_number), stage, filedAt: (d.filed_at as string) ?? null, publicationDate: (d.publication_date as string) ?? null,
    type: String(d.type ?? ""), title: String(d.title ?? "").trim(),
    agencies: ((d.agencies as Array<{ name?: string; raw_name?: string }>) ?? []).map((a) => a.name ?? a.raw_name ?? "").filter(Boolean),
    url: String(d.html_url ?? ""), abstract: (d.abstract as string) ?? null, significant: typeof d.significant === "boolean" ? d.significant : null,
  }));
}

/** Read today's public-inspection list and the last two days of published documents; log each the first time it is seen. */
export async function runFedReg(now: Date, fetchImpl?: typeof fetch): Promise<string> {
  const base = "https://www.federalregister.gov/api/v1";
  const fields = ["title", "type", "document_number", "agencies", "publication_date", "html_url", "abstract", "significant"].map((f) => `fields[]=${f}`).join("&");
  const since = new Date(now.getTime() - 2 * DAY_MS).toISOString().slice(0, 10);
  const docs: FedDoc[] = [];
  const errors: string[] = [];
  // The Federal Register blocks Vercel's addresses (22 Dec 2026): a refusal goes through the relay.
  const frJson = async <T,>(url: string): Promise<T> => JSON.parse((await import("../sources/relay-fetch").then(({ getTextOrRelay }) => getTextOrRelay(url, { fetchImpl, cacheMs: 0 }))).body) as T;
  try { docs.push(...parseFedReg(await frJson(`${base}/public-inspection-documents/current.json?per_page=500`), "public inspection")); } catch (e) { errors.push(`public inspection failed: ${e instanceof Error ? e.message.slice(0, 100) : e}`); }
  try {
    for (let page = 1; page <= 5; page++) {
      const j = await frJson<{ total_pages?: number }>(`${base}/documents.json?per_page=200&page=${page}&order=newest&conditions[publication_date][gte]=${since}&${fields}`);
      docs.push(...parseFedReg(j, "published"));
      if (!j.total_pages || page >= j.total_pages) break;
    }
  } catch (e) { errors.push(`published list failed: ${e instanceof Error ? e.message.slice(0, 100) : e}`); }
  if (!docs.length) return `signal studies, Federal Register: nothing read${errors.length ? ` (${errors.join("; ")})` : ""}`;
  const known = new Set((await q(`SELECT document_number FROM study_fedreg WHERE document_number = ANY($1::text[])`, [docs.map((d) => d.number)])).map((r) => String(r.document_number)));
  const fresh = docs.filter((d, i) => !known.has(d.number) && docs.findIndex((x) => x.number === d.number) === i);
  const names = fresh.length ? await companyNames() : [];
  let tagged = 0;
  for (const d of fresh) {
    const t = tagText(`${d.title} ${d.abstract ?? ""}`, names, d.agencies);
    if (t.symbols.length || t.sectors.length) tagged++;
    await q(`INSERT INTO study_fedreg (document_number, stage, filed_at, publication_date, type, title, agencies, url, abstract, significant, symbols, sectors)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (document_number) DO NOTHING`,
    [d.number, d.stage, d.filedAt, d.publicationDate, d.type, d.title, d.agencies, d.url, d.abstract, d.significant, t.symbols, t.sectors]);
  }
  return `signal studies, Federal Register: ${docs.length} documents read, ${fresh.length} new (${fresh.filter((d) => d.stage === "public inspection").length} first seen on public inspection), ${tagged} tagged to stocks or sectors${errors.length ? `; ${errors.join("; ")}` : ""}`;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* 4. Bluesky                                                                                                     */
/* ------------------------------------------------------------------------------------------------------------ */

/** At most this many posts are counted per term per day (3 pages of 100); a capped count reads "300+". */
export const BLUESKY_CAP = 300;
/** Terms a run: Bluesky refuses a cloud address that asks too fast, so runs are small and every half hour (48 a day). */
export const BLUESKY_PER_RUN = 25;
/** Logged in (no refusals): 50 a run, so all of the about 620 terms are counted within about seven hours of the day starting. */
export const BLUESKY_PER_RUN_LOGGED_IN = 50;

/** Pure: posts in a page made at or after `since`, and whether the page reached older posts (so no more pages are needed). */
export function countPage(json: unknown, since: string): { n: number; reachedOlder: boolean; cursor: string | null } {
  const j = json as { posts?: Array<{ record?: { createdAt?: string }; indexedAt?: string }>; cursor?: string };
  const posts = j?.posts ?? [];
  let n = 0, older = false;
  for (const p of posts) { const t = p.record?.createdAt ?? p.indexedAt ?? ""; if (t >= since) n++; else older = true; }
  return { n, reachedOlder: older || posts.length === 0, cursor: j?.cursor ?? null };
}

/** The terms counted each day: open cards' stocks (as a cashtag and by company name) and the trend desk's active terms. */
async function blueskyTerms(): Promise<Array<{ term: string; kind: "cashtag" | "company" | "trend term"; symbol: string | null }>> {
  const open = await q(`SELECT DISTINCT t.symbol, s.name FROM tracks t LEFT JOIN symbol_info s ON s.symbol = t.symbol WHERE t.exit_date IS NULL AND t.entry_date IS NOT NULL`);
  const out: Array<{ term: string; kind: "cashtag" | "company" | "trend term"; symbol: string | null }> = [];
  const { coreName } = await import("./company-match");
  for (const r of open) {
    out.push({ term: `$${r.symbol}`, kind: "cashtag", symbol: String(r.symbol) });
    const core = r.name ? coreName(String(r.name)) : [];
    // A company name of one ordinary short word is too common to count ("Target", "Gap"): cashtag only.
    if (core.length >= 2 || (core.length === 1 && core[0].length >= 5)) out.push({ term: `"${core.join(" ")}"`, kind: "company", symbol: String(r.symbol) });
  }
  const { watchlist } = await import("./store");
  for (const w of await watchlist("active").catch(() => [])) out.push({ term: w.term, kind: "trend term", symbol: w.tickers[0] ?? null });
  return out;
}

/** Where Bluesky searches go: through the account (an app password, read-only use) when one is set, else the public route. */
export interface BlueskyRoute { base: string; headers: Record<string, string>; loggedIn: boolean }

/** Pure: the account's own server from a createSession reply (its DID document), else Bluesky's main one. */
export function pdsOf(session: { didDoc?: { service?: Array<{ id?: string; serviceEndpoint?: string }> } }): string {
  const s = session.didDoc?.service?.find((x) => x.id === "#atproto_pds" || x.id?.endsWith("#atproto_pds"));
  return (s?.serviceEndpoint ?? "https://bsky.social").replace(/\/$/, "");
}

/**
 * Log in with BLUESKY_HANDLE and BLUESKY_APP_PASSWORD (an app password: it can be revoked any time and is only used to
 * search; nothing is posted). Logged in, searches go through the account's own server, which Bluesky does not refuse the
 * way it refuses anonymous searches from cloud addresses. The password never appears in a log or an error.
 */
export async function blueskyRoute(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch): Promise<BlueskyRoute> {
  const identifier = env.BLUESKY_HANDLE?.trim().replace(/^@/, ""), password = env.BLUESKY_APP_PASSWORD?.trim();
  if (!identifier || !password) return { base: "https://api.bsky.app", headers: {}, loggedIn: false };
  const res = await fetchImpl("https://bsky.social/xrpc/com.atproto.server.createSession", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier, password }) });
  if (!res.ok) {
    const why = await res.json().then((j: { error?: string; message?: string }) => `${j.error ?? ""} ${j.message ?? ""}`.trim()).catch(() => "");
    throw new Error(`Bluesky login refused (${res.status}${why ? `: ${why.slice(0, 120)}` : ""}); check BLUESKY_HANDLE and BLUESKY_APP_PASSWORD`);
  }
  const session = await res.json() as { accessJwt: string; didDoc?: { service?: Array<{ id?: string; serviceEndpoint?: string }> } };
  return { base: pdsOf(session), headers: { authorization: `Bearer ${session.accessJwt}`, "atproto-proxy": "did:web:api.bsky.app#bsky_appview" }, loggedIn: true };
}

/** Count the day's posts for terms not counted yet today, a few dozen a run (logged in when an app password is set). */
export async function runBluesky(now: Date, deadline = Date.now() + 200_000, fetchImpl?: typeof fetch): Promise<string> {
  const day = now.toISOString().slice(0, 10);
  const terms = await blueskyTerms();
  const done = new Set((await q(`SELECT term FROM study_bluesky WHERE day = $1`, [day])).map((r) => String(r.term)));
  const pending = terms.filter((t, i) => !done.has(t.term) && terms.findIndex((x) => x.term === t.term) === i);
  if (!pending.length) return `signal studies, Bluesky: all ${terms.length} terms counted today`;
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  let route: BlueskyRoute;
  try { route = await blueskyRoute(process.env, fetchImpl); } catch (e) { return `signal studies, Bluesky: failed: ${e instanceof Error ? e.message : String(e)}`; }
  const todo = pending.slice(0, route.loggedIn ? BLUESKY_PER_RUN_LOGGED_IN : BLUESKY_PER_RUN);
  let counted = 0, failed = 0, lastError = "";
  for (const t of todo) {
    if (Date.now() > deadline) break;
    let n = 0, cursor: string | null = null, capped = false;
    try {
      for (let page = 0; page < BLUESKY_CAP / 100; page++) {
        const j = await getJson(`${route.base}/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(t.term)}&sort=latest&limit=100&since=${encodeURIComponent(since)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { fetchImpl, cacheMs: 0, minIntervalMs: route.loggedIn ? 600 : 1500, headers: route.headers });
        const c = countPage(j, since);
        n += c.n; cursor = c.cursor;
        if (c.reachedOlder || !cursor) break;
        if (page === BLUESKY_CAP / 100 - 1) capped = true;
      }
    } catch (e) {
      failed++; lastError = e instanceof Error ? e.message.slice(0, 100) : String(e);
      // Refused: stop here; the next run continues (asking again at once only prolongs the block).
      if (/\b(403|429)\b/.test(lastError)) break;
      continue;
    }
    await q(`INSERT INTO study_bluesky (day, term, kind, symbol, posts, capped) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (day, term) DO NOTHING`, [day, t.term, t.kind, t.symbol, n, capped]);
    counted++;
  }
  return `signal studies, Bluesky (${route.loggedIn ? "logged in" : "public search"}): ${counted} terms counted (${done.size + counted} of ${terms.length} today)${failed ? `, stopped after a refusal (${lastError}); the next run continues` : ""}`;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Reading the studies (the Signal studies page and its CSV)                                                       */
/* ------------------------------------------------------------------------------------------------------------ */

export const ODDS_BANDS = [
  { key: "low", label: "options gave a 10% move under 20%", lo: 0, hi: 0.2 },
  { key: "mid", label: "20% to 40%", lo: 0.2, hi: 0.4 },
  { key: "high", label: "40% or more", lo: 0.4, hi: Infinity },
] as const;

/** Pure: cards grouped by the options market's odds of a 10% move their way, with how they have done since (held to the latest close). */
export function oddsBands(rows: Array<{ p10: number | null; heldPct: number | null }>): Array<{ key: string; label: string; cards: number; withResult: number; avgHeldPct: number | null; shareUp: number | null }> {
  return ODDS_BANDS.map((b) => {
    const inBand = rows.filter((r) => r.p10 !== null && r.p10 >= b.lo && r.p10 < b.hi);
    const res = inBand.filter((r) => r.heldPct !== null).map((r) => r.heldPct!);
    return { key: b.key, label: b.label, cards: inBand.length, withResult: res.length, avgHeldPct: res.length ? Math.round((res.reduce((a, x) => a + x, 0) / res.length) * 100) / 100 : null, shareUp: res.length ? Math.round((res.filter((x) => x > 0).length / res.length) * 1000) / 1000 : null };
  });
}

export async function loadStudies(limit = 200) {
  const [odds, swings, fedreg, bluesky] = await Promise.all([
    q(`SELECT o.*, x.held_pct FROM study_option_odds o LEFT JOIN call_excursions x ON x.card_id = o.card_id ORDER BY o.card_id DESC LIMIT $1`, [limit]).catch(() => []),
    q(`SELECT * FROM study_pm_swings ORDER BY at DESC LIMIT $1`, [limit]).catch(() => []),
    q(`SELECT * FROM study_fedreg WHERE cardinality(symbols) > 0 OR cardinality(sectors) > 0 ORDER BY first_seen DESC LIMIT $1`, [limit]).catch(() => []),
    q(`SELECT b.*, (SELECT avg(p.posts) FROM study_bluesky p WHERE p.term = b.term AND p.day < b.day AND p.day >= b.day - 7) AS week_avg
       FROM study_bluesky b WHERE b.day = (SELECT max(day) FROM study_bluesky) ORDER BY b.posts DESC LIMIT $1`, [limit]).catch(() => []),
  ]);
  return { odds, swings, fedreg, bluesky };
}
