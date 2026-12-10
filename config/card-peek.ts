/**
 * Cards to write into the server log once, so a coding session can read them when asked to compare or review cards
 * (it cannot open the site or the database, only the deployment's logs). Change the ids and raise the revision:
 * the next scheduler call logs each card once. Empty lists log nothing. With `symbols`, what the scout did on those
 * stocks is logged too (to answer "why was there no card on X"). The log is the Vercel project's own.
 */
export const CARD_PEEK = {
  rev: 22, ids: [] as number[],
  /** Also log the scout's latest lessons set (lib/scout/lessons.ts), one lesson a line. */
  lessons: false,
  /** Also log every earnings-drift row that was measured again on the report day (first numbers against corrected ones). */
  earningsFixes: false,
  /** Stocks to look up instead of card numbers: every card, research attempt and story-desk read on them in the last `days` days, a line each. */
  symbols: [] as string[], days: 2,
  /** Also log the day's AI spend against the cap, by purpose. */
  spend: false,
  /** Also log the catch-up queue (what is waiting, what was done in the last 36 hours) and the latest research requests. */
  queue: false,
  /** Also log results by how far the stock had already moved the call's way when written, and by why a card was marked late. */
  lateness: false,
  /** Also log each inbox file read in the last day: ideas stored, with a result, with a card, never researched. */
  inbox: false,
  /** Also ask the best few Gemini models one word each and log which ones the key can use (checks paid billing). */
  gemini: false,
  /** Stocks whose chart bars to log (count, first and last day, month-end closes). */
  bars: [] as string[],
  /** Also log the largest cache entries and the statements returning the most rows (finds what reads the database out). */
  dbload: false,
};
