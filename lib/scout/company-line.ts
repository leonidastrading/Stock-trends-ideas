/**
 * One line on what a company does, for the top of a card: the opening of its own Wikipedia article and the industry
 * the SEC files it under. Looked up once per stock and kept (no AI, nothing guessed: when neither source is sure of
 * the company, the line is left out).
 */
import { getJson } from "../http";
import { secTickerList } from "../sources/edgar";
import { companyArticle } from "../sources/wikipedia";
import * as store from "./store";

export interface CompanyAbout { symbol: string; at: string; about: string | null; article: string | null; industry: string | null; /** The industry the SEC files the company under (more specific than a vendor's, which often repeats the sector). */ sic?: string | null; /** Which version of the lookup wrote this (an older one is looked up again). */ rev?: number }
const UA = { "user-agent": "trend-scout/0.1 (research dashboard)" };
/** `rev`: raise it when the lookup gains a source, so lines written by the older lookup are done again. */
export const COMPANY_LINE = { rev: 4, keepDays: 45, retryDays: 3, maxChars: 230, vendorPerDay: 4, waitMs: 6000 };

/** Words that place or label a company without saying what it does ("publicly traded", "American", "Delaware-based"). */
const LABEL = String.raw`(?:American|Canadian|British|Israeli|U\.S\.|US|publicly|privately|public|private|traded|listed|held|owned|multinational|global|international|independent|holding|based|[A-Z][a-z]+-based)`;
const ENTITY = "(?:company|corporation|firm|business|enterprise)";
const PLACED = "(?:located|headquartered|based|incorporated|founded|established|listed|traded|domiciled)";
/** A clause that does say what the company does, however the sentence began ("... founded in 2022 that plans to develop spacecraft"). */
const DOES = String.raw`\b(?:that|which|whose|specializ\w*|focus\w*|engag\w*|develop\w*|manufactur\w*|provid\w*|produc\w*|operat\w*|design\w*|sell\w*|offer\w*|mak(?:es|ing)|build\w*|own\w*)\b`;

/**
 * A sentence that names the company without saying what it does: "X is a publicly traded company located in
 * Princeton, New Jersey." (CytoSorbents' article opens that way; the next sentence is the one that matters). A
 * sentence that goes on to say what it does is not one of these: "Quantum Space is a company founded in 2022 that
 * plans to develop a line of spacecraft."
 */
