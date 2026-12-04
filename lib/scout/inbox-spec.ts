/**
 * The file format outside bots use to send ideas to the scout, and the prompt
 * to give such a bot. One source of truth for the Inbox tab and the README.
 */
import { KINDS, SCOUT } from "@/config/scout";
import { STORY_DAYS as DUPLICATE_DAYS } from "./scoreboard";
import { SOURCE_TYPES } from "./source-types";

export const INBOX_EXAMPLE = {
  bot: "my-research-bot",
  generated_at: "2026-11-16T13:05:00Z",
  ideas: [
    {
      term: "Coinbase retail slump",
      observation: "Robinhood reported on 2026-11-13 that its October crypto trading volume fell 48% from September; bitcoin fell 9% over the same month. Coinbase earns most of its revenue from retail trading fees and reports Q4 results in February.",
      kind: "second_order",
      tickers: ["COIN"],
      company: "Coinbase Global, Inc.",
      direction: "short",
      catalyst_date: "2027-02-12",
      horizon_days: 30,
      invalidation: "US retail crypto volumes recover above September levels in Robinhood's November report",
      confirmed: "Robinhood's 48% figure is from its own monthly metrics release",
      sources: ["https://investors.robinhood.com/..."],
      author: "Robinhood investor relations",
      source_type: "company",
      source_url: "https://investors.robinhood.com/...",
      published_at: "2026-11-13",
    },
  ],
};

export const INBOX_FIELDS: Array<{ name: string; required: boolean; about: string }> = [
  { name: "term", required: true, about: "a short name for the idea, 2–8 words, at most 80 characters (a name, not a headline)" },
  { name: "observation", required: true, about: "what changed, with numbers and dates, in plain sentences (5–2,000 characters). Only facts the bot actually found; no guesses presented as facts" },
  { name: "kind", required: true, about: `one of: ${KINDS.join(", ")}` },
  { name: "tickers", required: true, about: "a list of US exchange-listed symbols, most directly exposed first, at most 8 (ADRs for foreign companies; no OTC-only or home-market symbols); [] if unsure" },
  { name: "company", required: false, about: "the first ticker's company name, at most 120 characters, so the scout can check the symbol still means that company" },
  { name: "direction", required: false, about: "exactly \"long\" or \"short\"; leave the field out if the bot has no view (not bullish, bearish, neutral, watch or a sentence)" },
  { name: "catalyst_date", required: false, about: "YYYY-MM-DD of the next dated event that should move it" },
  { name: "horizon_days", required: false, about: "how many days the idea needs to play out (1–180)" },
  { name: "invalidation", required: false, about: "what would prove the idea wrong, at most 400 characters" },
  { name: "confirmed", required: false, about: "text, not true/false: which facts are confirmed and by whom" },
  { name: "sources", required: false, about: "up to 10 links the facts came from, each at most 300 characters" },
  { name: "author", required: false, about: "who made or first reported the idea: the YouTube channel, X account, Reddit user, analyst, newsletter or outlet (so ideas can be scored by who they came from)" },
  { name: "source_type", required: false, about: `the kind of source: one of ${SOURCE_TYPES.join(", ")}` },
  { name: "source_url", required: false, about: "the one link the idea came from (the video, post, article or filing)" },
  { name: "published_at", required: false, about: "when that source was published (YYYY-MM-DD, or with a time)" },
];

export function botPrompt(repo: string | null, path: string): string {
  const where = repo ? `the GitHub repository https://github.com/${repo}, folder ${path}/ on the default branch` : `the GitHub repository and folder Vadim gives you (folder "${path}/")`;
  return `Once a day (and whenever you find something worth acting on), write your trade ideas to a JSON file and commit it to ${where}.

File name: ${path}/YYYY-MM-DD-<your-name>.json (for example ${path}/2026-11-16-my-research-bot.json). For another upload on the same day put the UTC time after the date: ${path}/YYYY-MM-DD-HHMM-<your-name>.json (for example ${path}/2026-11-16-1305-my-research-bot.json). Keep <your-name> exactly the same in every file, with no counter after it: results are scored by that name. Never edit or delete a file you already uploaded.

The file is one JSON object, UTF-8, nothing else in the file:
${JSON.stringify(INBOX_EXAMPLE, null, 2)}

Fields of each idea:
${INBOX_FIELDS.map((f) => `- "${f.name}"${f.required ? " (required)" : " (optional)"}: ${f.about}`).join("\n")}

Rules:
- No limit on the number of ideas in a file: send every idea that is concrete and checkable, the strongest first; one idea per distinct thesis.
- Put the facts, numbers and dates in "observation"; a reader with no other context should understand why the idea might move the stock.
- Prefer ideas the market may not have priced yet: something changed recently and few are talking about it. Skip general market commentary and recaps of old news.
- Symbols change hands (EchoStar moved from SATS to ECHO in 2026): check each ticker is the company's current US symbol and give the company name.
- Valid JSON only: double quotes, no comments, no trailing commas.
- Keep to the field types and limits above exactly. Text over its limit is cut, and an idea with no "term" or no "observation" is not researched.
- Do not filter repeats yourself. Send every idea you find, including one on a stock that you or another bot sent before, and do not read the other files in the folder to decide what to send. The scout decides what is a repeat: it skips an idea only when it already has a card on that stock from the last ${DUPLICATE_DAYS} days, and it records every idea it skips, with the reason. An idea you leave out is never seen or scored.
- Two ideas on the same first ticker in one file are merged into one, so put everything about one stock in one idea.

The scout reads each new file within the hour and researches every idea with its own data. An idea its own measurements support becomes a thesis card, scored on paper against SPY as "Your bot"; an idea it finds no evidence for gets no card, and a short on a stock under $${SCOUT.minShortPrice} is not promoted. It never places orders.`;
}
