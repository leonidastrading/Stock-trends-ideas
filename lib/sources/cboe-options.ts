/**
 * Cboe's free delayed option chains (cdn.cboe.com/api/global/delayed_quotes/options/{SYMBOL}.json,
 * checked from Vercel's network on 2026-11-14): every listed contract with bid, ask, implied volatility,
 * volume and open interest, plus the stock's last price. Open interest is the count of contracts still
 * open at the previous close (the OCC publishes it before the open), so a day's new positions show up
 * in the next day's chain. No key needed. When Cboe refuses (a Cloudflare challenge since late Nov 2026, the relay
 * included), Nasdaq's chain is used instead.
 */
import { getTextOrRelay } from "./relay-fetch";

const BROWSER = { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36", accept: "application/json" };

export interface OptionContract { contract: string; type: "call" | "put"; strike: number; expiry: string; oi: number; volume: number; mid: number | null; iv?: number | null; gamma?: number | null }
export interface Chain { symbol: string; spot: number; asOf: string; contracts: OptionContract[] }

/** Pure: the standard contracts of one chain (root = the stock's symbol; adjusted roots such as B1VDA are skipped). */
export function parseChain(json: unknown, symbol: string): Chain | null {
  const d = (json as { data?: { current_price?: number; last_trade_time?: string | null; options?: Array<Record<string, unknown>> } })?.data;
  if (!d?.current_price || !Array.isArray(d.options)) return null;
  const re = new RegExp(`^${symbol.replace(".", "\\.")}(\\d{2})(\\d{2})(\\d{2})([CP])(\\d{8})$`);
  const contracts: OptionContract[] = [];
  for (const o of d.options) {
    const m = String(o.option ?? "").match(re);
    if (!m) continue;
    const bid = Number(o.bid ?? 0), ask = Number(o.ask ?? 0);
    contracts.push({
      contract: String(o.option), type: m[4] === "C" ? "call" : "put", strike: Number(m[5]) / 1000, expiry: `20${m[1]}-${m[2]}-${m[3]}`,
      oi: Math.round(Number(o.open_interest ?? 0)), volume: Math.round(Number(o.volume ?? 0)), mid: ask > 0 ? (bid + ask) / 2 : Number(o.last_trade_price ?? 0) || null,
      // iv is a decimal (0.20 = 20%); options expiring today can show 8+ (800%).
      iv: Number(o.iv) > 0 ? Number(o.iv) : null, gamma: Number.isFinite(Number(o.gamma)) && o.gamma !== null && o.gamma !== undefined ? Number(o.gamma) : null,
    });
  }
  return { symbol, spot: d.current_price, asOf: String(d.last_trade_time ?? "").slice(0, 10), contracts };
}

/** After Cboe refuses, skip it for an hour (Nasdaq serves the chains meanwhile) instead of asking twice for every symbol. */
const CBOE_BACKOFF_MS = 60 * 60_000;

async function cboeBackedOff(fetchImpl?: typeof fetch): Promise<boolean> {
  if (fetchImpl) return false;
  const c = await import("../scout/store").then(({ cacheGet }) => cacheGet<{ reason: string }>("backoff:cboe_options")).catch(() => null);
  return !!c && Date.now() - Date.parse(c.updatedAt) < CBOE_BACKOFF_MS;
}

async function cboeChain(symbol: string, fetchImpl?: typeof fetch): Promise<{ chain: Chain | null; via: string }> {
  // Cboe's CDN refuses Vercel's addresses at times (a Cloudflare challenge): then the relay fetches it.
  const { body, via } = await getTextOrRelay(`https://cdn.cboe.com/api/global/delayed_quotes/options/${encodeURIComponent(symbol)}.json`, { headers: BROWSER, fetchImpl, cacheMs: 0, minIntervalMs: 150, timeoutMs: 30000 });
  return { chain: parseChain(JSON.parse(body), symbol), via };
}

/**
 * One stock's chain: Cboe's (exchange implied volatility and gamma), or Nasdaq's when Cboe refuses (implied
 * volatility solved from the mid price; see nasdaq-options.ts). The health panel says which one served it.
 */
export async function optionChain(symbol: string, fetchImpl?: typeof fetch): Promise<Chain | null> {
  // Its state goes on the health panel: a failing chain is why a dealer-gamma or options reading is missing.
  const report = (ok: boolean, detail: string) => (fetchImpl ? undefined : import("../scout/health").then(({ reportHealth }) => reportHealth("cboe_options", ok, detail)).catch(() => undefined));
  const describe = (c: Chain) => `${symbol}: ${c.contracts.length} contracts, as of ${c.asOf}`;
  let cboeError: string | null = null;
  if (!(await cboeBackedOff(fetchImpl))) {
    try {
      const { chain, via } = await cboeChain(symbol, fetchImpl);
      if (chain && chain.contracts.length > 0) {
        await report(true, `${describe(chain)}, from Cboe${via === "relay" ? " through the relay" : ""}`);
        return chain;
      }
      cboeError = "the reply had no option chain";
    } catch (e) {
      cboeError = e instanceof Error ? e.message.slice(0, 160) : String(e);
      // A refusal (not a stock without options) starts the hour of using Nasdaq only.
      if (!fetchImpl && !/404/.test(cboeError)) await import("../scout/store").then(({ cachePut }) => cachePut("backoff:cboe_options", { reason: cboeError })).catch(() => undefined);
    }
  }
  try {
    const { nasdaqChain } = await import("./nasdaq-options");
    const chain = await nasdaqChain(symbol, fetchImpl);
    if (chain && chain.contracts.length > 0) {
      await report(true, `${describe(chain)}, from Nasdaq (implied volatility solved from mid prices)${cboeError ? `; Cboe refused: ${cboeError}` : "; Cboe skipped for an hour after a refusal"}`);
      return chain;
    }
    throw new Error(`Nasdaq: no option chain for ${symbol}`);
  } catch (e) {
    const msg = `${cboeError ? `Cboe: ${cboeError}; ` : ""}Nasdaq: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`;
    // One stock with no listed options is not the source failing; an index fund or a large stock failing is.
    if (/^(SPY|QQQ|IWM|AAPL|NVDA|MSFT|TSLA|AMZN|META)$/.test(symbol) || !/404|no option chain/.test(msg)) await report(false, `${symbol}: ${msg}`);
    throw new Error(msg);
  }
}