const SAYS_NOTHING = new RegExp(String.raw`^.{0,90}?\b(?:is|was) (?:an? |the )?(?:${LABEL}[ -]?)*${ENTITY}(?:,? (?:that is |which is )?${PLACED}\b(?:(?!${DOES})[^.])*)?\.$`);
/** "The company is based in Rockville, Maryland.", "It was founded in 1979." */
const PLACES_ONLY = new RegExp(String.raw`^(?:It|The (?:company|firm|group|corporation|business)|[A-Z][\w&.,' -]{0,60}?) (?:is|was) (?:currently |also )?${PLACED}\b(?:(?!${DOES})[^.])*\.$`);
/** The subject is the people who run it: "Corporate leadership includes ...", "Its chairman and CEO is ...". */
const PEOPLE_SUBJECT = /^(?:(?:the |its |the company['’]?s? )?(?:corporate |senior |executive |current |founding )*(?:leadership|management|executives?|officers?|board|directors?|(?:co-)?founders?|chief executive|ceo|chairman|chairwoman|president)\b)/i;
/** Someone's job: "Ghaffarian is also chairman of Axiom Space.", "In May of 2026, Jim Bridenstine became CEO." */
const PERSON_ROLE = /\b(?:is|was|became|serves|served|named|appointed|joined)\b[^.]{0,40}\b(?:chairman|chairwoman|chair|chief executive|CEO|CFO|COO|CTO|president|(?:co-)?founder|director)\b/;

/** Pure: whether a sentence only places the company (where it is, that it is listed) without saying what it does. */
export const saysNothing = (sentence: string) => SAYS_NOTHING.test(sentence.trim()) || PLACES_ONLY.test(sentence.trim());

/** Pure: whether a sentence is about the people who run the company, not about what the company does. */
export const aboutPeople = (sentence: string) => PEOPLE_SUBJECT.test(sentence.trim());

/** Pure: whether a sentence that follows the opening is about someone's job (a second sentence is only for the business). */
const aboutARole = (sentence: string) => aboutPeople(sentence) || PERSON_ROLE.test(sentence);

/** The sentence that says what the company does is looked for in an article's first sentences; later ones are its history. */
const OPENING_SENTENCES = 3;

/**
 * Pure: what a company does, from the opening of an article: the first sentence that says it (an opening that only
 * places the company or lists its executives is passed over), then the sentence right after it when that adds to it.
 * Whole sentences only, without the pronunciation and listing asides. Null when the opening never says what it does.
 */
export function firstSentences(extract: string, max = COMPANY_LINE.maxChars): string | null {
  const text = extract.replace(/\s*\([^()]*(?:\/|pronounced|NYSE|Nasdaq|NASDAQ|stylized|formerly|listen)[^()]*\)/g, "").replace(/\s+/g, " ").trim();
  if (text.length < 25) return null;
  // "Inc." and "Corp." end with a full stop but not the sentence.
  const sentences = text.split(/(?<=(?<!\b(?:Inc|Corp|Co|Ltd|L\.P|U\.S|St|Dr|No))[.!?])\s+(?=[A-Z])/);
  const at = sentences.slice(0, OPENING_SENTENCES).findIndex((s) => !saysNothing(s) && !aboutPeople(s));
  if (at < 0) return null;
  let out = sentences[at];
  // One more detail, when the first sentence is short and the next one is about the business too.
  const next = sentences[at + 1];
  if (next && out.length < max * 0.5 && out.length + next.length + 1 <= max && !saysNothing(next) && !aboutARole(next)) out = `${out} ${next}`;
  return out.length > max ? `${out.slice(0, max).replace(/\s+\S*$/, "")}…` : out;
}

/**
 * Pure: Wikipedia's own short description of the article as the line ("American spacecraft manufacturer"), used when
 * the article's opening never says what the company does. Null when the description says nothing either
 * ("American company") or the page is not about one thing.
 */
export function fromDescription(description: string | null | undefined): string | null {
  const d = (description ?? "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
  if (d.length < 8 || /\b(?:disambiguation|topics referred to|wikimedia|list of)\b/i.test(d)) return null;
  if (new RegExp(String.raw`^(?:${LABEL}[ -]?)*${ENTITY}$`, "i").test(d)) return null;
  return `${d.charAt(0).toUpperCase()}${d.slice(1)}.`;
}

/**
 * Pure: the industry to show beside the sector: the most specific label that does not just repeat the sector
 * ("Health care · Health Care" said nothing; the SEC's "Surgical & medical instruments" does).
 */
export function industryToShow(sectorLabel: string, industry: string | null | undefined, sic: string | null | undefined): string | null {
  const key = (x: string) => x.toLowerCase().replace(/[^a-z]+/g, "");
  const sector = key(sectorLabel);
  return [industry, sic].find((x): x is string => !!x && key(x) !== sector && !sector.startsWith(key(x)) && !key(x).startsWith(sector)) ?? null;
}

/** Pure: the SEC's industry label in ordinary case ("PRINTED CIRCUIT BOARDS" → "Printed circuit boards"). */
export const industryLabel = (sic: string | null | undefined): string | null => {
  const s = (sic ?? "").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase().replace(/\b(nec|u\.s\.|usa)\b/g, (m) => m.toUpperCase()) : null;
};

export async function companyAbout(symbol: string): Promise<CompanyAbout | null> {
  return (await store.cacheGet<CompanyAbout>(`company-line:${symbol}`).catch(() => null))?.data ?? null;
}

/** Whether the line on file is missing or old enough to look up again. */
export function isStale(a: CompanyAbout | null, now: Date): boolean {
  if (!a || (a.rev ?? 1) < COMPANY_LINE.rev) return true;
  const age = (now.getTime() - Date.parse(a.at)) / 86400_000;
  // Without a description it is tried again in a few days (an article may have been missed, or the day's allowance was used).
  return age > (a.about ? COMPANY_LINE.keepDays : COMPANY_LINE.retryDays);
}

const inFlight = new Map<string, Promise<CompanyAbout>>();

/** Look the company up (the SEC's record, then Wikipedia) and keep the result. One lookup per stock at a time. */
export function fillCompanyAbout(symbol: string, env: NodeJS.ProcessEnv = process.env, now = new Date(), fetchImpl?: typeof fetch): Promise<CompanyAbout> {
  const running = inFlight.get(symbol);
  if (running) return running;
  const work = (async () => {
    const out: CompanyAbout = { symbol, at: now.toISOString(), about: null, article: null, industry: null, sic: null, rev: COMPANY_LINE.rev };
    let name = (await store.symbolInfo([symbol]).catch(() => new Map<string, store.SymbolInfo>())).get(symbol)?.name ?? null;
    const ua = env.SEC_USER_AGENT?.trim();
    if (ua) {
      try {
        const hit = (await secTickerList(ua, fetchImpl)).find((t) => t.ticker === symbol);
        if (hit) {
          name ??= hit.title;
          const sub = await getJson<{ sicDescription?: string }>(`https://data.sec.gov/submissions/CIK${hit.cik.padStart(10, "0")}.json`, { headers: { "user-agent": ua }, minIntervalMs: 150, cacheMs: 3 * 3600_000, fetchImpl, retries: 1 });
          out.sic = industryLabel(sub.sicDescription);
          out.industry = out.sic;
        }
      } catch { /* the line can do without the SEC's label */ }
    }
    // The data vendor's industry label reads better than the SEC's ("Aerospace & Defense" against "Guided missiles & space vehicles").
    const finnhub = env.FINNHUB_API_KEY?.trim();
    if (finnhub) {
      try {
        const p = await getJson<{ finnhubIndustry?: string }>(`https://finnhub.io/api/v1/stock/profile2?symbol=${encodeURIComponent(symbol)}`, { headers: { "X-Finnhub-Token": finnhub, accept: "application/json" }, fetchImpl, retries: 0, timeoutMs: 8000 });
        if (p.finnhubIndustry?.trim() && p.finnhubIndustry !== "N/A") out.industry = p.finnhubIndustry.trim();
      } catch { /* keep the SEC's label */ }
    }
    let why = "", lookupFailed = false;
    try {
      const article = name && !/not a listed symbol/i.test(name) ? await companyArticle(name, fetchImpl) : null;
      if (article) {
        const j = await getJson<{ type?: string; extract?: string; description?: string }>(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(article.replace(/ /g, "_"))}`, { headers: UA, fetchImpl, retries: 1, timeoutMs: 10_000 });
        // A page that lists several things by the same name is not the company's article.
        if (j.type !== "disambiguation") out.about = firstSentences(j.extract ?? "") ?? fromDescription(j.description);
        out.article = out.about ? article : null;
        if (!out.about) why = "its Wikipedia article's opening does not say what the company does";
      } else why = name ? "no Wikipedia article that is clearly the company" : "no company name on file";
    } catch (err) {
      why = `Wikipedia: ${err instanceof Error ? err.message.slice(0, 80) : String(err)}`;
      lookupFailed = true;
    }
    // Wikipedia could not be read this time: the line on file stays, cut to what today's rules would have written.
    if (lookupFailed) {
      const before = await companyAbout(symbol);
      const kept = before?.about ? firstSentences(before.about) : null;
      if (kept) { out.about = kept; out.article = before!.article; }
    }
    // No article (many small companies): the data vendor's own description, a few a day (the key's daily allowance is small and shared with earnings calls).
    const av = env.ALPHAVANTAGE_API_KEY?.trim();
    if (!out.about && av) {
      try {
        const day = now.toISOString().slice(0, 10), countKey = `company-line:asked:${day}`;
        const asked = (await store.cacheGet<{ n: number }>(countKey).catch(() => null))?.data?.n ?? 0;
        if (asked < COMPANY_LINE.vendorPerDay) {
          await store.cachePut(countKey, { n: asked + 1 });
          const o = await getJson<{ Description?: string; Industry?: string }>(`https://www.alphavantage.co/query?function=OVERVIEW&symbol=${encodeURIComponent(symbol)}&apikey=${encodeURIComponent(av)}`, { fetchImpl, retries: 0, timeoutMs: 12_000, cacheMs: 0 });
          out.about = o.Description && o.Description !== "None" ? firstSentences(o.Description) : null;
          if (out.about) why = "";
        }
      } catch { /* left without a description */ }
    }
    await store.cachePut(`company-line:${symbol}`, out).catch(() => undefined);
    console.log(`company line ${symbol}: ${out.about ? `described${out.article ? ` (Wikipedia: ${out.article})` : " (data vendor)"}` : `no description${why ? ` (${why})` : ""}`}, industry ${out.industry ?? "unknown"}`);
    return out;
  })().finally(() => inFlight.delete(symbol));
  inFlight.set(symbol, work);
  return work;
}
