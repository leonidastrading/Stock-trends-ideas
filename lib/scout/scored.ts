/**
 * One rule for what is scored (the Scoreboard, the Scoring page, the CSV exports and the book all read this):
 * a call is scored when its card was promoted or tracked late, its paper track has an entry, the track follows the
 * right security, its prices passed the check, and it is the first call of its story (the same player, stock and
 * direction within STORY_DAYS count once). Everything else that has a price says why it is not scored. Pure.
 */
export type NotScored =
  | "held back by the gate: shadow entry only, for the never-exit study"
  | "not entered yet"
  | "wrong security (excluded)"
  | "price unverified"
  | "repeat of an earlier call in the same story";

export interface ScoredInput {
  status: string;                      // card status: promoted | late | not_promoted
  hasTrack: boolean;
  entered: boolean;
  excluded: boolean;
  priceUnverified: boolean;
  repeatOf: number | null;             // the first card of its story, when this one repeats it
}

export function notScoredBecause(x: ScoredInput): NotScored | string | null {
  if (!x.hasTrack) return x.status === "not_promoted" ? "held back by the gate: shadow entry only, for the never-exit study" : "not entered yet";
  if (!x.entered) return "not entered yet";
  if (x.excluded) return "wrong security (excluded)";
  if (x.priceUnverified) return "price unverified";
  if (x.repeatOf !== null) return `repeat of card #${x.repeatOf} (same player, stock and direction within the story window)`;
  return null;
}

/**
 * Pure: the Scoreboard's own verdict on every round it loaded (the loader has already left out wrong securities,
 * unverified prices and repeats by other desks). A round is scored when it is on the leaderboard (not study-only),
 * has a result, and is the first call of its story; the rest say why not. The cards and calls exports both use this,
 * so they cannot disagree.
 */
export function roundStatus(rounds: Array<{ cardId: number; study?: string | null; points: number | null; sectorPoints: number | null; player: string; symbol: string; direction: "long" | "short"; entryDate: string }>,
  storyFirst: (scorable: typeof rounds) => Map<number, number>): Map<number, { scored: boolean; reason: string | null; storyOf: number }> {
  const out = new Map<number, { scored: boolean; reason: string | null; storyOf: number }>();
  const scorable = rounds.filter((r) => !r.study && (r.sectorPoints ?? r.points) !== null);
  const firstOf = storyFirst(scorable);
  for (const r of rounds) {
    if (r.study) { out.set(r.cardId, { scored: false, reason: `study only: ${r.study}`, storyOf: r.cardId }); continue; }
    if ((r.sectorPoints ?? r.points) === null) { out.set(r.cardId, { scored: false, reason: "no result yet (no price since entry)", storyOf: r.cardId }); continue; }
    const first = firstOf.get(r.cardId) ?? r.cardId;
    out.set(r.cardId, first === r.cardId ? { scored: true, reason: null, storyOf: first } : { scored: false, reason: `repeat of card #${first} (same player, stock and direction within the story window)`, storyOf: first });
  }
  return out;
}
