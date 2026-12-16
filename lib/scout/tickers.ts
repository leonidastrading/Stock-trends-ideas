/** Normalise a model-supplied ticker: "$brk-b " -> "BRK.B". Null when it is not a US symbol. */
export const TICKER_RE = /^[A-Z]{1,5}(\.[A-Z])?$/;

/**
 * Share classes of one company listed without a dot (GOOG and GOOGL): each to one name. Classes written with a dot
 * (HEI.A, BRK.B, BF.B) need no entry: the letter after the dot is dropped.
 */
const CLASS_OF: Record<string, string> = {
  GOOGL: "GOOG", FOXA: "FOX", NWSA: "NWS", UAA: "UA", CENTA: "CENT", Z: "ZG", LBRDA: "LBRD", LBRDK: "LBRD", LBTYA: "LBTY",
  LBTYB: "LBTY", LBTYK: "LBTY", LILAK: "LILA", BATRA: "BATR", BATRK: "BATR", FWONA: "FWON", FWONK: "FWON", LSXMA: "LSXM",
  LSXMK: "LSXM", RUSHA: "RUSH", RUSHB: "RUSH", QRTEA: "QRTE", QRTEB: "QRTE",
};

/** Pure: one name per company, whatever the share class (HEI and HEI.A, GOOG and GOOGL), for "is this the same stock". */
export function companyKey(symbol: string): string {
  const t = normalizeTicker(symbol) ?? symbol.trim().toUpperCase();
  const base = t.replace(/\.[A-Z]$/, "");
  return CLASS_OF[base] ?? base;
}

export function normalizeTicker(raw: string): string | null {
  const t = raw.trim().toUpperCase().replace(/^\$/, "").replace(/-/g, ".").replace(/\s+/g, "");
  return TICKER_RE.test(t) ? t : null;
}
