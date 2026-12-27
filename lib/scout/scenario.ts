/**
 * A "what if" question (Vadim, 27 Dec 2026: "I asked what if, of course there is no evidence"): a hypothetical has no
 * dated facts behind it, so the card research can only reject it. Such a question typed on the Research tab or "I
 * noticed something" is answered in Chat instead, with everything the scout knows, and the row links to that answer.
 */
const SCENARIO = /\bwhat if\b|\bwhat would happen\b|\bwhat happens (if|when)\b|^\s*(if|suppose|imagine|assuming)\b|\bin case of\b|\b(which|what) (stocks|companies|sectors|names|tickers)\b|\bwho (benefits|wins|loses|gets hurt)\b|\bhow would\b|\bwould (benefit|suffer|be affected)\b|\bscenario\b/i;

/** Pure: is this text a hypothetical question rather than a lead with facts to check? */
export const isScenario = (text: string): boolean => SCENARIO.test(text) && text.length <= 600;
