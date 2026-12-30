/**
 * Read-only Alpaca client: daily bars, news, calendar. It can only issue GET
 * requests to an allowlist; there is no code path that places, modifies or
 * cancels an order anywhere in this app.
 */

import { parseCalendar, type Session } from "./time";

export const DATA_HOST = "https://data.alpaca.markets";
export const TRADING_HOST = "https://api.alpaca.markets";
export const PAPER_TRADING_HOST = "https://paper-api.alpaca.markets";

const ALLOWED: Record<string, RegExp[]> = {
  [DATA_HOST]: [/^\/v2\/stocks\/bars$/, /^\/v2\/stocks\/quotes$/, /^\/v2\/stocks\/trades\/latest$/, /^\/v2\/stocks\/snapshots$/, /^\/v1beta1\/screener\/stocks\/movers$/, /^\/v1beta1\/news$/, /^\/v1beta1\/options\/snapshots\/[A-Z][A-Z.]{0,9}$/],
  // Calendar and asset metadata (what a symbol currently is; the list of stocks for the search box) only: never orders, positions or the account.
  [TRADING_HOST]: [/^\/v2\/calendar$/, /^\/v2\/assets$/, /^\/v2\/assets\/[A-Z][A-Z.]{0,9}$/],
  [PAPER_TRADING_HOST]: [/^\/v2\/calendar$/, /^\/v2\/assets$/, /^\/v2\/assets\/[A-Z][A-Z.]{0,9}$/],
};

export { decodeEntities } from "./entities";
import { isEnglishHeadline } from "./language";
import { decodeEntities } from "./entities";

export interface AlpacaCreds {
  keyId: string;
  secretKey: string;
}

export class AlpacaError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function credsFromEnv(env: NodeJS.ProcessEnv = process.env): AlpacaCreds | null {
  const keyId = env.ALPACA_API_KEY_ID;
  const secretKey = env.ALPACA_API_SECRET_KEY;
  return keyId && secretKey ? { keyId, secretKey } : null;
}

export function referenceHostFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env.ALPACA_PAPER === "true" ? PAPER_TRADING_HOST : TRADING_HOST;
}

export function assertReadOnlyEndpoint(host: string, path: string): void {
  const rules = ALLOWED[host];
  if (!rules || !rules.some((re) => re.test(path))) throw new Error(`Refusing non-allowlisted Alpaca endpoint ${host}${path} (read-only)`);
}

/**
 * price: the latest trade (IEX); dailyClose: the last price of the daily bar (today's close once the session is over);
 * prevClose: the session before the daily bar's; mid: the IEX quote midpoint, when the quote is sane.
 */
export interface Snapshot { price: number; at: string | null; prevClose: number | null; sessionDate: string | null; volume?: number | null; dailyClose?: number | null; mid?: number | null; /** The latest IEX quote (null when none). */ bid?: number | null; ask?: number | null; /** priced from the whole market's 15-minute-delayed bars (no recent IEX trade) */ delayed?: boolean }
/**
 * Pure: symbols whose latest IEX trade is more than 20 minutes old during the regular session (9:46 AM to 4:15 PM ET,
 * weekdays), so their price is better taken from the whole market's delayed bars.
 */
export function staleSymbols(snaps: Record<string, Snapshot>, now: Date): string[] {
  const et = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const mins = et.getHours() * 60 + et.getMinutes(), dow = et.getDay();
  if (dow === 0 || dow === 6 || mins < 9 * 60 + 46 || mins > 16 * 60 + 15) return [];
  return Object.entries(snaps).filter(([, s]) => !s.at || now.getTime() - Date.parse(s.at) > 20 * 60000).map(([sym]) => sym);
}

/** Pure: the last quote at or before `at` with a real bid and ask (both above zero, ask not below bid). */
export function lastQuoteBefore(quotes: Array<{ t: string; bp: number; ap: number }>, at: Date): { bid: number; ask: number; t: string } | null {
  let best: { bid: number; ask: number; t: string } | null = null;
  for (const q of quotes) if (Date.parse(q.t) <= at.getTime() && q.bp > 0 && q.ap > 0 && q.ap >= q.bp && (!best || q.t >= best.t)) best = { bid: q.bp, ask: q.ap, t: q.t };
  return best;
}

