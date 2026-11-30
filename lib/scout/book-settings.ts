/**
 * The book's settings from a page or export address, to re-size the same calls after the fact:
 * ?pct=0.02 (each position's share of the account), ?cap=1.5 or ?cap=none (gross exposure limit), ?start=250000.
 * Values outside sensible ranges are ignored (the config/book.ts value is used). Settings, never rules: they do not
 * change the version or the freeze. Pure.
 */
import type { BookRules } from "./book";

export function bookSettings(get: (k: string) => string | null | undefined): Partial<Pick<BookRules, "positionPct" | "grossCap" | "startValue">> {
  const out: Partial<Pick<BookRules, "positionPct" | "grossCap" | "startValue">> = {};
  const num = (k: string) => { const v = get(k); return v === null || v === undefined || v === "" ? null : Number(v); };
  const pct = num("pct");
  if (pct !== null && pct >= 0.001 && pct <= 0.5) out.positionPct = pct;
  const capRaw = get("cap");
  if (capRaw === "none") out.grossCap = null;
  else { const cap = num("cap"); if (cap !== null && cap >= 0.1 && cap <= 20) out.grossCap = cap; }
  const start = num("start");
  if (start !== null && start >= 1000 && start <= 1e9) out.startValue = start;
  return out;
}

/** The query string for the same settings (for links between the page and its exports). */
export function settingsQuery(s: Partial<Pick<BookRules, "positionPct" | "grossCap" | "startValue">>): string {
  const q = new URLSearchParams();
  if (s.positionPct !== undefined) q.set("pct", String(s.positionPct));
  if (s.grossCap !== undefined) q.set("cap", s.grossCap === null ? "none" : String(s.grossCap));
  if (s.startValue !== undefined) q.set("start", String(s.startValue));
  return q.toString();
}
