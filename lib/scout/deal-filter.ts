/**
 * The Ideas page's "Takeover" filter: a long on the company being bought (Vadim: no buyer shorts, no betting a rumor
 * pop will fade), found by a headline about a takeover, buyout or merger (a bid, talks, a
 * rejected offer, a deal spread, a pending or closed merger). Read from the card's title only, by words; the thesis
 * mentions deals in passing too often (a company that once bought a factory). Display only: it changes no card or score.
 */
const DEAL = /\b(take-?overs?|buy-?outs?|buying out|take-private|go(?:ing)? private|tender offer|mergers?|merger-arb|bidders?|bids? (?:for|vs)|(?:raised|rejected|low|cash|takeover|buyout) (?:bid|offer)|(?:'s|a) (?:raised )?bid\b|(?:talks|agrees?|near|weighs?|hit) to buy|weighs? buying|in pursuit of|deal spread|sale process|explor\w+ a sale|strategic alternatives|\b(?:rejects?|raises?|sweetens?|makes?|launch\w*)\b[^;]{0,40}\b(?:bid|offer))\b/i;

export function isTakeoverCard(title: string): boolean {
  return DEAL.test(title);
}

export const DEAL_OPTIONS = [{ value: "takeover", label: "Long the company being bought" }, { value: "other", label: "Not a deal" }];
/**
 * Checked cards whose headline names a deal but whose thesis is not a long on the company being bought (a rival's
 * bid, a merger that already closed, regulator fees, a bad print, "could be next" talk, the buyer or bidder itself).
 */
export const NOT_TAKEOVER = new Set([186, 332, 364, 396, 498, 715, 742, 825, 856, 868, 873, 1018]);
export const dealKey = (c: { id: number; title: string; direction: string }) =>
  (c.direction === "long" && !NOT_TAKEOVER.has(c.id) && isTakeoverCard(c.title) ? "takeover" : "other");
