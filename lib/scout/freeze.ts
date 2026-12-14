/** The frozen rules (config/freeze.ts): which version is frozen, and recording it once the freeze date arrives. */
import { FREEZE } from "@/config/freeze";
import * as store from "./store";

/**
 * Pure: does the latest recorded freeze belong to the freeze now in config? By date; when the config names a moment
 * (`at`, for a second freeze on the same day), a freeze recorded before that moment has ended.
 */
export function freezeStands(latestFrozenAt: string, from: string, at?: string): boolean {
  return at ? Date.parse(latestFrozenAt) >= Date.parse(at) : latestFrozenAt.slice(0, 10) >= from;
}

/** Record the version in use as the frozen one, once, on or after FREEZE.from. Returns the frozen version id. */
export async function ensureFreeze(current: { id: number }, today: string): Promise<number | null> {
  const all = await store.freezes();
  const latest = all.at(-1);
  if (latest && freezeStands(latest.frozenAt, FREEZE.from, (FREEZE as { at?: string }).at)) return latest.versionId;
  if (today < FREEZE.from) return latest?.versionId ?? null;
  // Two runs starting at once both saw no row and recorded the freeze twice (rows 27 and 28, 14 Dec 2026): one run records it.
  if (!(await store.tryLock(`freeze:${FREEZE.codeHash}`, 60).catch(() => false))) return latest?.versionId ?? null;
  await store.addFreeze(current.id, FREEZE.note);
  return current.id;
}

/** The frozen version now in force (the latest freeze), or null. */
export async function frozenVersion(): Promise<{ versionId: number; frozenAt: string } | null> {
  const f = (await store.freezes().catch(() => [])).at(-1);
  return f ? { versionId: f.versionId, frozenAt: f.frozenAt } : null;
}
