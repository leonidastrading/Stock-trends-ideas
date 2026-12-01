/**
 * Which kinds of phone alert are switched off (Settings → Phone alerts). Stored as settings key "push"; until it is
 * first saved, the older three switches (promoted cards, story trades, after the catalyst) decide those three.
 * Every alert is on unless switched off. Server only.
 */
import { hasDatabase, query as q } from "../db";
import { PUSH_IDS, type PushCategory } from "../push-categories";

export interface PushPrefs { off: PushCategory[] }

/** Pure: the stored preferences, or (never saved) what the older switches implied. Unknown names are dropped. */
export function prefsFrom(saved: unknown, legacy: { notifyPromoted?: boolean; notifyStories?: boolean; notifyReviews?: boolean } | null): PushPrefs {
  const off = (saved as { off?: unknown })?.off;
  if (Array.isArray(off)) return { off: off.filter((x): x is PushCategory => (PUSH_IDS as string[]).includes(x)) };
  const fromLegacy: PushCategory[] = [];
  if (legacy?.notifyPromoted === false) fromLegacy.push("cards");
  if (legacy?.notifyStories === false) fromLegacy.push("stories");
  if (legacy?.notifyReviews === false) fromLegacy.push("reviews");
  return { off: fromLegacy };
}

export async function loadPushPrefs(): Promise<PushPrefs> {
  const rows = await q(`SELECT key, value FROM settings WHERE key IN ('push', 'scout')`);
  const by = new Map(rows.map((r) => [String(r.key), r.value]));
  return prefsFrom(by.get("push"), by.get("scout") ?? null);
}

export async function savePushPrefs(p: PushPrefs): Promise<void> {
  await q(`INSERT INTO settings (key, value, updated_at) VALUES ('push', $1, now()) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`, [JSON.stringify({ off: p.off.filter((x) => (PUSH_IDS as string[]).includes(x)) })]);
  cache = null;
}

let cache: { at: number; off: Set<string> } | null = null;

/** Is this kind of alert switched on? Read at most once a minute; when the setting cannot be read, alerts still go out. */
export async function pushOn(category: PushCategory): Promise<boolean> {
  if (!hasDatabase()) return true;
  try {
    if (!cache || Date.now() - cache.at > 60_000) cache = { at: Date.now(), off: new Set((await loadPushPrefs()).off) };
    return !cache.off.has(category);
  } catch {
    return true;
  }
}
