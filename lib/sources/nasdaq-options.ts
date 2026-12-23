/**
 * Nasdaq's delayed option chains (api.nasdaq.com/api/quote/{SYMBOL}/option-chain), the fallback for Cboe's: since late
 * Nov 2026 cdn.cboe.com redirects to cdn-api.cboe.com behind a Cloudflare challenge that refuses scripts from every
 * address tried, the relay included. Nasdaq gives every listed contract's bid, ask, last, volume and open interest
 * (composite of all exchanges) and the stock's last trade, but no implied volatility or greeks, so the implied
 * volatility is solved here from each contract's mid price (Black-Scholes, no dividends). Gamma is then computed from
 * it downstream, as it is for Cboe's chains. No key needed.
 */
import { getText } from "../http";
import { getTextOrRelay } from "./relay-fetch";
import type { Chain, OptionContract } from "./cboe-options";

const BROWSER = { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36", accept: "application/json" };

const ncdf = (x: number) => {
  // Abramowitz-Stegun 7.1.26 via erf; accurate to about 1e-7, plenty for a volatility solve.
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
};

/** Pure: Black-Scholes price of a European option (no dividends). */
export function bsPrice(type: "call" | "put", spot: number, strike: number, years: number, vol: number, r = 0.04): number {
  const sd = vol * Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (r + (vol * vol) / 2) * years) / sd;
  const d2 = d1 - sd;
  const df = Math.exp(-r * years);
  return type === "call" ? spot * ncdf(d1) - strike * df * ncdf(d2) : strike * df * ncdf(-d2) - spot * ncdf(-d1);
}

/**
 * Pure: the volatility that reproduces a price (bisection between 1% and 500%), or null when the price carries no
 * time value to solve from (at or below intrinsic value, or above what any volatility gives).
 */
export function impliedVol(type: "call" | "put", price: number, spot: number, strike: number, years: number, r = 0.04): number | null {
  if (!(price > 0) || !(spot > 0) || !(strike > 0) || !(years > 0)) return null;
  const intrinsic = Math.max(0, type === "call" ? spot - strike * Math.exp(-r * years) : strike * Math.exp(-r * years) - spot);
  if (price <= intrinsic + 1e-6) return null;
  let lo = 0.01, hi = 5;
  if (bsPrice(type, spot, strike, years, hi, r) < price || bsPrice(type, spot, strike, years, lo, r) > price) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (bsPrice(type, spot, strike, years, mid, r) > price) hi = mid; else lo = mid;
  }
  return Math.round(((lo + hi) / 2) * 10000) / 10000;
}

const num = (v: unknown): number | null => {
  const s = String(v ?? "").replace(/,/g, "").trim();
  if (!s || s === "--" || s === "N/A") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const MONTHS: Record<string, string> = { JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06", JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12" };

/** Pure: the standard contracts of one Nasdaq chain, in the same shape (and contract codes) as Cboe's. `now` sets the time to expiry. */
export function parseNasdaqChain(json: unknown, symbol: string, now = new Date()): Chain | null {
  const d = (json as { data?: { lastTrade?: string; table?: { rows?: Array<Record<string, unknown>> } } })?.data;
  const rows = d?.table?.rows;
  const lt = String(d?.lastTrade ?? "").match(/\$([\d,.]+)\s*\(AS OF ([A-Z]{3}) (\d{1,2}), (\d{4})/i);
  if (!lt || !Array.isArray(rows)) return null;
  const spot = Number(lt[1].replace(/,/g, ""));
  const asOf = `${lt[4]}-${MONTHS[lt[2].toUpperCase()] ?? "01"}-${lt[3].padStart(2, "0")}`;
  if (!(spot > 0)) return null;
  // Each row's drill-down link carries the OCC code: aapl--261130c00270000 (root, yymmdd, c/p, strike x 1000).
  const re = new RegExp(`/${symbol.toLowerCase().replace(".", "\\.")}-*(\\d{6})([cp])(\\d{8})$`);
  const contracts: OptionContract[] = [];
  for (const row of rows) {
    const m = String(row.drillDownURL ?? "").match(re);
    if (!m) continue;
    const expiry = `20${m[1].slice(0, 2)}-${m[1].slice(2, 4)}-${m[1].slice(4, 6)}`;
    const strike = Number(m[3]) / 1000;
    const years = (Date.parse(`${expiry}T21:00:00Z`) - now.getTime()) / (365 * 86400_000);
    for (const [type, p] of [["call", "c_"], ["put", "p_"]] as const) {
      const bid = num(row[`${p}Bid`]) ?? 0, ask = num(row[`${p}Ask`]) ?? 0, last = num(row[`${p}Last`]);
      const mid = ask > 0 && bid > 0 ? (bid + ask) / 2 : last;
      const code = `${symbol.toUpperCase()}${m[1]}${type === "call" ? "C" : "P"}${m[3]}`;
      contracts.push({
        contract: code, type, strike, expiry, oi: Math.round(num(row[`${p}Openinterest`]) ?? 0), volume: Math.round(num(row[`${p}Volume`]) ?? 0), mid: mid && mid > 0 ? mid : null,
        // Solved only where it means something: a two-sided quote, at least a day to run.
        iv: bid > 0 && ask > 0 && years >= 1 / 365 ? impliedVol(type, (bid + ask) / 2, spot, strike, years) : null, gamma: null,
      });
    }
  }
  return { symbol, spot, asOf, contracts };
}

/** Pure: Nasdaq's reply says the symbol is not in that asset class (an ETF asked as a stock answers "Symbol not exists"). */
export const notInClass = (json: unknown) => ((json as { status?: { bCodeMessage?: Array<{ errorMessage?: string }> } })?.status?.bCodeMessage ?? []).some((m) => /symbol not exists/i.test(m.errorMessage ?? ""));

/** A stock's chain, else (for a fund such as USO or XLE) the same symbol asked as an ETF. */
export async function nasdaqChain(symbol: string, fetchImpl?: typeof fetch, now = new Date()): Promise<Chain | null> {
  let json: unknown = null;
  for (const assetclass of ["stocks", "etf"]) {
    const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/option-chain?assetclass=${assetclass}&limit=10000&fromdate=all&todate=undefined&excode=oprac&callput=callput&money=all&type=all`;
    // Nasdaq never answers cloud addresses (22 Dec 2026): after no answer the request goes through the relay.
    json = JSON.parse((await getTextOrRelay(url, { headers: BROWSER, fetchImpl, cacheMs: 0, minIntervalMs: 400, timeoutMs: 12000 })).body);
    if (!notInClass(json)) break;
  }
  return parseNasdaqChain(json, symbol, now);
}
