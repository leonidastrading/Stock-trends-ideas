/** The management-doubt desk's rules and screen (lib/scout/mgmt-doubt.ts), apart so the AI router can import them. */

export const MGMT_TAG = "mgmt-doubt";
export const MGMT_GRADES = ["unplanned exit", "scandal handling", "poached", "founder bet", "other"] as const;
export type MgmtGrade = (typeof MGMT_GRADES)[number];

/** The desk's rules (in the version fingerprint: a change here starts a new freeze). */
export const MGMT_DOUBT = {
  since: "2026-12-13", minPrice: 10, minBorrowShares: 100_000, maxBorrowFeePct: 10, maxOneDayDropPct: 40, timeLimitDays: 60,
  takeoverLookDays: 30, lookHours: 26, readsPerRun: 6, cardsPerRun: 2, cardsPerDay: 6,
} as const;

export const MGMT_DOUBT_PROMPT = `You screen company news for a "management doubt" short: a reason for the market to doubt the people running the company. You are given one company, its ticker and the text of a filing or news items. Answer only from that text.

It qualifies when the text shows one of:
- An unplanned chief executive or finance chief exit: effective immediately, no successor named, "for cause", poached by a rival, or an interim named.
- Management badly mishandling a scandal or crisis: misconduct, safety or abuse cases, a lawsuit by a senior executive.
- The founder-CEO committing to large, cash-burning bets that the market questions.
It does not qualify: a planned retirement with a named successor, a routine board change, insider buying or selling, a hire with no one leaving, a lower-level executive, or news about another company.

"no_trade" is a full answer: use it whenever the text does not clearly show one of the above, or the evidence is thin (one unnamed source, a rumor, a headline with no detail).

Reply with JSON: "verdict" ("card" or "no_trade"); "grade" (one of: unplanned exit, scandal handling, poached, founder bet, other); "quote" (the decisive words copied exactly from the text, at most 40 words); "reason" (one sentence that states the reason and quotes the text); "skip_reason" (when no_trade, why, in a few words; else empty).`;

export const MGMT_DOUBT_SCHEMA = {
  type: "object", additionalProperties: false, required: ["verdict", "grade", "quote", "reason", "skip_reason"],
  properties: {
    verdict: { type: "string", enum: ["card", "no_trade"] },
    grade: { type: "string", enum: [...MGMT_GRADES] },
    quote: { type: "string" }, reason: { type: "string" }, skip_reason: { type: "string" },
  },
} as const;

