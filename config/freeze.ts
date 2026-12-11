/**
 * The rules are frozen: from FREEZE.from, the scout version in use is recorded once (version_freezes) and its calls
 * are scored as one set of rules; a call from any other version is a trial and stays off the frozen board.
 *
 * codeHash is the fingerprint of everything in code that shapes a card (lib/scout/version.ts, with the model and
 * effort left out because they come from Settings). tests/freeze.test.ts fails when the code changes it, so the rules
 * cannot drift by accident. To change them on purpose: update codeHash and `from` together (a new freeze starts and
 * the old one ends there), and say why in the commit.
 *
 * History: frozen 30 Nov 2026 (v1342); re-frozen from 1 Dec 2026 for the time limit counted from the entry and the
 * not-shortable book rule, and the entry rule in Vadim's words (ENTRY_RULE_TEXT: live in the session, next open outside it; no change in behaviour).
 * Re-frozen from 3 Dec 2026, at Vadim's instruction ("its more important for scout to read losers and improve on what
 * went wrong"): the research step reads the lessons drawn from its own loss reviews (lib/scout/lessons.ts).
 * Re-frozen from 4 Dec 2026, at Vadim's instruction ("Yeah we need all the ideas"): the model that pulls ideas out of
 * a document no longer keeps at most 12 (lib/scout/inbox.ts, INBOX_SYSTEM_PROMPT and its schema).
 * Re-frozen from 7 Dec 2026, at Vadim's instruction ("yes can do all 6"), from the Berkshire letters: what must go right,
 * moat, adjusted-figure, share-issuance and rumor checks in the research prompt, and three more causes in the loss reviews.
 * Re-frozen again the same evening: a card another company's AI calls broken is logged but not promoted.
 * Re-frozen from 9 Dec 2026, at Vadim's instruction ("C and missed winner"): closed trades that made far less than the
 * stock went on to give get a missed-move review (lib/scout/missed-review.ts), which the lessons step reads too.
 * Re-frozen again the same evening: the Gemini veto is off; its opinion is a record only (SECOND_OPINION_VETO).
 * Re-frozen again that night: a fact check by another company's AI before each card is logged, and one rewrite (lib/scout/fact-check.ts).
 * Re-frozen from 10 Dec 2026, at Vadim's instruction ("Yeah only when serious"): the scout rewrites a card after the fact
 * check only for a serious point, not for a claim the facts merely say nothing about (fact-check.ts RETHINK_WHEN).
 * Re-frozen again that afternoon, at Vadim's instruction ("Full-market feed with a new freeze: do it, and bundle the other
 * price-rule changes into the same freeze"): the tracker's daily bars are the whole market's from 11 Dec 2026 for the
 * stock, SPY and the sector fund alike; a split in a sector fund or a baseline stock is carried into the stored bars and
 * the sector entry; an after-close earnings release counts from 4:00 PM New York time (version.ts PRICE_RULES).
 * Re-frozen the evening of 10 Dec 2026 (9:40 PM New York), at Vadim's instruction ("I cant spend 20 dollars a day on
 * this"; "lets do this Fact check thinking to low ... and also maybe skip all ETF, they dont move enough"): the fact
 * check asks the other AI for low thinking; no card on a fund; the second opinion is switched off; a card gets one loss
 * review, on a cheaper model; the reviews and lessons are asked for in half-price batches.
 * From then on, no rule change without asking Vadim first; a bug fix that changes no recorded
 * result is not a rule change (say so when making one). Changing the model or effort in Settings also makes a new
 * version, which the Scoreboard shows as a trial.
 */
export const FREEZE = {
  from: "2026-12-10",
  /** The moment this freeze starts: the one from that afternoon (10 Dec 17:55 UTC, the price rules) has ended. */
  at: "2026-12-11T02:40:00Z",
  codeHash: "389c1a4340430d6e7eb9a9bc274980fcbb577b8a6d9c71ea5f3617dd4d1d898e",
  note: "Frozen again the evening of 10 Dec 2026, at Vadim's instruction, to bring the AI bill down from about $21 a day (\"I cant spend 20 dollars a day on this\"; \"lets do this Fact check thinking to low ... and also maybe skip all ETF, they dont move enough\"). Five changes, one freeze. 1. The fact check before a card is logged asks the other company's AI for low thinking: at its default it spent about 13,000 thinking tokens on each check for a reply of about 300. If the model refuses the setting, the check is made at its default. 2. No card when the stock the card is on is a fund (an ETF, an ETN, a leveraged or inverse product, a metal or crypto trust, a closed-end fund), by its listed name, whoever brings the idea; a fund may still be a related ticker. Cards already written on funds stay and are scored as before. 3. The second opinion is switched off; it had been a record only since 9 Dec, so no card changes, and the opinions already written stay. 4. A card gets one loss review (a new version of the review's instructions no longer reviews old cards again), and the loss reviews run on a model at half the scout's price; the missed-move reviews and the lessons stay on the scout's model. 5. The loss reviews, missed-move reviews and lessons are asked for in half-price batches and written when the answers are back, usually within the hour: the same model, instructions and effort, later. Not rules, and made the same evening: the card-writing prompt's cache lasts an hour, not five minutes, and the AI spend counts Gemini at its real price.",
} as const;
