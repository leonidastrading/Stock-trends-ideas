/**
 * Background jobs that need their own time limit (5 minutes each): the stories cron starts them by calling their
 * route with CRON_SECRET and does not wait. A lock per job makes "at most once every N minutes".
 */
import * as store from "./store";

/** `rev`: raise it to make the job run once right after a deploy instead of waiting out its interval (used when its rules change). */
export const JOBS = {
  filingdiff: { everyMin: 30, about: "filing changes (10-K / 10-Q vs a year earlier)" },
  crowding: { everyMin: 15, about: "crowding for open cards (weekdays)" },
  readthrough: { everyMin: 20, about: "supply-chain read-through after capex raises" },
  bubbles: { everyMin: 120, rev: 2, about: "Bubbles: fixed-date events with a run-up into them, and what happened after" },
  sitewatch: { everyMin: 30, about: "quiet edits to the websites of open-card companies" },
  evidence: { everyMin: 10, about: "saving cited web pages to the Wayback Machine" },
  topnews: { everyMin: 30, about: "News tab: the ten most important stories of the last 24 hours" },
  deskmarks: { everyMin: 60, about: "Desk marks: analyst-change, drift, insider and Congress entries marked at 5, 10, 20 and 60 sessions against SPY" },
  marketcall: { everyMin: 5, about: "Market call: about 10 AM ET, will SPY close above or below its price then (scored after the close)" },
  convertdeals: { everyMin: 30, about: "Convertible deals: variable-price financings from SEC filings, shorted on paper for 20 sessions" },
  daytrade: { everyMin: 4, about: "Daytrade: Stocktwits' trending ten, read and kept every five minutes" },
  gapfade: { everyMin: 4, about: "Daytrade: gap fade, on the list vs not on the list (9:29 AM ET scan, settled after 4:20 PM)" },
  sttrending: { everyMin: 10, about: "Stocktwits' trending ten at 9 AM and 3 PM ET" },
  listings: { everyMin: 180, about: "cards written before their stock listed (IPOs): start the paper track once it trades" },
  petitions: { everyMin: 360, rev: 2, about: "FDA citizen petitions on regulations.gov (short sellers' weekly)" },
  fdaletters: { everyMin: 360, about: "Pharma: the FDA's published rejection letters (openFDA), with what it faulted; a new one on your stocks is pushed" },
  panelwatch: { everyMin: 120, about: "Pharma: the advisory panel's vote (from the latest 10-Q or 10-K) and the crowd, for stocks with an FDA decision coming" },
  panelstudy: { everyMin: 360, about: "the FDA panel-vote study: prices each vote on file (about a minute), again weekly" },
  upgrades: { everyMin: 15, about: "Drift: broker upgrades to a buy rating, each a paper long from the moment it appears (no card)" },
  driftlist: { everyMin: 10, about: "Drift: a paper short for every setup from the moment it first appeared on the list (no card), and the entries and exits that are due" },
  mgmtdoubt: { everyMin: 15, about: "Management doubt: fresh news of an unplanned chief executive or finance chief exit, a badly handled scandal or a founder's cash-burning bet, screened and researched into a 60-day short (tag mgmt-doubt); none under $10; watch only when hard to borrow" },
  preearnings: { everyMin: 60, about: "Calendar: warning signs on stocks reporting in the next five sessions (slide, unexplained drop, filing change, short idea, fall through takeover talk), and the reaction after each report" },
  prdesk: { everyMin: 4, about: "Press releases: new headlines from the wires and the news stream in the two daily windows, and each one's results an hour later and at the next two closes" },
  filingcheck: { everyMin: 5, about: "Story desk: the SEC's live 8-K list every five minutes; a material filing not read yet goes to the desk at once, without waiting for the 45-minute scan" },
  longterm: { everyMin: 10, about: "Long term: the 1,000 largest US-listed companies screened on their own annual reports (return on equity, margin, debt, profit against five years earlier; sectors and young listings removed), each read again monthly; the top 25 are kept as a stored list, set once and again on the first trading day of January" },
  watchlist: { everyMin: 720, about: "Watch-list upkeep: the scout's terms that are not terms (over four words, a card's title) and its quiet ones retire; at most 60 stay active" },
  earningsrepair: { everyMin: 10, about: "Earnings drift: rows an older scan measured a day late are measured again on the report day, 60 a pass until none are left" },
  pricecheck: { everyMin: 60, about: "Scoreboard: splits since each paper entry, and entries or closes that fail the price check (\"price unverified\")" },
  excursions: { everyMin: 60, about: "every call as if it never exited: its entry recorded once (a shadow entry at the next open for a held-back card), and the best and worst since, through the latest close" },
  cardfiles: { everyMin: 60, about: "every card's source (the exact inbox file from the import log, else the card's own record), and the ideas and outcomes of inbox files read before ideas were kept" },
  earningsreactions: { everyMin: 5, about: "Earnings reactions: each report from a company worth $2 billion or more, read with the stock's reaction the same evening (5:30 to 7:50 PM ET) or the next morning (8:30 AM ET to the open); every move of 5% or more is researched into a card, largest first (Scout · earnings reactions)" },
  dotsdesk: { everyMin: 5, about: "Dots desk: the morning scan from 9:05 AM ET on weekdays, then each idea researched into a card before the open (Scout · Dots desk)" },
  lossreview: { everyMin: 10, about: "Loss reviews (one per card, asked for in half-price batches, so a review is written an hour or so after it is asked for): for each card whose stock has gone 10% or more against it, what went wrong (cause, whether it was knowable, a paragraph, a lesson); the scout's lessons are drawn from these" },
  missedreview: { everyMin: 10, about: "Missed-move reviews: for each closed trade whose stock went on to give 20 points or more beyond what the trade made, why the card missed it (cause, whether it was knowable, a paragraph, a lesson); the scout's lessons read these too" },
  lessons: { everyMin: 60, about: "Lessons: the scout reads all its loss reviews, draws the patterns seen in two or more losing cards, tests them against its winners, and writes a numbered set (a new one when reviews have been added, at most every 6 hours); research reads the latest set before writing a card" },
  secondopinion: { everyMin: 5, about: "Switched off on 11 Dec 2026 to cut the AI bill (it was a record only; the ones already written stay). Second opinions: another AI (OpenAI, Gemini or Grok when its key is set, else Claude) argues each new card is wrong and gives its own odds, from the facts the card's writer had; stored beside the card, never changes it" },
  thesischeck: { everyMin: 60, about: "Thesis checks: 90 days after each call's entry, whether its facts happened (catalyst, invalidation), judged from the news without its price" },
  ideamarks: { everyMin: 60, about: "Every idea, carded or turned away (repeats, no evidence, shorts under the price floor…): an entry at the open after it, and its return against SPY 10, 30, 60 and 90 days on; never scored" },
  recordchecks: { everyMin: 15, about: "The market's bid and ask at each live entry without a Schwab quote (SIP, once 15 minutes old), and the hourly verdict log (each card's scored / not-scored verdict, logged again only when it changes)" },
  studyodds: { everyMin: 10, about: "Signal studies: the options market's odds of each new card's move (0, 5, 10, 20% by its time limit), read minutes after the card; never used by the scout" },
  studypm: { everyMin: 60, about: "Signal studies: Kalshi and Polymarket prices hourly, and one-day swings of 10+ points tagged to stocks and sectors; never used by the scout" },
  studyfedreg: { everyMin: 60, about: "Signal studies: Federal Register documents (public inspection a day early, and published) tagged to companies and sectors; never used by the scout" },
  studybluesky: { everyMin: 30, about: "Signal studies: Bluesky posts a day on each open card's stock and the trend desk's terms; never used by the scout" },
  ratingstudy: { everyMin: 5, about: "the downgrade study (2019 to mid-2025): reads the news history in 4-minute passes until done, then does nothing" },
} as const satisfies Record<string, { everyMin: number; about: string; rev?: number }>;
export type JobName = keyof typeof JOBS;

/** Pure: the wait actually used for a job that runs every `everyMin` minutes. */
export const slackMin = (everyMin: number) => (everyMin >= 10 ? everyMin - 2 : everyMin);

/** Start a job unless it ran in the last `everyMin` minutes. Returns whether it was started. */
export async function startJob(origin: string, path: string, lockKey: string, everyMin: number, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  // Two minutes' slack: the checks that start jobs come on a schedule of their own, and one that lands a few seconds
  // before the wait is up would otherwise skip a whole cycle (an hourly job ran every two hours).
  if (!(await store.tryLock(lockKey, slackMin(everyMin)))) return false;
  const secret = env.CRON_SECRET?.trim();
  // Not awaited to the end: the job runs in that call's own time limit; this only starts it.
  void fetch(`${origin}${path}`, { headers: secret ? { authorization: `Bearer ${secret}` } : {} }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 1500));
  return true;
}
