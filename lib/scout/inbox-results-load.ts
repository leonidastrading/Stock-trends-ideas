import { loadIdeas } from "./ideas-load";
import { toIdeaRec, type IdeaRec } from "./inbox-report";
import type { IdeaResult } from "./scoring";
import * as store from "./store";

/** Every stored inbox idea with the paper result of its card (repeats and wrong-security tracks left out, as on the Scoreboard). */
export async function loadInboxResults(): Promise<{ ideas: IdeaRec[]; raw: Array<Record<string, unknown>>; results: Map<number, IdeaResult> }> {
  const raw = (await store.inboxIdeaResults()) as Array<Record<string, unknown>>;
  const ideas = raw.map(toIdeaRec);
  const ids = new Set(ideas.map((i) => i.cardId).filter((x): x is number => x !== null));
  if (!ids.size) return { ideas, raw, results: new Map() };
  const [cards, tracks] = await Promise.all([store.allCards(), store.allTracks()]);
  // Repeats are judged against every card (an inbox card repeating an earlier call counts once); only inbox tracks are priced.
  const res = await loadIdeas(cards, tracks.filter((t) => ids.has(t.cardId)));
  return { ideas, raw, results: new Map(res.filter((r) => ids.has(r.cardId)).map((r) => [r.cardId, r])) };
}
