/**
 * Market capitalisation with no paid feed: shares outstanding from the SEC's XBRL frames (dei
 * EntityCommonStockSharesOutstanding, the cover-page count of every filer, one request a quarter) times the last close.
 * For the earnings calendar from Finnhub, which has no market caps (Nasdaq's calendar, which had them, stopped answering
 * cloud addresses and then the Mac relay too, 25 Dec 2026). One class of shares per company: a company with several
 * classes is understated.
 */
import { getJson } from "../http";
import { secTickerList } from "./edgar";

type Frame = { data?: Array<{ cik: number; end: string; val: number }> };

/** Pure: the calendar quarters to read, newest first ("CY2026Q4I", "CY2026Q3I", "CY2026Q2I"). */
export function framesFor(date: string, n = 3): string[] {
  let y = Number(date.slice(0, 4)), q = Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1;
  const out: string[] = [];
  for (let i = 0; i < n; i++) { out.push(`CY${y}Q${q}I`); q -= 1; if (q === 0) { q = 4; y -= 1; } }
  return out;
}

/** Pure: the latest share count per company across frames. */
export function latestShares(frames: Frame[]): Map<string, number> {
  const best = new Map<string, { end: string; val: number }>();
  for (const f of frames) for (const r of f.data ?? []) {
    const k = String(r.cik), cur = best.get(k);
    if (r.val > 0 && (!cur || r.end > cur.end)) best.set(k, { end: r.end, val: r.val });
  }
  return new Map([...best].map(([k, v]) => [k, v.val]));
}

let cache: { at: number; byTicker: Map<string, number> } | null = null;

/** Shares outstanding by ticker (every SEC filer with a cover-page count), cached for 12 hours. */
export async function sharesByTicker(date: string, env: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch): Promise<Map<string, number>> {
  if (cache && Date.now() - cache.at < 12 * 3600_000) return cache.byTicker;
  const ua = env.SEC_USER_AGENT?.trim() || "TrendScout research contact@example.com";
  const headers = { "user-agent": ua, "accept-encoding": "gzip, deflate" };
  const frames = await Promise.all(framesFor(date).map((f) => getJson<Frame>(`https://data.sec.gov/api/xbrl/frames/dei/EntityCommonStockSharesOutstanding/shares/${f}.json`, { headers, minIntervalMs: 150, cacheMs: 12 * 3600_000, fetchImpl }).catch(() => ({}) as Frame)));
  const byCik = latestShares(frames);
  const tickers = await secTickerList(ua, fetchImpl);
  const byTicker = new Map<string, number>();
  for (const t of tickers) { const s = byCik.get(t.cik); if (s && !byTicker.has(t.ticker)) byTicker.set(t.ticker, s); }
  cache = { at: Date.now(), byTicker };
  return byTicker;
}
