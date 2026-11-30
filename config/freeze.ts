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
 * not-shortable book rule. From then on, no rule change without asking Vadim first; a bug fix that changes no recorded
 * result is not a rule change (say so when making one). Changing the model or effort in Settings also makes a new
 * version, which the Scoreboard shows as a trial.
 */
export const FREEZE = {
  from: "2026-12-01",
  codeHash: "e4d98381bf97bcd6699185098229a60c8cbca49f4fa3298ad484d8c4a8c8dfd1",
  note: "Frozen again 1 Dec 2026: the time limit counts from the entry (EXIT_RULE time_limit_from_entry), and the book does not open a short the broker marks not shortable at entry (NOT_SHORTABLE_SINCE). The 30 Nov freeze (v1342) ended with no result yet on any of its calls. No rule changes after this without asking first.",
} as const;
