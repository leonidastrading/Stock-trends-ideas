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
 * From then on, no rule change without asking Vadim first; a bug fix that changes no recorded
 * result is not a rule change (say so when making one). Changing the model or effort in Settings also makes a new
 * version, which the Scoreboard shows as a trial.
 */
export const FREEZE = {
  from: "2026-12-03",
  /** The moment this freeze starts (it is the second one recorded on 3 Dec: the lessons' instructions were tightened minutes after the first). */
  at: "2026-12-03T17:14:00Z",
  codeHash: "a71f4831a0b0d6e514459614cbd7cdc505b89d1a8d20fa2a35ff070c67109bed",
  note: "Frozen again 3 Dec 2026, at Vadim's instruction (\"its more important for scout to read losers and improve on what went wrong\"): the scout reads its own losers. Every card whose stock goes 10% or more against it gets a loss review; the scout draws the patterns seen in two or more losing cards into a numbered lessons set, tests each against its winning cards, and the research step is shown the latest set, and the loss reviews of earlier cards on the same stock, before it writes a card. The method is frozen (the review's and the lessons' instructions, what counts as a lesson, how research is told to use it); the lessons grow as losers are reviewed, and each card keeps the prompt it was written from, so the set it saw is on record. The same afternoon the lessons' instructions were tightened once, after reading the first set (a lesson may not ask for a stop, a position size or an exit, which a card cannot set; each rule kept short), so this freeze starts at 17:14 UTC and the few calls of the half hour before it belong to a version of their own. The 1 Dec freeze ended here with two days of calls, which stay scored under their own version. Exits, the book, the entry rule and every gate are unchanged. Earlier: Frozen again 1 Dec 2026: the time limit counts from the entry (EXIT_RULE time_limit_from_entry), the book does not open a short the broker marks not shortable at entry (NOT_SHORTABLE_SINCE). No cap on the time limit: a card runs to its own limit from its entry (a 30-day cap was added on 30 Nov and removed the same evening, before the freeze began, at Vadim's request: trades need time to develop). Entry rule (ENTRY_RULE_TEXT): a card written while the market is open enters that minute at the last trade, bid, ask and trade age recorded; outside the session, at the next open. The 30 Nov freeze (v1342) ended with no result yet on any of its calls. No rule changes after this without asking first. Rule change on 3 Dec 2026, asked for by Vadim after card #416 (DELL): a new desk, Scout · earnings reactions, reads each report and the stock's reaction the same evening or the next morning; for that desk's cards alone, a card is late only when the stock has already moved more than 10% in the trade's direction since the report (coverage and the model's own \"already obvious\" are not counted). Every other card is gated exactly as frozen; the fingerprint is unchanged. Also 3 Dec 2026, at Vadim's instruction (no upper limit on company size anywhere): the earnings drift desk no longer stops at $200 billion and its study B no longer stops at $10 billion (its own version changes), and the filing-change reader's weekly batch no longer stops at a $2 billion float. None of these is in the frozen fingerprint.",
} as const;
