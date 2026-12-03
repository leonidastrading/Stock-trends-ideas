/**
 * Polymarket as a followed website ("Your websites"). Its pages are drawn by scripts, so the plain page holds no
 * article links; the same list is read from Polymarket's public Gamma API instead: the markets whose odds moved most
 * in the last day (what its "Breaking" view shows), grouped by event. Sports and bets on where a quoted price will
 * be (Bitcoin above $56,000) are left out. Each event that moved becomes
 * one "article" a day, with the odds, the move and the money traded. Free, no key, read-only.
 *
 * Odds are what traders are betting, not facts: the text says so, and the ideas go through research like any other.
 */
import { getJson } from "../http";
import { marketOdds, MIN_VOLUME_24H } from "./polymarket";
import type { Article } from "./site";

export const PM_BREAKING = {
  /** A market counts as moved at this many points of odds in a day. */
  minMovePts: 5,
  /** The least traded in a day for a move to count (the same floor the Polymarket source uses). */
  minVolume24h: MIN_VOLUME_24H,
  /** Markets asked for per page of the API, and pages read on each side (rises, falls) until the moves get small. */
  pageSize: 100, maxPages: 5,
  /** Hours between reads (other sites are read once a day; odds move through the day). */
  everyHours: 4,
};

export interface GammaMarket {
  question: string; slug?: string; outcomes?: string; outcomePrices?: string; oneDayPriceChange?: number; oneWeekPriceChange?: number;
  volume24hr?: number; endDate?: string; closed?: boolean; description?: string; sportsMarketType?: string | null; gameStartTime?: string | null;
  events?: Array<{ slug?: string; title?: string }>;
}

/** Pure: is this address Polymarket's site? */
export function isPolymarketUrl(url: string): boolean {
  try {
    return /(^|\.)polymarket\.com$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

const parse = (s?: string): string[] => { try { return s ? (JSON.parse(s) as string[]) : []; } catch { return []; } };
const signed = (n: number) => `${n >= 0 ? "+" : ""}${n}`;
const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)} million` : `$${Math.round(n / 1000)}k`);

/** Pure: a sports market (a game, a spread, a total): left out, it says nothing about a listed company. */
export const isSports = (m: GammaMarket) => !!m.sportsMarketType || !!m.gameStartTime;

/**
 * Pure: a bet on where a quoted price will be ("Will Bitcoin be above $56,000 on December 4?"). Left out: its odds only
 * restate the price of the coin, index or commodity, which everyone can already see, and a falling coin fills the whole
 * list with its price ladders.
 */
export const isPriceLevel = (m: GammaMarket) =>
  /\$\s?\d/.test(m.question) && /\b(above|below|over|under|hit|reach|dip|close|price|between)\b/i.test(m.question)
  && /\b(bitcoin|btc|ethereum|ether|eth|solana|xrp|dogecoin|bnb|hyperliquid|crypto|s&p|nasdaq|dow|gold|silver|crude|oil|wti|brent|natural gas)\b/i.test(m.question);

/** Pure: one market's line: the odds now, a day ago, the move, the money traded and when it resolves. */
export function marketLine(m: GammaMarket): string | null {
  const o = marketOdds(m);
  if (!o || o.dayChange === null) return null;
  const outcomes = parse(m.outcomes);
  const side = (outcomes.find((x) => x.toLowerCase() === "yes") ?? outcomes[0] ?? "yes").toLowerCase();
  return `"${m.question}": ${o.yes}% ${side} now, ${o.yes - o.dayChange}% a day ago (${signed(o.dayChange)} points in a day${o.weekChange === null ? "" : `, ${signed(o.weekChange)} in a week`}); ${money(m.volume24hr ?? 0)} traded in 24 hours${m.endDate ? `; resolves by ${m.endDate.slice(0, 10)}` : ""}`;
}

/**
 * Pure: the day's moved markets as articles, one per event, biggest move first. The address carries the day, so an
 * event that moves again on a later day is read again.
 */
export function breakingArticles(markets: GammaMarket[], now: Date, max = 40): Article[] {
  const day = now.toISOString().slice(0, 10);
  const moved = markets.filter((m) => !m.closed && !isSports(m) && !isPriceLevel(m) && (m.volume24hr ?? 0) >= PM_BREAKING.minVolume24h && Math.abs(Math.round((m.oneDayPriceChange ?? 0) * 100)) >= PM_BREAKING.minMovePts);
  const byEvent = new Map<string, { title: string; markets: GammaMarket[] }>();
  const seen = new Set<string>();
  for (const m of moved) {
    const key = m.slug ?? m.question;
    if (seen.has(key)) continue;
    seen.add(key);
    const slug = m.events?.[0]?.slug ?? m.slug;
    if (!slug) continue;
    const e = byEvent.get(slug) ?? { title: m.events?.[0]?.title ?? m.question, markets: [] };
    e.markets.push(m);
    byEvent.set(slug, e);
  }
  const move = (m: GammaMarket) => Math.abs(m.oneDayPriceChange ?? 0);
  return [...byEvent.entries()]
    .map(([slug, e]) => ({ slug, title: e.title, markets: e.markets.sort((a, b) => move(b) - move(a)) }))
    .sort((a, b) => move(b.markets[0]) - move(a.markets[0]))
    .slice(0, max)
    .map((e) => {
      const top = e.markets[0], o = marketOdds(top)!;
      const lines = e.markets.slice(0, 8).map(marketLine).filter((l): l is string => !!l);
      const rules = (top.description ?? "").replace(/\s+/g, " ").trim().slice(0, 900);
      return {
        url: `https://polymarket.com/event/${e.slug}?moved=${day}`,
        title: `Prediction market odds moved: ${e.title} (${signed(o.dayChange ?? 0)} points in a day, now ${o.yes}%)`.slice(0, 300),
        published: now.toISOString(),
        summary: [
          `Polymarket, a prediction market: traders' odds on "${e.title}" moved sharply in the last 24 hours (read ${now.toISOString().slice(0, 16).replace("T", " ")} UTC). Odds are what traders are betting with real money, not facts; a sharp move usually follows news, so find the news before treating it as an idea.`,
          `Markets in this event that moved ${PM_BREAKING.minMovePts} points or more, with at least ${money(PM_BREAKING.minVolume24h)} traded in a day:`,
          ...lines.map((l) => `- ${l}`),
          rules ? `How the top market resolves: ${rules}` : "",
        ].filter(Boolean).join("\n"),
      };
    });
}

