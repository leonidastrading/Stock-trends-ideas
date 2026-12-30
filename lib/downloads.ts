/** Every download the scout offers, for the Downloads page and its "everything as a zip" file. Pure data. */
export type Item = [href: string, label: string, about: string];
export const S = (table: string) => `/api/export/studies?table=${table}`;

export const GROUPS: Array<{ title: string; items: Item[] }> = [
  { title: "Cards", items: [
    ["/api/export", "Every card (CSV)", "Every card with its paper track, entry, exit, result, scores and source, one row each."],
    ["/api/export?format=jsonl", "Every card, full text (JSON Lines)", "The same rows plus each card as the scout wrote it (thesis, evidence, unknowns): for reading by an AI."],
    ["/api/export/inbox", "Every inbox idea (CSV)", "One row per idea per file, with its card, gate status, paper track and result."],
  ] },
  { title: "Results", items: [
    ["/api/export/scoreboard?v=all", "Scoreboard (CSV)", "The Scoreboard's tables for every version, each row saying whether its version is the frozen one."],
    ["/api/export/scoreboard?rows=calls&v=all", "Scoreboard, one row per call (CSV)", "Every card with a price, scored or not, with the reason."],
    ["/api/export/book", "Book (CSV)", "Per-call measures, the account summary, every paper position and every call the book did not take, with why."],
    ["/api/export/book?table=daily", "Book, day by day (CSV)", "The paper account's value, exposure and P&L each day."],
    ["/api/export/fills", "Real fills (CSV)", "Fills from linked live accounts only (never mixed with the paper book)."],
    ["/api/export/verdicts?all=1", "Verdict log (CSV)", "Every card's scored or not-scored verdict, logged when first seen and each time it changed."],
    [S("excursions"), "Best and worst of every call (CSV)", "From each call's entry: the most it was up and down, and the result if still held."],
    [S("call_entries"), "Every call's recorded entry (CSV)", "Paper entries and shadow entries of held-back cards."],
    [S("freezes"), "Rule freezes (CSV)", "Every recorded version freeze: from, at, code fingerprint and note."],
  ] },
  { title: "Day trading and the market", items: [
    [S("fades"), "9:29 fade trades (CSV)", "Each morning's top five on Stocktwits faded against the pre-market move: picks, entry, exit, best, worst, result."],
    [S("gap_fade"), "Gap fade: on the list vs not on the list (CSV)", "Every stock gapped 5%+ at 9:29 ($5 to $15, $5M+ dollar volume), on the trending ten or not: group, rank, gap, open, close, result, best, worst, spread, borrow, news, and the reason for any blank."],
    [S("gap_fade_days"), "Gap fade, day by day (CSV)", "Each day of the gap-fade log: logged, no reading or missed, the list reading used, and how many stocks landed in each group."],
    [S("joins"), "Joined the list, held to the close (CSV)", "Every US stock that joined the trending ten: the price and the day's move when it joined, the close, the result."],
    [S("daytrade_readings"), "Trending ten, every reading (CSV)", "Every five-minute reading kept (the last two weeks): rank, symbol, price, last close, watchers, summary."],
    [S("market_calls"), "Market calls (CSV)", "Each 10 AM call on SPY's close: price, call, confidence, reasons, news it rests on, the price-only guess, and both results."],
    [S("market_call_briefings"), "Market call briefings (CSV)", "The exact text the AI read for each call: the intraday and daily charts and the news."],
    [S("stocktwits_trending"), "Stocktwits trending snapshots (CSV)", "The 9 AM and 3 PM trending ten with summaries and headlines."],
  ] },
  { title: "Desks and studies", items: [
    [S("convert_deals"), "Convertible deals (CSV)", "Variable-price financings from SEC filings, shorted on paper for 20 sessions, with 5, 10 and 30-session marks."],
    [S("desk_marks"), "Desk marks (CSV)", "Analyst-change, drift, insider and Congress entries marked at 5, 10, 20 and 60 sessions against SPY."],
    [S("themes"), "Themes (CSV)", "Every Themes read: the ideas, who agreed and the prices then."],
    [S("earnings_reactions"), "Earnings reactions (CSV)", "Each report's price reaction and what the desk made of it."],
    [S("drift_list"), "Drift list (CSV)", "Every drift setup the list shorted by rule."],
    [S("upgrades"), "Analyst upgrades and downgrades (CSV)", "The rating changes the upgrades study follows."],
    [S("insider_buys"), "Insider buys (CSV)", "Open-market buys from Form 4 filings."],
    [S("congress_trades"), "Congress trades (CSV)", "Trades reported by members of Congress."],
    [S("bubbles"), "Bubbles (CSV)", "Dated events with a run-up into them, and what happened after."],
    [S("rumors"), "Rumors (CSV)", "Every rumor read, with its source."],
    [S("rumor_checks"), "Rumor checks (CSV)", "Each check of a rumor against later news and prices."],
    ["/api/export/signals?table=odds", "Option odds study (CSV)", "Options-implied odds at each card, against the result."],
    ["/api/export/signals?table=swings", "Prediction-market swings (CSV)", "Big moves in prediction-market odds."],
    ["/api/export/signals?table=prices", "Prediction-market prices, last 7 days (CSV)", "Every price read in the last week."],
    ["/api/export/signals?table=fedreg", "Federal Register study (CSV)", "Rules and notices first seen in the Federal Register."],
    ["/api/export/signals?table=bluesky", "Bluesky chatter study (CSV)", "Daily post counts per term."],
    ["/api/export/sec-facts", "SEC reported figures (CSV)", "Companies' own figures from their filings (default: the workbook names; add ?tickers=CF,MPWR)."],
  ] },
  { title: "Reviews and checks", items: [
    ["/api/export/signals?table=lossreviews", "Loss reviews (CSV)", "What went wrong on each losing call, and the lesson."],
    ["/api/export/loss-reviews", "Loss reviews, training file (JSON Lines)", "Each review with the exact text the model was shown."],
    [S("missed_reviews"), "Missed-move reviews (CSV)", "Reviews of big moves the scout passed on."],
    [S("lessons"), "Scout lessons (CSV)", "The lessons drawn from the reviews."],
    [S("fact_checks"), "Fact checks (CSV)", "Each fact check of a card before it was logged."],
    [S("second_opinions"), "Second opinions (CSV)", "Another AI's case against each card."],
    [S("thesis_checks"), "Thesis checks (CSV)", "Later checks of whether a card's thesis still held."],
    [S("borrow"), "Borrow readings (CSV)", "How easy each short was to borrow, when read."],
    [S("ai_costs"), "AI calls and costs (CSV)", "Every AI call: purpose, model, tokens and cost."],
  ] },
];


/** Pure: a file name for a download (its label, made safe, with the format's extension), unique within the zip. */
export function zipName(folder: string, label: string, href: string, taken: Set<string>): string {
  const ext = /format=jsonl|loss-reviews/.test(href) ? "jsonl" : "csv";
  const base = `${folder.toLowerCase().replace(/[^a-z0-9]+/g, "-")}/${label.replace(/\s*\((?:CSV|JSON Lines)\)\s*$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
  let name = `${base}.${ext}`;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}.${ext}`;
  taken.add(name);
  return name;
}
