/**
 * The file format outside bots use to send ideas to the scout, and the prompt
 * to give such a bot. One source of truth for the Inbox tab and the README.
 */
import { KINDS } from "@/config/scout";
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

/** The few fields a bot needs; the reader fills in or ignores the rest (the full list is on the Inbox tab). */
const PROMPT_FIELDS = ["term", "observation", "tickers", "direction", "author", "source_url"] as const;

/** The prompt to give a bot: what to write and where, and nothing else. */
export function botPrompt(repo: string | null, path: string): string {
  const where = repo ? `the GitHub repository https://github.com/${repo}, folder ${path}/` : `the GitHub repository and folder Vadim gives you (folder "${path}/")`;
  const idea = INBOX_EXAMPLE.ideas[0] as Record<string, unknown>;
  const example = { bot: "<bot>", ideas: [Object.fromEntries(PROMPT_FIELDS.map((k) => [k, idea[k]]))] };
  return `Write your trade ideas to a JSON file and commit it to ${where}.

File name: ${path}/YYYY-MM-DD-<platform>-<channel>-<title>-<bot>.json
For example: ${path}/2026-12-04-youtube-meetkevin-firing-the-ceo-of-nvidia-again-muse.json
- <platform>: where it comes from: youtube, reddit, discord, x, website.
- <channel>: the channel, subreddit, chatroom, account or site: meetkevin, wallstreetbets, dumbmoney.
- <title>: the name of the video, thread or article, in a few words. For a chatroom with no title, the room's name.
- <bot>: your own name: grok, muse, claude, gemini.
All lowercase, words joined with hyphens. Spell the platform, the channel and your name the same every time.
One file per video, thread or article. Never put two videos in one file.
If a file with that name already exists, add the time after the date: ${path}/YYYY-MM-DD-HHMM-<platform>-<channel>-<title>-<bot>.json
Never edit or delete a file you uploaded.

The file:
${JSON.stringify(example, null, 2)}

- "term": a short name for the idea.
- "observation": what was said, with the numbers and dates.
- "tickers": US stock symbols, the main one first.
- "direction": "long" or "short", only when the source states one; otherwise leave it out.
- "author": the name of the source: the YouTube channel, subreddit, Discord server, X account or website.
- "source_url": the link to the video, post or article.

Rules:
1. Write down what was said. Do not research or judge the ideas: the scout does that.
2. Name only tickers the source named. If you add one yourself, say so in "observation" ("my pick: ...") and make sure it trades on a US exchange.
3. Give a direction only when the source states one. Never guess it.
4. Always cover the main topic: the video's or thread's title.
5. Skip passing remarks with no figure, date or reason behind them ("Disney on a tear").
6. Anything you add that was not in the source: mark it "Not in the source:" and put its link in "sources".

Send every idea you find. Do not skip repeats.`;
}
