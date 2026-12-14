/**
 * Takeover and merger headlines. Two uses: the Ideas page's "Takeover" filter (display only), and, from 13 Dec 2026, the
 * rule that a short on a takeover or merger story is not promoted (NO_DEAL_SHORTS, in the version fingerprint).
 *
 * The Ideas page's "Takeover" filter: a long on the company being bought (Vadim: no buyer shorts, no betting a rumor
 * pop will fade), found by a headline about a takeover, buyout or merger (a bid, talks, a
 * rejected offer, a deal spread, a pending or closed merger). Read from the card's title only, by words; the thesis
 * mentions deals in passing too often (a company that once bought a factory). Display only: it changes no card or score.
 */
const DEAL = /\b(take-?overs?|buy-?outs?|buying out|take-private|go(?:ing)? private|tender offer|mergers?|merger-arb|bidders?|bids? (?:for|vs)|(?:raised|rejected|low|cash|takeover|buyout) (?:bid|offer)|(?:'s|a) (?:raised )?bid\b|(?:talks|agrees?|near|weighs?|hit) to buy|weighs? buying|in pursuit of|deal spread|sale process|explor\w+ a sale|strategic alternatives|\b(?:rejects?|raises?|sweetens?|makes?|launch\w*)\b[^;]{0,40}\b(?:bid|offer))\b/i;

export function isTakeoverCard(title: string): boolean {
  return DEAL.test(title);
}

/**
 * The rule (13 Dec 2026, at Vadim's instruction: "No buyer shorts and no betting a rumor pop will fade"; "shorting the
 * buyer losses almost every time"; "yeah change the rules"): every closed buyer short had lost (0 of 7, about -8.7% on
 * average), and so had the "takeover hopes will fade" shorts. A short whose headline is about a takeover, buyout or
 * merger is logged but not promoted, so it is not tracked or scored. The words are part of the rule.
 */
export const NO_DEAL_SHORTS = { since: "2026-12-13", rule: "a short whose title is about a takeover, buyout or merger (the buyer, or betting a bid or rumor pop will fade) is not promoted", words: DEAL.source,
  dealLongs: "a long whose title is about a takeover, buyout or merger is not made late by the 30-day rise or by the model judging it already obvious" } as const;
export const DEAL_LONG_NOTE = "takeover target";
export const DEAL_SHORT_NOTE = "not promoted: no shorts on a takeover or merger story (shorting the buyer, or betting a bid or rumor pop will fade, has lost almost every time)";

export const DEAL_OPTIONS = [{ value: "takeover", label: "Long the company being bought" }, { value: "other", label: "Not a deal" }];
/**
 * Checked cards whose headline names a deal but whose thesis is not a long on the company being bought (a rival's
 * bid, a merger that already closed, regulator fees, a bad print, "could be next" talk, the buyer or bidder itself).
 */
export const NOT_TAKEOVER = new Set([186, 332, 364, 396, 498, 715, 742, 825, 856, 868, 873, 1018]);
export const dealKey = (c: { id: number; title: string; direction: string }) =>
  (c.direction === "long" && !NOT_TAKEOVER.has(c.id) && isTakeoverCard(c.title) ? "takeover" : "other");
