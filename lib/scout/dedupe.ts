/**
 * One card per stock and direction per player: a second card on the same call (say two angles on PRE from one
 * pasted article) would count the same bet twice on the Scoreboard. The options desk is left out (its flags have
 * their own limit). The story desk cards a story again when it reaches a new stage; short of that (a story that is
 * only building, or read again), it may not repeat the same side of the same stock within a few days.
 */
import { companyKey, normalizeTicker } from "./tickers";
import { toEt } from "@/lib/time";
import { PLAYER_LABEL, playerOf, playerTerm, STORY_DAYS, type Player } from "./scoreboard";
import type { Candidate, StoredCard, Track } from "./store";
import type { ImportItem } from "./importer";

/** The same window as the Scoreboard's stories (one rule for what counts once). */
export const DUPLICATE_DAYS = STORY_DAYS;
const EXEMPT: Player[] = ["scout_story", "scout_options"];
/** Short of a new stage, the story desk may not card the same side of the same stock again within these days (NTNX: #423 in the evening, #448 the next morning, nothing new between them). */
export const STORY_REPEAT_DAYS = 5;

export interface Existing { cardId: number; createdAt: string; symbol: string; direction: "long" | "short"; player: Player; /** Its paper track is still open (it may be older than the window). */ open?: boolean }

/** Pure: recent cards with their player, leaving out cards excluded from scoring (they followed the wrong security). */
export function existingCalls(cards: StoredCard[], candidates: Candidate[], tracks: Track[]): Existing[] {
  const termOf = new Map(candidates.filter((c) => c.cardId !== null).map((c) => [c.cardId!, playerTerm(c)]));
  const excluded = new Set(tracks.filter((t) => t.excluded).map((t) => t.cardId));
  const open = new Set(tracks.filter((t) => !t.exitDate && !t.excluded).map((t) => t.cardId));
  return cards.filter((c) => !excluded.has(c.id)).map((c) => ({ cardId: c.id, createdAt: c.createdAt, symbol: c.primaryTicker, direction: c.direction, player: playerOf(c.origin, termOf.get(c.id)), open: open.has(c.id) }));
}

/**
 * Pure: the earlier card that makes this call a repeat, if any. Without a direction yet, any card on the stock counts.
 *
 * Two rules. A player may not repeat its own call on a stock (as always). And, from 6 Dec 2026 at Vadim's instruction
 * ("there is no reason to repeat the same card over and over again"), no desk or bot cards a stock that any player
 * already has a card on in the window: FRHC got #784 (Vadim's button), #791 (a bot's file) and #798 (the story desk)
 * in 13 hours, the same short on the same news, each one saying it duplicated the last. Vadim's own requests are
 * checked against his own cards only: he asked for them. The options desk keeps its own limit, and the story desk
 * still cards a story again when it reaches a new stage or takes the other side.
 */
export function duplicateOf(existing: Existing[], call: { origin: "scout" | "human"; term: string; symbol: string | undefined; direction?: "long" | "short"; now?: Date }): Existing | null {
  if (!call.symbol) return null;
  const player = playerOf(call.origin, call.term);
  const sym = normalizeTicker(call.symbol) ?? call.symbol.toUpperCase();
  // One company is one stock whatever the share class (HEI #1134 and HEI.A #1135, 46 seconds apart: a bug, 16 Dec 2026).
  const covered = (e: Existing) => companyKey(e.symbol) === companyKey(sym) && (!call.direction || e.direction === call.direction);
  // A call still held on paper on the same side blocks every desk, Vadim's own button included (13 Dec 2026).
  const held = call.direction ? existing.find((e) => e.open && covered(e)) : undefined;
  if (held) return held;
  if (player === "scout_story") {
    // Same stock, same side, a few days apart: the same bet twice. A different side, or a later stage, is a new card.
    // A new stage (an institution acted in a headline the desk had not read) is a new card, as it always was.
    if (!call.direction || /\(stage \d+\)/.test(call.term)) return null;
    const since = (call.now ?? new Date()).getTime() - STORY_REPEAT_DAYS * 86400_000;
    return existing.find((e) => e.player === player && covered(e) && Date.parse(e.createdAt) >= since) ?? existing.find((e) => e.player !== player && covered(e)) ?? null;
  }
  if (EXEMPT.includes(player)) return null;
  const own = existing.find((e) => e.player === player && covered(e));
  if (own || player === "you") return own ?? null;
  return existing.find(covered) ?? null;
}

/** Pure: why a repeat got no card, in words, naming the card that already covers it and whose it is. */
export function duplicateReason(dup: Existing, call: { origin: "scout" | "human"; term: string }): string {
  const mine = dup.player === playerOf(call.origin, call.term);
  const who = mine ? "for the same player" : `(${PLAYER_LABEL[dup.player] ?? dup.player})`;
  return dup.open
    ? `duplicate: card #${dup.cardId} (${dup.createdAt.slice(0, 10)}) already holds ${dup.direction} ${dup.symbol} on paper ${who}; no second card on the same side while it is open, whoever brings it`
    : `duplicate: card #${dup.cardId} (${dup.createdAt.slice(0, 10)}) already calls ${dup.direction} ${dup.symbol} ${mine ? "for the same player" : `${who}; no second card on a stock within ${DUPLICATE_DAYS} days, whoever brings it`}`;
}

