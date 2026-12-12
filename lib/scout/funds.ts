/**
 * No cards on funds, from 11 Dec 2026 (Vadim: "skip all ETF, they dont move enough"): an ETF, an ETN, a leveraged or
 * inverse product, a crypto trust, or a closed-end fund gets no card, whoever brings it. A fund
 * may still be named as a related ticker; only the stock the card is on is checked.
 *
 * Narrowed on 12 Dec 2026 (Vadim: "I think uso and gld are kinda important"): a fund that holds a commodity itself
 * (oil, natural gas, gold, silver, other metals, grains) gets cards again, because no single company stands in for
 * the commodity. A fund of the companies around it (miners, producers, oil services), a leveraged, inverse or
 * option-income version, and a bitcoin or other crypto fund still get none.
 */
export const NO_FUNDS = { since: "2026-12-11", commoditiesBackSince: "2026-12-12", rule: "no card when the stock the card is on is a fund (an ETF, an ETN, a leveraged or inverse product, a crypto trust, a closed-end fund), by its listed name; except a fund that holds a commodity itself (oil, natural gas, gold, silver, other metals, grains), which gets cards" } as const;

/** Names only funds carry: the issuers' brands. An issuer that is itself a listed company (Invesco, WisdomTree) is matched by its products' names. */
const BRAND = /\b(iShares|SPDR|ProShares|Direxion|VanEck|Xtrackers|GraniteShares|YieldMax|Roundhill|Teucrium|CurrencyShares|AdvisorShares|KraneShares|Grayscale|Invesco (QQQ|DB)|Global X|MicroSectors)\b/i;
const WORD = /\b(ETFs?|ETNs?|Exchange[- ]Traded|Fund)\b/i;
const LEVERED = /\b\d(\.\d+)?X\b/i;
/** A trust that holds a metal or a coin (a property trust or an oil royalty trust is a business, and gets cards). */
const HOLDING_TRUST = /\b(Gold|Silver|Platinum|Palladium|Bitcoin|Ethereum|Ether|Solana)\b.*\bTrust\b|\bTrust\b.*\b(Gold|Silver|Platinum|Palladium|Bitcoin|Ethereum|Ether|Solana)\b/i;

/** Pure: whether a listed name is a fund's. */
export function isFund(name: string | null | undefined): boolean {
  if (!name) return false;
  return WORD.test(name) || BRAND.test(name) || LEVERED.test(name) || HOLDING_TRUST.test(name);
}

/** The commodity a fund holds, by the word in its name. */
const COMMODITY = /\b(Oil|Brent|Crude|Gasoline|Natural Gas|Gold|Silver|Platinum|Palladium|Copper|Wheat|Corn|Soybeans?|Sugar|Agriculture|Commodit(y|ies))\b/i;
/** Words that make it something else: the companies around the commodity, a leveraged, inverse or option-income version, or crypto. */
const NOT_THE_COMMODITY = /\b(Miners?|Mining|Producers?|Explor\w*|Services|Equipment|Equity|Equities|Companies|Stocks?|Sector|Royalt\w+|Refin\w+|Pipelines?|MLP|Infrastructure|Bitcoin|Ethereum|Ether|Solana|Crypto\w*|Ultra\w*|Leveraged|Inverse|Bull|Bear|Short|Options?|Covered|Income)\b/i;

/** Pure: a fund that holds a commodity itself (United States Oil Fund, SPDR Gold Shares, iShares Silver Trust): it gets cards. */
export function isCommodityFund(name: string | null | undefined): boolean {
  return isFund(name) && COMMODITY.test(name!) && !NOT_THE_COMMODITY.test(name!) && !LEVERED.test(name!);
}

/** The reason a card is not written, when the stock is a fund by its listed name (or by the name the card gives it); else null. */
export async function fundReason(symbol: string | undefined, cardName?: string | null): Promise<string | null> {
  if (!symbol) return null;
  const { listings } = await import("./symbol-search");
  const listed = (await listings().catch(() => [])).find((l) => l.s === symbol.toUpperCase())?.n;
  const name = isFund(listed) ? listed : isFund(cardName) ? cardName : null;
  if (!name || isCommodityFund(name)) return null;
  return `a fund, not a company: ${symbol} is ${name}; no cards on index, sector, country, bond, leveraged or crypto funds (only on a fund that holds a commodity itself)`;
}
