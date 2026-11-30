/**
 * Exits a machine can check. Every paper call ends by one written rule, decided when it opens:
 * - "time limit" (cards since 22 Nov 2026): the first open at or after the card's own time limit, counted from the card
 *   date (to 30 Nov 2026) or from the entry (from 1 Dec 2026, EXIT_RULE "time_limit_from_entry"), or the day after an
 *   invalidation is marked;
 * - "catalyst (retired rule)": earlier cards ended at the earlier of the day after the catalyst and the time limit.
 * The holding period is the card's own time limit (decided 30 Nov 2026): it is what the card says the idea needs, and
 * the 3-day median of the calls closed so far comes from the retired catalyst rule, not from it.
 * These checks list each open call's due date and flag what breaks the rule. Pure.
 */
import { addDays } from "../time";
import { tradeDays } from "./time-limit";

export interface ExitCheckInput {
  cardId: number; symbol: string; direction: "long" | "short"; cardDate: string; timeLimitDays: number; catalystDate: string | null;
  deadlineDate: string; entryDate: string | null; exitDate: string | null; exitReason: string | null;
}

export type ExitRule = "time limit" | "catalyst (retired rule)";

export interface ExitCheck extends ExitCheckInput {
  rule: ExitRule;
  daysLeft: number | null;                   // calendar days to the due date (open calls)
  problems: string[];                        // anything a machine should not allow
  notes: string[];                           // things worth knowing that are within the rule
}

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);

export function exitRuleOf(x: ExitCheckInput): ExitRule {
  // The time limit counts from the card date (cards to 30 Nov 2026) or from the entry (from 1 Dec 2026).
  // From 1 Dec 2026 the limit is capped at 30 days from the entry (tradeDays).
  const n = tradeDays(x.cardDate, x.timeLimitDays);
  return [x.timeLimitDays, n].some((d) => x.deadlineDate === addDays(x.cardDate, d) || (!!x.entryDate && x.deadlineDate === addDays(x.entryDate, d))) ? "time limit" : "catalyst (retired rule)";
}

/** `today` is the ET date; `lastSession` the latest date with a daily bar (an exit is taken at the next open, so a due date today is not late yet). */
export function checkExit(x: ExitCheckInput, today: string, lastSession: string): ExitCheck {
  const rule = exitRuleOf(x);
  const problems: string[] = [], notes: string[] = [];
  if (!(x.timeLimitDays > 0)) problems.push("no time limit");
  if (x.timeLimitDays > 365) problems.push(`time limit of ${x.timeLimitDays} days is over a year`);
  const open = !x.exitDate;
  if (open && x.entryDate && x.deadlineDate < lastSession && !(x.deadlineDate <= x.entryDate && x.entryDate >= lastSession)) problems.push(`past its due date (${x.deadlineDate}) and still open: the tracker should have closed it`);
  if (open && !x.entryDate && x.deadlineDate <= today) problems.push("never entered and past its due date");
  if (!open && x.exitReason === "time_limit" && x.exitDate! < x.deadlineDate) problems.push(`closed on the time limit before its due date (${x.deadlineDate})`);
  if (open && x.catalystDate && x.catalystDate < today && rule === "time limit") notes.push(`catalyst ${x.catalystDate} has passed; held to the time limit by rule`);
  if (!x.catalystDate) notes.push("no catalyst date: ends on the time limit");
  return { ...x, rule, daysLeft: open ? days(today, x.deadlineDate) : null, problems, notes };
}

export interface ExitSummary { open: number; closed: number; byRule: Record<ExitRule, { open: number; closed: number; medianHeld: number | null; medianLimit: number | null }>; problems: number; noCatalyst: number; pastCatalyst: number; dueIn7: number }

const median = (xs: number[]) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export function summarize(checks: ExitCheck[]): ExitSummary {
  const by = (rule: ExitRule) => {
    const xs = checks.filter((c) => c.rule === rule);
    return { open: xs.filter((c) => !c.exitDate).length, closed: xs.filter((c) => c.exitDate).length,
      medianHeld: median(xs.filter((c) => c.exitDate && c.entryDate).map((c) => days(c.entryDate!, c.exitDate!))), medianLimit: median(xs.map((c) => c.timeLimitDays)) };
  };
  const open = checks.filter((c) => !c.exitDate);
  return { open: open.length, closed: checks.length - open.length, byRule: { "time limit": by("time limit"), "catalyst (retired rule)": by("catalyst (retired rule)") },
    problems: checks.filter((c) => c.problems.length).length, noCatalyst: open.filter((c) => !c.catalystDate).length,
    pastCatalyst: open.filter((c) => c.notes.some((n) => n.startsWith("catalyst"))).length, dueIn7: open.filter((c) => c.daysLeft !== null && c.daysLeft <= 7).length };
}