/** Pure: ideas in one document about the same stock and direction become one idea (the first one's term, both observations). */
export function mergeSameStock(items: ImportItem[]): ImportItem[] {
  return mergeWithPlan(items).merged;
}

/** Pure: the merged list, and for each original item the position (in `items`) of the item it was folded into (itself when kept). */
export function mergeWithPlan(items: ImportItem[]): { merged: ImportItem[]; into: number[] } {
  const out: ImportItem[] = [];
  const firstOf: number[] = [];
  const into: number[] = [];
  const key = (it: ImportItem) => {
    const t = it.tickers.map(normalizeTicker).find((x): x is string => !!x);
    return t ? `${t}:${it.direction ?? "any"}` : null;
  };
  for (const [i, it] of items.entries()) {
    const k = key(it);
    const at = k ? out.findIndex((o) => key(o) === k || (key(o)?.split(":")[0] === k.split(":")[0] && (!o.direction || !it.direction))) : -1;
    const same = at >= 0 ? out[at] : undefined;
    if (!same) { out.push({ ...it }); firstOf.push(i); into.push(i); continue; }
    into.push(firstOf[at]);
    same.observation = `${same.observation} Also in the same document (${it.term}): ${it.observation}`.slice(0, 2000);
    same.tickers = [...new Set([...same.tickers, ...it.tickers])].slice(0, 8);
    same.direction = same.direction ?? it.direction;
    same.catalyst_date = same.catalyst_date || it.catalyst_date;
  }
  return { merged: out, into };
}

/**
 * Pure: cards that repeat an earlier call (same stock and direction, whoever made either card, within DUPLICATE_DAYS or
 * while the earlier card's paper track is open), mapped to the card they repeat. Covers cards logged before the duplicate check existed; they stay on file but are shown under
 * the first card and left out of scoring, so one bet counts once.
 */
export function repeatCards(cards: Array<{ id: number; createdAt: string; origin: "scout" | "human"; primaryTicker: string; direction: "long" | "short" }>, termOf: Map<number, string>,
  tracks: Array<{ cardId: number; exitDate: string | null; excluded?: string | null }> = []): Map<number, number> {
  // From 13 Dec 2026, at Vadim's instruction ("The repeat check should be same stock and direction, whoever made the
  // card"): any player, and also after the window while the first card's paper track is still open (RYTM #1067 came 25
  // days after #220, which was still held). termOf is kept for the callers; the player no longer matters.
  void termOf;
  const trackOf = new Map(tracks.map((t) => [t.cardId, t]));
  const out = new Map<number, number>();
  const kept: Array<{ id: number; at: number; symbol: string; direction: string }> = [];
  for (const c of cards.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)) {
    if (trackOf.get(c.id)?.excluded) continue;
    const at = Date.parse(c.createdAt), day = toEt(new Date(c.createdAt)).date;
    const first = kept.find((k) => companyKey(k.symbol) === companyKey(c.primaryTicker) && k.direction === c.direction && (at - k.at <= DUPLICATE_DAYS * 86400_000 || openOn(trackOf.get(k.id), day)));
    if (first) out.set(c.id, first.id);
    else kept.push({ id: c.id, at, symbol: c.primaryTicker, direction: c.direction });
  }
  return out;
}

/** A paper track still open on an ET date (no exit yet, or the exit on or after it). */
const openOn = (t: { exitDate: string | null; excluded?: string | null } | undefined, day: string) => !!t && !t.excluded && (t.exitDate === null || t.exitDate >= day);

/**
 * Pure: cards written while an earlier card held the other side of the same stock on paper (TSLA #87, long while #18
 * was short): the book refuses them ("conflict: opposite an open position"), so they are not scored either (13 Dec
 * 2026, Vadim). Card id -> the earlier card it is opposite.
 */
export function conflictCards(cards: Array<{ id: number; createdAt: string; primaryTicker: string; direction: "long" | "short" }>,
  tracks: Array<{ cardId: number; exitDate: string | null; excluded?: string | null }>): Map<number, number> {
  const trackOf = new Map(tracks.map((t) => [t.cardId, t]));
  const sorted = cards.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  const out = new Map<number, number>();
  sorted.forEach((c, i) => {
    if (!trackOf.has(c.id) || trackOf.get(c.id)?.excluded) return;
    const day = toEt(new Date(c.createdAt)).date;
    const other = sorted.slice(0, i).find((k) => companyKey(k.primaryTicker) === companyKey(c.primaryTicker) && k.direction !== c.direction && !out.has(k.id) && openOn(trackOf.get(k.id), day));
    if (other) out.set(c.id, other.id);
  });
  return out;
}
