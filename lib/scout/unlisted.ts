/**
 * No cards on a company whose stock cannot be traded, from 11 Dec 2026 (Vadim: "shouldnt even write cards for
 * unlisted companies, if I go live with it can cause issues"): a private company, an IPO that has not happened or a
 * foreign listing gets no card, whoever brings it. Checked on the stocks an idea names before anything is spent, and
 * again on the tickers the card ends up with (research.ts). Before this, such a card was logged as not promoted and a
 * listing watch (listing-wait.ts) followed it; the cards already waiting there are still watched.
 */
export const NO_UNLISTED = { since: "2026-12-11", rule: "no card when none of the stocks named is a US-listed symbol that trades (a private company, an IPO that has not happened, a foreign listing): checked before anything is spent, and again on the card's own tickers" } as const;

type Lookup = { getAsset?(symbol: string): Promise<{ tradable: boolean } | null> } | null | undefined;

/** The reason no card is written, when none of these symbols trades in the US; null when one does, when none is named, or when a lookup failed. */
export async function unlistedReason(data: Lookup, symbols: string[]): Promise<string | null> {
  if (!data?.getAsset || !symbols.length) return null;
  for (const s of symbols) {
    let asset;
    try { asset = await data.getAsset(s); } catch { return null; }
    if (asset?.tradable) return null;
  }
  return `not listed: ${symbols.join(", ")} ${symbols.length === 1 ? "is not a US-listed stock" : "are not US-listed stocks"} that trade${symbols.length === 1 ? "s" : ""} (a private company, an IPO that has not happened yet, or a foreign listing), so the call could never be entered: no card`;
}
