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
 * From then on, no rule change without asking Vadim first; a bug fix that changes no recorded
 * result is not a rule change (say so when making one). Changing the model or effort in Settings also makes a new
 * version, which the Scoreboard shows as a trial.
 */
export const FREEZE = {
  from: "2026-12-10",
  /** The moment this freeze starts: the one from that morning (10 Dec 15:05 UTC, the rewrite only for a serious point) has ended. */
  at: "2026-12-10T17:55:00Z",
  codeHash: "5173f8302ed06fdb8d581e27d774c6a438d18796bb7507f6aa30bd22852ef8f1",
  note: "Frozen again 10 Dec 2026, at Vadim's instruction (\"Full-market feed with a new freeze: do it, and bundle the other price-rule changes into the same freeze\"). Three price rules, one freeze. 1. The tracker's daily bars (entries at the next open, exits, results against SPY and the sector fund) come from the whole market's feed for sessions from 11 Dec 2026, the same feed for the stock, SPY and the sector fund; sessions before that day stay on the one-exchange feed, and recorded entries are left as they are, so older rounds stay comparable to themselves. 2. A split in a sector fund or a baseline stock is carried through: the older stored days are put on today's prices and an open call's recorded sector entry is read on them (the recorded figure is kept). 3. An earnings release after the close counts from 4:00 PM New York time, summer and winter. The freeze before this one ran from 10 Dec 15:05 UTC: the scout rewrites its card after the fact check only for a serious point.",
} as const;
