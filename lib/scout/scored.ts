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
