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
 * Re-frozen from 11 Dec 2026 (4:40 PM New York), at Vadim's instruction ("shouldnt even write cards for unlisted
 * companies, if I go live with it can cause issues"): no card on a company whose stock does not trade in the US
 * (lib/scout/unlisted.ts); card #1014 was a short on Nscale, which has no stock yet.
 * Re-frozen from 12 Dec 2026 (1:50 PM New York), at Vadim's instruction ("not sure if we should exclude etf, I think uso
 * and gld are kinda important"; "build"): a fund that holds a commodity itself gets cards again (lib/scout/funds.ts,
 * isCommodityFund); index, sector, country, bond, leveraged and crypto funds still get none.
 * Re-frozen from 13 Dec 2026 (7 PM New York), at Vadim's instruction ("No buyer shorts and no betting a rumor pop will
 * fade"; "shorting the buyer losses almost every time"; "yeah change the rules"; the gates that hurt deal cards; "make
 * the gate block a card whenever the checker errors"): a short on a takeover or merger story is not promoted, and the
 * prompt says the trade is a long on the company being bought (lib/scout/deal-filter.ts NO_DEAL_SHORTS; every closed
 * buyer short had lost, 0 of 7); such a long is not made late by its 30-day jump or by the model calling the deal
 * obvious (INSM, MOD, RYTM, ZS, LITE, NSC were); a fact check that errors holds the card back (fact-check.ts
 * FACT_CHECK_REQUIRED; RYTM #1067 was promoted unchecked when Gemini's credits ran out).
 * Re-frozen from 13 Dec 2026 (8:30 PM New York, 14 Dec UTC), at Vadim's instruction ("Add a new card type:
 * management doubt short"): the management-doubt desk (lib/scout/mgmt-doubt.ts, MGMT_DOUBT): an unplanned chief
 * executive or finance chief exit, a badly handled scandal or a founder's cash-burning bet becomes a 60-day short,
 * tagged mgmt-doubt, with its reason quoted word for word and graded; no card on takeover talk, a 40% one-day fall or
 * an open short on the stock; watch only under $5, under 100,000 shares to borrow or a fee over 10% a year.
 * From then on, no rule change without asking Vadim first; a bug fix that changes no recorded
 * result is not a rule change (say so when making one). Changing the model or effort in Settings also makes a new
 * version, which the Scoreboard shows as a trial.
 */
export const FREEZE = {
  from: "2026-12-13",
  /** The moment this freeze starts: the one from 13 Dec (23:58 UTC, takeover shorts) has ended. */
  at: "2026-12-14T00:22:00Z",
  codeHash: "90ab4b3a71014687679ae3876f70b583f5557ecc19471cba45bcfd831b3d2cb5",
  note: "Frozen again on 13 Dec 2026 (8:30 PM New York), at Vadim's instruction (\"Add a new card type: management doubt short\"). One change: a new desk, Scout · management doubt. Fresh news of an unplanned chief executive or finance chief exit (effective immediately, no successor, for cause, poached, an interim), management badly handling a scandal or crisis, or a founder-CEO's cash-burning bet is screened by a light AI, which may answer no trade and must quote the text word for word; it then becomes a short with a 60-day time limit, graded unplanned exit, scandal handling, poached, founder bet or other, and tagged mgmt-doubt. No card on takeover talk, a fall of more than 40% in one day on the news, or an open short on the stock from any player. Under $5, under 100,000 shares to borrow or a borrow fee over 10% a year (Schwab), the card is watch only: logged, not promoted, not tracked. Carries the 13 Dec rules on takeover shorts, deal longs and failed fact checks. Cards already written stay as they are.",
} as const;