/** Pure: take each symbol's last whole-market bar when it is newer than its IEX trade. */
export function applyLatestBars(snaps: Record<string, Snapshot>, bars: Record<string, Array<{ t: string; c: number }>>): void {
  for (const [sym, rows] of Object.entries(bars)) {
    const last = rows?.reduce<{ t: string; c: number } | null>((m, r) => (!m || r.t > m.t ? r : m), null);
    const s = snaps[sym];
    if (!s || !last || !(last.c > 0) || (s.at && Date.parse(last.t) <= Date.parse(s.at))) continue;
    snaps[sym] = { ...s, price: last.c, at: last.t, delayed: true };
  }
}

export interface Mover { symbol: string; price: number; changePct: number }

export interface Asset { symbol: string; name: string; exchange: string; active: boolean; tradable: boolean; /** Whether the broker's data says the stock can be sold short, and whether it is on the easy-to-borrow list. */ shortable?: boolean; easyToBorrow?: boolean; /** Alpaca's newer field (easy_to_borrow is being retired): easy_to_borrow | hard_to_borrow. */ borrowStatus?: string }

export interface MinuteBar { t: string; o: number; h: number; l: number; c: number; v: number }

export interface DailyBar {
  symbol: string;
  date: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface NewsItem {
  id: number;
  /** When the news happened: the post time, or for a re-post ("Reported Sunday, …") that day. */
  ts: string;
  headline: string;
  summary: string;
  symbols: string[];
  source: string;
  url: string;
  /** Set on a re-post of earlier news: when it was re-posted. */
  repostedAt?: string;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const ET_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/**
 * Pure: Benzinga re-posts earlier stories with a "Reported Friday, …" (or "Reported Earlier, …") prefix, mostly on
 * Monday mornings. Returns when the news happened (noon ET of the named day, never after the re-post), or null when
 * the headline is not a re-post.
 */
export function repostedFrom(headline: string, postedIso: string): string | null {
  const m = /^\s*reported\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday|earlier|yesterday|last week)\b\s*,?/i.exec(headline);
  if (!m) return null;
  const posted = new Date(postedIso);
  const word = m[1].toLowerCase();
  const day = new Date(`${ET_DATE.format(posted)}T12:00:00Z`);
  const back = word === "yesterday" ? 1 : word === "earlier" ? 0 : word === "last week" ? 7 : (day.getUTCDay() - WEEKDAYS.indexOf(word) + 7) % 7;
  const date = new Date(day.getTime() - back * 86400_000).toISOString().slice(0, 10);
  const noonEt = new Date(`${date}T17:00:00Z`);
  return new Date(Math.min(noonEt.getTime(), posted.getTime())).toISOString();
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class AlpacaClient {
  private readonly fetchImpl: typeof fetch;
  private referenceHost: string;
  private lastRequestAt = 0;

  constructor(private readonly opts: { creds: AlpacaCreds; referenceHost?: string; fetchImpl?: typeof fetch; maxRetries?: number }) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.referenceHost = opts.referenceHost ?? TRADING_HOST;
  }

  /** The only network primitive here: GET with allowlist, a 190/min throttle and retries. */
  async get<T>(host: string, path: string, params: Record<string, string | number | boolean | undefined>): Promise<T> {
    assertReadOnlyEndpoint(host, path);
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    const url = `${host}${path}?${qs}`;
    const maxRetries = this.opts.maxRetries ?? 4;
    for (let attempt = 0; ; attempt++) {
      const wait = this.lastRequestAt + 320 - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastRequestAt = Date.now();
      let res: Response;
      try {
        res = await this.fetchImpl(url, { method: "GET", headers: { "APCA-API-KEY-ID": this.opts.creds.keyId, "APCA-API-SECRET-KEY": this.opts.creds.secretKey, accept: "application/json" } });
      } catch (err) {
        if (attempt >= maxRetries) throw err;
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (res.ok) return (await res.json()) as T;
      const body = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        await sleep(Math.min(1000 * 2 ** attempt, 30000));
        continue;
      }
      throw new AlpacaError(`Alpaca ${res.status} on ${path}: ${body.slice(0, 200)}`, res.status);
    }
  }

  /**
   * Reference data (calendar, asset metadata) lives on the trading host, and paper keys only work on the
   * paper host (live keys only on the live one). If the configured host refuses the keys, try the other
   * once and keep using whichever answered.
   */
  private async refGet<T>(path: string, params: Record<string, string | number | boolean | undefined>): Promise<T> {
    try {
      return await this.get<T>(this.referenceHost, path, params);
    } catch (err) {
      if (!(err instanceof AlpacaError && (err.status === 401 || err.status === 403))) throw err;
      const other = this.referenceHost === PAPER_TRADING_HOST ? TRADING_HOST : PAPER_TRADING_HOST;
      const r = await this.get<T>(other, path, params);
      this.referenceHost = other;
      return r;
    }
  }

  /**
   * Daily bars (split-adjusted unless asked) for symbols in [start, end], all pages. The free plan's default feed is
   * IEX (a few percent of all trading); "sip" is the whole market, allowed on the free plan up to 15 minutes ago.
   */
  async getDailyBars(symbols: readonly string[], start: string, end: string, opts: BarOptions = {}): Promise<DailyBar[]> {
    const feed = opts.feed ?? "iex";
    const endAt = feed === "sip" ? new Date(Math.min(Date.parse(`${end}T23:59:59Z`), Date.now() - 16 * 60000)).toISOString() : `${end}T23:59:59Z`;
    const out: DailyBar[] = [];
    for (let i = 0; i < symbols.length; i += 100) {
      const chunk = symbols.slice(i, i + 100);
      let pageToken: string | undefined;
      do {
        const resp = await this.get<{ bars: Record<string, Array<{ t: string; o: number; h: number; l: number; c: number; v: number }>> | null; next_page_token?: string | null }>(
          DATA_HOST, "/v2/stocks/bars",
          { symbols: chunk.join(","), timeframe: "1Day", start: `${start}T00:00:00Z`, end: endAt, adjustment: opts.adjustment ?? "split", feed, sort: "asc", limit: 10000, page_token: pageToken },
        );
        for (const [symbol, rows] of Object.entries(resp.bars ?? {})) for (const r of rows ?? []) out.push({ symbol, date: r.t.slice(0, 10), o: r.o, h: r.h, l: r.l, c: r.c, v: r.v });
        pageToken = resp.next_page_token ?? undefined;
      } while (pageToken);
    }
    return out;
  }

  /** One stock's 1-minute bars (extended hours included) in [start, end]; free data is the IEX feed. */
  /**
   * The whole market's best bid and offer (SIP) in force at a moment: the last quote at or before `at`, read from the
   * minute before it. Free accounts can read SIP quotes once they are 15 minutes old. Null when there is none.
   */
  async getQuoteAt(symbol: string, at: Date): Promise<{ bid: number; ask: number; t: string } | null> {
    const r = await this.get<{ quotes?: Record<string, Array<{ t: string; bp: number; ap: number }>> }>(DATA_HOST, "/v2/stocks/quotes", { symbols: symbol, start: new Date(at.getTime() - 60_000).toISOString(), end: at.toISOString(), feed: "sip", limit: 10000, sort: "asc" });
    return lastQuoteBefore(r.quotes?.[symbol] ?? [], at);
  }

  async getMinuteBars(symbol: string, start: Date, end: Date, feed: "iex" | "sip" = "iex"): Promise<MinuteBar[]> {
    const out: MinuteBar[] = [];
    let pageToken: string | undefined;
    // The whole market's bars are free only up to 15 minutes ago.
    if (feed === "sip") end = new Date(Math.min(end.getTime(), Date.now() - 16 * 60000));
    if (end <= start) return out;
    do {
      const resp = await this.get<{ bars: Record<string, Array<{ t: string; o: number; h: number; l: number; c: number; v: number }>> | null; next_page_token?: string | null }>(
        DATA_HOST, "/v2/stocks/bars",
        { symbols: symbol, timeframe: "1Min", start: start.toISOString(), end: end.toISOString(), adjustment: "raw", feed, sort: "asc", limit: 10000, page_token: pageToken },
      );
      for (const r of resp.bars?.[symbol] ?? []) out.push({ t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v });
      pageToken = resp.next_page_token ?? undefined;
    } while (pageToken);
    return out;
  }

  /** Headlines tagged with any of `symbols` in [start, end), newest first, up to `max`. */
  async getNews(symbols: string[], start: Date, end: Date, max = 500): Promise<NewsItem[]> {
    const out: NewsItem[] = [];
    let pageToken: string | undefined;
    do {
      const resp = await this.get<{ news: Array<{ id: number; headline: string; summary?: string; created_at: string; symbols?: string[]; source?: string; url?: string }> | null; next_page_token?: string | null }>(
        DATA_HOST, "/v1beta1/news",
        { start: start.toISOString(), end: end.toISOString(), symbols: symbols.join(","), sort: "desc", include_content: false, exclude_contentless: false, limit: 50, page_token: pageToken },
      );
      for (const n of resp.news ?? []) {
        const posted = new Date(n.created_at).toISOString();
        const headline = decodeEntities(n.headline ?? "");
        // A translation of a press release (the wires publish each in several languages) is not a second piece of news.
        if (!isEnglishHeadline(headline, n.url)) continue;
        // A re-post of earlier news is dated when the news happened, so nothing treats it as fresh.
        const from = repostedFrom(headline, posted);
        out.push({ id: n.id, ts: from ?? posted, headline, summary: decodeEntities(n.summary ?? ""), symbols: n.symbols ?? [], source: n.source ?? "", url: n.url ?? "", ...(from ? { repostedAt: posted } : {}) });
      }
      pageToken = resp.next_page_token ?? undefined;
    } while (pageToken && out.length < max);
    // The whole stream's state goes on the health panel (in production only: tests pass their own fetch).
    if (!symbols.length && !this.opts.fetchImpl) await import("./scout/health").then(({ reportHealth }) => reportHealth("news_stream", true, `${out.length} headlines`)).catch(() => undefined);
    // Foreign listings tagged with the US symbol of the same letters are taken off (see news-symbols.ts).
    return (await import("./scout/news-symbols")).cleanNews(out);
  }

  /** One page (50) of news for these symbols in [start, end], oldest first, with the token for the next page: for long historical reads that are paced and resumed. */
  async getNewsPage(symbols: string[], start: Date, end: Date, pageToken?: string | null): Promise<{ items: NewsItem[]; next: string | null }> {
    const resp = await this.get<{ news: Array<{ id: number; headline: string; summary?: string; created_at: string; symbols?: string[]; source?: string; url?: string }> | null; next_page_token?: string | null }>(
      DATA_HOST, "/v1beta1/news",
      { start: start.toISOString(), end: end.toISOString(), symbols: symbols.join(","), sort: "asc", include_content: false, exclude_contentless: false, limit: 50, page_token: pageToken ?? undefined },
    );
    const items = (resp.news ?? []).map((n) => ({ id: n.id, ts: new Date(n.created_at).toISOString(), headline: decodeEntities(n.headline ?? ""), summary: "", symbols: n.symbols ?? [], source: n.source ?? "", url: n.url ?? "" }));
    return { items: await (await import("./scout/news-symbols")).cleanNews(items), next: resp.next_page_token ?? null };
  }

  /** Option contract snapshots (market data only) for one underlying: contract symbol → implied volatility. Free accounts get the 15-minute-delayed indicative feed. */
  async getOptionSnapshots(underlying: string, q: { type?: "call" | "put"; strikeGte?: number; strikeLte?: number; expiryGte?: string; expiryLte?: string }): Promise<Record<string, { impliedVolatility?: number | null }>> {
    const out: Record<string, { impliedVolatility?: number | null }> = {};
    let pageToken: string | undefined;
    let pages = 0;
    do {
      const resp = await this.get<{ snapshots?: Record<string, { impliedVolatility?: number | null }> | null; next_page_token?: string | null }>(
        DATA_HOST, `/v1beta1/options/snapshots/${encodeURIComponent(underlying)}`,
        { type: q.type, strike_price_gte: q.strikeGte, strike_price_lte: q.strikeLte, expiration_date_gte: q.expiryGte, expiration_date_lte: q.expiryLte, limit: 1000, page_token: pageToken },
      );
      Object.assign(out, resp.snapshots ?? {});
      pageToken = resp.next_page_token ?? undefined;
    } while (pageToken && ++pages < 5);
    return out;
  }

  /** The latest trade per symbol on one feed (free accounts: IEX in real time). */
  async getLatestTrades(symbols: readonly string[], feed: "iex" | "sip" = "iex"): Promise<Record<string, { p: number; t: string }>> {
    const out: Record<string, { p: number; t: string }> = {};
    for (let i = 0; i < symbols.length; i += 200) {
      const r = await this.get<{ trades?: Record<string, { p: number; t: string }> }>(DATA_HOST, "/v2/stocks/trades/latest", { symbols: symbols.slice(i, i + 200).join(","), feed });
      for (const [s, x] of Object.entries(r.trades ?? {})) if (x && x.p > 0) out[s] = { p: x.p, t: x.t };
    }
    return out;
  }

  /** 1-minute bars (extended hours included) for many symbols in [start, end], all pages, with each bar's VWAP. SIP is free up to 15 minutes ago. */
  async getMinuteBarsMany(symbols: readonly string[], start: Date, end: Date, feed: "iex" | "sip" = "sip"): Promise<Record<string, Array<MinuteBar & { vw?: number }>>> {
    const out: Record<string, Array<MinuteBar & { vw?: number }>> = {};
    if (feed === "sip") end = new Date(Math.min(end.getTime(), Date.now() - 16 * 60000));
    if (end <= start) return out;
    for (let i = 0; i < symbols.length; i += 100) {
      let pageToken: string | undefined;
      do {
        const resp = await this.get<{ bars: Record<string, Array<{ t: string; o: number; h: number; l: number; c: number; v: number; vw?: number }>> | null; next_page_token?: string | null }>(
          DATA_HOST, "/v2/stocks/bars",
          { symbols: symbols.slice(i, i + 100).join(","), timeframe: "1Min", start: start.toISOString(), end: end.toISOString(), adjustment: "raw", feed, sort: "asc", limit: 10000, page_token: pageToken },
        );
        for (const [s, rows] of Object.entries(resp.bars ?? {})) for (const r of rows ?? []) (out[s] ??= []).push({ t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v, vw: r.vw });
        pageToken = resp.next_page_token ?? undefined;
      } while (pageToken);
    }
    return out;
  }

  /** The last real bid and ask at or before `at` on one feed (read newest first from the minute before it). SIP is free once 15 minutes old. */
  async getQuoteOn(symbol: string, at: Date, feed: "iex" | "sip"): Promise<{ bid: number; ask: number; t: string } | null> {
    const r = await this.get<{ quotes?: Record<string, Array<{ t: string; bp: number; ap: number }>> }>(DATA_HOST, "/v2/stocks/quotes", { symbols: symbol, start: new Date(at.getTime() - 60_000).toISOString(), end: at.toISOString(), feed, limit: 1000, sort: "desc" });
    return lastQuoteBefore(r.quotes?.[symbol] ?? [], at);
  }

  /** Latest trade and the last two daily bars per symbol (market data only; free accounts get the IEX feed). */
  async getSnapshots(symbols: readonly string[]): Promise<Record<string, Snapshot>> {
    const out: Record<string, Snapshot> = {};
    for (let i = 0; i < symbols.length; i += 100) {
      const resp = await this.get<Record<string, { latestTrade?: { p: number; t: string } | null; latestQuote?: { ap?: number; bp?: number } | null; dailyBar?: { c: number; t: string; v?: number } | null; prevDailyBar?: { c: number; t: string } | null } | null>>(
        DATA_HOST, "/v2/stocks/snapshots", { symbols: symbols.slice(i, i + 100).join(","), feed: "iex" },
      );
      for (const [sym, s] of Object.entries(resp ?? {})) {
        const price = s?.latestTrade?.p ?? s?.dailyBar?.c ?? null;
        if (!s || price === null) continue;
        const ap = s.latestQuote?.ap ?? 0, bp = s.latestQuote?.bp ?? 0;
        const mid = ap > 0 && bp > 0 && ap >= bp && ap / bp <= 1.03 ? (ap + bp) / 2 : null;
        out[sym] = { price, at: s.latestTrade?.t ?? s.dailyBar?.t ?? null, prevClose: s.prevDailyBar?.c ?? null, sessionDate: s.dailyBar?.t ? s.dailyBar.t.slice(0, 10) : null, volume: s.dailyBar?.v ?? null, dailyClose: s.dailyBar?.c ?? null, mid, bid: bp > 0 ? bp : null, ask: ap > 0 ? ap : null };
      }
    }
    // A thinly traded stock can go hours without an IEX trade: its "latest" price is then hours (or days) old. During
    // the session, those are priced from the whole market's 1-minute bars instead (free up to 15 minutes ago).
    const stale = staleSymbols(out, new Date());
    if (stale.length) {
      const end = new Date(Date.now() - 16 * 60000), start = new Date(Date.now() - 4 * 3600_000);
      for (let i = 0; i < stale.length; i += 100) {
        let pageToken: string | undefined, pages = 0;
        do {
          const resp = await this.get<{ bars: Record<string, Array<{ t: string; c: number }>> | null; next_page_token?: string | null }>(
            DATA_HOST, "/v2/stocks/bars",
            { symbols: stale.slice(i, i + 100).join(","), timeframe: "1Min", start: start.toISOString(), end: end.toISOString(), adjustment: "raw", feed: "sip", sort: "asc", limit: 10000, page_token: pageToken },
          ).catch(() => null);
          applyLatestBars(out, resp?.bars ?? {});
          pageToken = resp?.next_page_token ?? undefined;
        } while (pageToken && ++pages < 10);
      }
    }
    return out;
  }

  /** The day's biggest gainers and losers across US stocks (market data screener). */
  async getMovers(top = 20): Promise<{ gainers: Mover[]; losers: Mover[] }> {
    const r = await this.get<{ gainers?: Array<{ symbol: string; price: number; percent_change: number }>; losers?: Array<{ symbol: string; price: number; percent_change: number }> }>(DATA_HOST, "/v1beta1/screener/stocks/movers", { top });
    const map = (xs?: Array<{ symbol: string; price: number; percent_change: number }>) => (xs ?? []).map((x) => ({ symbol: x.symbol, price: x.price, changePct: x.percent_change }));
    return { gainers: map(r.gainers), losers: map(r.losers) };
  }

  /** What a symbol currently is: issuer name, exchange, whether it trades. Null when the symbol is unknown. */
  async getAsset(symbol: string): Promise<Asset | null> {
    try {
      const a = await this.refGet<{ symbol: string; name?: string; exchange?: string; status?: string; tradable?: boolean; class?: string; shortable?: boolean; easy_to_borrow?: boolean; borrow_status?: string }>(`/v2/assets/${encodeURIComponent(symbol)}`, {});
      return { symbol: a.symbol, name: a.name ?? "", exchange: a.exchange ?? "", active: a.status === "active", tradable: !!a.tradable, ...(typeof a.shortable === "boolean" ? { shortable: a.shortable } : {}), ...(typeof a.easy_to_borrow === "boolean" ? { easyToBorrow: a.easy_to_borrow } : {}), ...(typeof a.borrow_status === "string" ? { borrowStatus: a.borrow_status } : {}) };
    } catch (err) {
      if (err instanceof AlpacaError && (err.status === 404 || err.status === 422)) return null;
      throw err;
    }
  }

  /** Every active US stock and ETF: symbol, name, exchange (for the ticker search). */
  async listAssets(): Promise<Array<{ symbol: string; name: string; exchange: string }>> {
    const xs = await this.refGet<Array<{ symbol: string; name?: string; exchange?: string; tradable?: boolean }>>("/v2/assets", { status: "active", asset_class: "us_equity" });
    return xs.filter((a) => a.tradable !== false).map((a) => ({ symbol: a.symbol, name: a.name ?? "", exchange: a.exchange ?? "" }));
  }

  async getCalendar(start: string, end: string): Promise<Session[]> {
    return parseCalendar(await this.refGet("/v2/calendar", { start, end }));
  }
}

export interface BarOptions { feed?: "iex" | "sip"; adjustment?: "split" | "raw" | "all" }

/** Market-data interface the scout depends on; tests supply a fake. */
export interface MarketData {
  getDailyBars(symbols: readonly string[], start: string, end: string, opts?: BarOptions): Promise<DailyBar[]>;
  getNews(symbols: string[], start: Date, end: Date, max?: number): Promise<NewsItem[]>;
  /** Optional: one page of news, oldest first, with the next page's token (long historical reads). */
  getNewsPage?(symbols: string[], start: Date, end: Date, pageToken?: string | null): Promise<{ items: NewsItem[]; next: string | null }>;
  /** Optional: one stock's 1-minute bars (market data only). */
  getMinuteBars?(symbol: string, start: Date, end: Date, feed?: "iex" | "sip"): Promise<MinuteBar[]>;
  getQuoteAt?(symbol: string, at: Date): Promise<{ bid: number; ask: number; t: string } | null>;
  getCalendar(start: string, end: string): Promise<Session[]>;
  /** Optional: what a symbol currently is (asset metadata). */
  getAsset?(symbol: string): Promise<Asset | null>;
  /** Optional: every active US stock and ETF (reference data only). */
  listAssets?(): Promise<Array<{ symbol: string; name: string; exchange: string }>>;
  /** Optional: the day's biggest movers (market data only). */
  getMovers?(top?: number): Promise<{ gainers: Mover[]; losers: Mover[] }>;
  /** Optional: the latest trade per symbol on one feed. */
  getLatestTrades?(symbols: readonly string[], feed?: "iex" | "sip"): Promise<Record<string, { p: number; t: string }>>;
  /** Optional: 1-minute bars for many symbols at once, with VWAP. */
  getMinuteBarsMany?(symbols: readonly string[], start: Date, end: Date, feed?: "iex" | "sip"): Promise<Record<string, Array<MinuteBar & { vw?: number }>>>;
  /** Optional: the last real bid and ask at or before a moment on one feed. */
  getQuoteOn?(symbol: string, at: Date, feed: "iex" | "sip"): Promise<{ bid: number; ask: number; t: string } | null>;
  /** Optional: latest price and the previous close (market data only). */
  getSnapshots?(symbols: readonly string[]): Promise<Record<string, Snapshot>>;
  /** Optional: option-chain implied volatility (market data only). */
  getOptionSnapshots?(underlying: string, q: { type?: "call" | "put"; strikeGte?: number; strikeLte?: number; expiryGte?: string; expiryLte?: string }): Promise<Record<string, { impliedVolatility?: number | null }>>;
}

export function marketDataFromEnv(env: NodeJS.ProcessEnv = process.env): MarketData | null {
  const creds = credsFromEnv(env);
  return creds ? new AlpacaClient({ creds, referenceHost: referenceHostFromEnv(env) }) : null;
}
