/** The frozen rules (config/freeze.ts): which version is frozen, and recording it once the freeze date arrives. */
import { FREEZE } from "@/config/freeze";
import * as store from "./store";

/** Record the version in use as the frozen one, once, on or after FREEZE.from. Returns the frozen version id. */
export async function ensureFreeze(current: { id: number }, today: string): Promise<number | null> {
  const all = await store.freezes();
  const latest = all.at(-1);
  if (latest && latest.frozenAt.slice(0, 10) >= FREEZE.from) return latest.versionId;
  if (today < FREEZE.from) return latest?.versionId ?? null;
  await store.addFreeze(current.id, FREEZE.note);
  return current.id;
}

/** The frozen version now in force (the latest freeze), or null. */
export async function frozenVersion(): Promise<{ versionId: number; frozenAt: string } | null> {
  const f = (await store.freezes().catch(() => [])).at(-1);
  return f ? { versionId: f.versionId, frozenAt: f.frozenAt } : null;
}
