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
  | "repeat of an earlier call in the same story"
  | "opposite a position still held";

export interface ScoredInput {
  status: string;                      // card status: promoted | late | not_promoted
  hasTrack: boolean;
  entered: boolean;
  excluded: boolean;
  priceUnverified: boolean;
  repeatOf: number | null;             // the first card of its story, when this one repeats it
  conflictWith?: number | null;        // an earlier card still holding the other side of the stock
}

export function notScoredBecause(x: ScoredInput): NotScored | string | null {
  if (!x.hasTrack) return x.status === "not_promoted" ? "held back by the gate: shadow entry only, for the never-exit study" : "not entered yet";
  if (!x.entered) return "not entered yet";
  if (x.excluded) return "wrong security (excluded)";
  if (x.priceUnverified) return "price unverified";
  if (x.repeatOf !== null) return `repeat of card #${x.repeatOf} (same stock and direction, within the story window or while it is held)`;
  if (x.conflictWith) return `opposite a position still held (card #${x.conflictWith} holds the other side)`;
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

/**
 * Pure: the repeats the loader leaves out before the Scoreboard sees them (desks not exempt from the repeat check,
 * such as the inbox bot), counted the way the calls file lists them ("repeat of card #…": a track that entered, on
 * the right security, prices verified), by `${player}|${side}|${board}`. The Scoreboard's own story grouping counts
 * the exempt desks' repeats (the story desk's); the two together are its "repeats not scored".
 */
export function droppedRepeatCounts(
  cards: Array<{ id: number; status: string; direction: "long" | "short" }>,
  trackOf: Map<number, { entryDate: string | null; excluded?: string | null; priceCheck?: string | null; direction: "long" | "short" }>,
  repeats: Map<number, number>,
  keyOf: (cardId: number) => { player: string; board: "leaderboard" | "study" } | null,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of cards) {
    const first = repeats.get(c.id);
    if (first === undefined) continue;
    const t = trackOf.get(c.id);
    if (notScoredBecause({ status: c.status, hasTrack: !!t, entered: !!t?.entryDate, excluded: !!t?.excluded, priceUnverified: !!t?.priceCheck, repeatOf: first }) !== `repeat of card #${first} (same stock and direction, within the story window or while it is held)`) continue;
    const k = keyOf(c.id);
    if (!k) continue;
    const key = `${k.player}|${t!.direction}|${k.board}`;
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  return out;
}
