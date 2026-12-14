/** Shared loader for the Scoring and Scoreboard pages: tracked cards → idea results, marked with recorded bars. */
import { UNIVERSE } from "@/config/universe";
import { addDays, toEt } from "@/lib/time";
import { conflictCards, repeatCards } from "./dedupe";
import { ideaResult, type IdeaResult } from "./scoring";
import * as store from "./store";
import { groupBars } from "./tracking";

export async function loadIdeas(cards: store.StoredCard[], tracks: store.Track[]): Promise<IdeaResult[]> {
  const byCard = new Map(cards.map((c) => [c.id, c]));
  // Repeats of an earlier call (same stock and direction, whoever made it, within 14 days or while it is held) count
  // once, and a call opposite a position still held is not scored (dedupe.ts).
  const terms = new Map((await store.candidatesSince(3650)).filter((c) => c.cardId !== null).map((c) => [c.cardId!, c.term]));
  const repeats = repeatCards(cards, terms, tracks), conflicts = conflictCards(cards, tracks);
  // A track that followed the wrong security (a reused ticker) is left out of every score.
  const mine = tracks.filter((t) => byCard.has(t.cardId) && t.entryDate && !t.excluded && !repeats.has(t.cardId) && !conflicts.has(t.cardId));
  const earliest = mine.map((t) => t.entryDate!).sort()[0];
  if (!earliest) return [];
  const symbols = [...new Set([...mine.flatMap((t) => [t.symbol, "SPY", t.sectorEtf]), ...cards.flatMap((c) => UNIVERSE[c.sector as keyof typeof UNIVERSE] ?? [])])];
  const bars = groupBars(await store.loadBars(symbols, addDays(earliest, -3), toEt(new Date()).date));
  return mine.map((t) => ideaResult(byCard.get(t.cardId)!, t, bars)).filter((x): x is IdeaResult => x !== null);
}