/** Read the day's biggest movers from the Gamma API: rises and falls, page by page until the moves get small. */
export async function readPolymarketBreaking(now = new Date(), fetchImpl?: typeof fetch): Promise<Article[]> {
  const all: GammaMarket[] = [];
  for (const ascending of [false, true]) {
    for (let page = 0; page < PM_BREAKING.maxPages; page++) {
      const rows = await getJson<GammaMarket[]>(`https://gamma-api.polymarket.com/markets?active=true&closed=false&order=oneDayPriceChange&ascending=${ascending}&limit=${PM_BREAKING.pageSize}&offset=${page * PM_BREAKING.pageSize}&volume_num_min=${PM_BREAKING.minVolume24h}`, { cacheMs: 0, retries: 1, timeoutMs: 20_000, fetchImpl });
      if (!Array.isArray(rows) || !rows.length) break;
      all.push(...rows);
      const last = Math.abs(Math.round((rows.at(-1)?.oneDayPriceChange ?? 0) * 100));
      if (rows.length < PM_BREAKING.pageSize || last < PM_BREAKING.minMovePts) break;
    }
  }
  return breakingArticles(all, now);
}

/** An event page's text for the reader: its markets' odds from the API (the page itself is drawn by scripts). Empty on failure. */
export async function polymarketEventText(url: string, max = 3000, fetchImpl?: typeof fetch): Promise<string> {
  const slug = new URL(url).pathname.match(/^\/event\/([^/]+)/)?.[1];
  if (!slug) return "";
  try {
    const events = await getJson<Array<{ title?: string; description?: string; markets?: GammaMarket[] }>>(`https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(slug)}`, { cacheMs: 0, retries: 0, timeoutMs: 12_000, fetchImpl });
    const e = events?.[0];
    if (!e) return "";
    const lines = (e.markets ?? []).filter((m) => !m.closed).sort((a, b) => Math.abs(b.oneDayPriceChange ?? 0) - Math.abs(a.oneDayPriceChange ?? 0)).slice(0, 12).map(marketLine).filter((l): l is string => !!l);
    return [`Polymarket (a prediction market; odds are bets, not facts): ${e.title ?? slug}`, ...lines.map((l) => `- ${l}`), (e.description ?? "").replace(/\s+/g, " ").trim()].filter(Boolean).join("\n").slice(0, max);
  } catch {
    return "";
  }
}
