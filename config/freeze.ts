/**
 * The rules are frozen: from FREEZE.from, the scout version in use is recorded once (version_freezes) and its calls
 * are scored as one set of rules; a call from any other version is a trial and stays off the frozen board.
 *
 * codeHash is the fingerprint of everything in code that shapes a card (lib/scout/version.ts, with the model and
 * effort left out because they come from Settings). tests/freeze.test.ts fails when the code changes it, so the rules
 * cannot drift by accident. To change them on purpose: update codeHash and `from` together (a new freeze starts and
 * the old one ends there), and say why in the commit.
 *
 * History: frozen 30 Nov 2026 (v1342); re-frozen from 1 Dec 2026 for the time limit counted from the entry. Changing the model or effort in Settings also makes a new
 * version, which the Scoreboard shows as a trial.
 */
export const FREEZE = {
  from: "2026-12-01",
  codeHash: "5a67706abdac7a6e85af825621008f286956635fe7751916ea6bbbfcbffd61bb",
  note: "Frozen again 1 Dec 2026: the time limit now counts from the entry, not the card date (EXIT_RULE time_limit_from_entry). The 30 Nov freeze (v1342) ended with no result yet on any of its calls.",
} as const;
