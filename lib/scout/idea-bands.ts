/**
 * The bands the Ideas filters and the Scoreboard's portfolio filters share, so a card lands in the same band on both.
 * Bands in a group do not overlap, so their counts add up to the total. Pure.
 */
import type { StoredCard } from "./store";

export const CONF_BANDS = [
  { key: "lt50", label: "Confidence under 50", lo: 0, hi: 50 }, { key: "50", label: "50–59", lo: 50, hi: 60 }, { key: "60", label: "60–69", lo: 60, hi: 70 },
  { key: "70", label: "70–79", lo: 70, hi: 80 }, { key: "80", label: "80+", lo: 80, hi: Infinity },
] as const;
export const SHORT_BANDS = [
  { key: "lt5", label: "Short under 5% of float", lo: 0, hi: 5 }, { key: "5", label: "5–10%", lo: 5, hi: 10 }, { key: "10", label: "10–20%", lo: 10, hi: 20 },
  { key: "20", label: "20%+", lo: 20, hi: Infinity }, { key: "unknown", label: "short interest unknown", lo: NaN, hi: NaN },
] as const;
/** The card's own scores as filters (in % as shown on the card): five bands each, three for rank. */
/** What the score filters read: the four scores and the rank (a full card or the list's light one). */
type Scored = { card: Pick<StoredCard["card"], "scores">; rankScore: number };
export const SCORE_FILTERS = [
  { param: "nov", label: "novelty", get: (c: Scored) => c.card.scores.novelty * 10 },
  { param: "mat", label: "materiality", get: (c: Scored) => c.card.scores.materiality * 10 },
  { param: "evi", label: "evidence", get: (c: Scored) => c.card.scores.breadth_of_evidence * 10 },
  { param: "early", label: "early", get: (c: Scored) => c.card.scores.lateness * 10 },
  { param: "rank", label: "rank", get: (c: Scored) => c.rankScore },
] as const;
export type ScoreParam = (typeof SCORE_FILTERS)[number]["param"];
export const SCORE_BANDS = (param: ScoreParam) => (param === "rank"
  ? [{ key: "lt30", label: "under 30%", lo: 0, hi: 30 }, { key: "30", label: "30–49%", lo: 30, hi: 50 }, { key: "50", label: "50%+", lo: 50, hi: Infinity }]
  : [{ key: "lt50", label: "under 50%", lo: 0, hi: 50 }, { key: "50", label: "50–69%", lo: 50, hi: 70 }, { key: "70", label: "70–79%", lo: 70, hi: 80 }, { key: "80", label: "80–89%", lo: 80, hi: 90 }, { key: "90", label: "90%+", lo: 90, hi: Infinity }]);

/** The band a value falls in ("unknown" when there is no value). */
export const band = (bands: ReadonlyArray<{ key: string; lo: number; hi: number }>, v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v) ? "unknown" : bands.find((b) => v >= b.lo && v < b.hi)?.key ?? "";
