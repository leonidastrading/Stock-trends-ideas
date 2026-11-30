/**
 * The book's settings from a page or export address, to re-run the same calls after the fact:
 * ?pct=0.02 (each position's share of the account), ?cap=1.5 or ?cap=none (gross exposure limit), ?start=250000,
 * ?maxPerDay=3 (the most new positions opened per entry day), ?rankBy=materiality (the card score that picks them:
 * rank | materiality | confidence | novelty | breadth | lateness), ?include=Insider buy,Congress and
 * ?exclude=Insider buy (sources, matched on any part of the desk, origin tag, source label or inbox bot, any case).
 * Values outside sensible ranges are ignored (the config/book.ts value is used). Settings, never rules: they do not
 * change the version or the freeze, and every idea is still written and scored. Pure.
 */
import { RANK_BY, type RankBy } from "./book";
import type { BookSettings } from "./ledger";

const list = (v: string | null | undefined) => (v ?? "").split(/[,;\n]/).map((x) => x.trim()).filter((x) => x);

export function bookSettings(get: (k: string) => string | null | undefined): BookSettings {
  const out: BookSettings = {};
  const num = (k: string) => { const v = get(k); return v === null || v === undefined || v === "" ? null : Number(v); };
  const pct = num("pct");
  if (pct !== null && pct >= 0.001 && pct <= 0.5) out.positionPct = pct;
  const capRaw = get("cap");
  if (capRaw === "none") out.grossCap = null;
  else { const cap = num("cap"); if (cap !== null && cap >= 0.1 && cap <= 20) out.grossCap = cap; }
  const start = num("start");
  if (start !== null && start >= 1000 && start <= 1e9) out.startValue = start;
  const per = num("maxPerDay");
  if (per !== null && Number.isInteger(per) && per >= 1 && per <= 1000) out.maxNewPerDay = per;
  const rank = get("rankBy");
  if (rank && (RANK_BY as string[]).includes(rank)) out.rankBy = rank as RankBy;
  const inc = list(get("include")), exc = list(get("exclude"));
  if (inc.length) out.include = inc;
  if (exc.length) out.exclude = exc;
  return out;
}

/** The query string for the same settings (for links between the page and its exports). */
export function settingsQuery(s: BookSettings): string {
  const q = new URLSearchParams();
  if (s.positionPct !== undefined) q.set("pct", String(s.positionPct));
  if (s.grossCap !== undefined) q.set("cap", s.grossCap === null ? "none" : String(s.grossCap));
  if (s.startValue !== undefined) q.set("start", String(s.startValue));
  if (s.maxNewPerDay) q.set("maxPerDay", String(s.maxNewPerDay));
  if (s.rankBy) q.set("rankBy", s.rankBy);
  if (s.include?.length) q.set("include", s.include.join(","));
  if (s.exclude?.length) q.set("exclude", s.exclude.join(","));
  return q.toString();
}
