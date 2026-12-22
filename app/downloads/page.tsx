export const dynamic = "force-dynamic";

type Item = [href: string, label: string, about: string];
const S = (table: string) => `/api/export/studies?table=${table}`;

const GROUPS: Array<{ title: string; items: Item[] }> = [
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
    [S("joins"), "Joined the list, held to the close (CSV)", "Every US stock that joined the trending ten: the price and the day's move when it joined, the close, the result."],
    [S("daytrade_readings"), "Trending ten, every reading (CSV)", "Every five-minute reading kept (the last two weeks): rank, symbol, price, last close, watchers, summary."],
    [S("market_calls"), "Market calls (CSV)", "Each 10 AM call on SPY's close: price, call, confidence, reasons, news it rests on, the price-only guess, and both results."],
    [S("market_call_briefings"), "Market call briefings (CSV)", "The exact text the AI read for each call: the intraday and daily charts and the news."],
    [S("stocktwits_trending"), "Stocktwits trending snapshots (CSV)", "The 9 AM and 3 PM trending ten with summaries and headlines."],
  ] },
  { title: "Desks and studies", items: [
    [S("convert_deals"), "Convertible deals (CSV)", "Variable-price financings from SEC filings, shorted on paper for 20 sessions, with 5, 10 and 30-session marks."],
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

/** Every download in one place. Each link is a file of every row as of now. */
export default function DownloadsPage() {
  return (
    <>
      <h1>Downloads</h1>
      <p className="small secondary">Every report and table the scout keeps, as a file of every row as of now: CSV opens in Excel, Google Sheets or Numbers; JSON Lines is for reading by an AI. Paper only; not investment advice.</p>
      {GROUPS.map((g) => (
        <section className="card" key={g.title}>
          <h2>{g.title}</h2>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {g.items.map(([href, label, about]) => (
              <li key={href} style={{ margin: "6px 0" }}><a href={href} download>{label}</a> <span className="small muted">· {about}</span></li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
