/**
 * A fetch that falls back to the relay (relay/, on a network the site accepts) when a site refuses Vercel's addresses:
 * Cboe's delayed quotes sit behind a Cloudflare challenge and GlobeNewswire behind an "Access Denied" wall for cloud
 * addresses. The direct request is tried first; on a refusal the same URL goes through the relay, and for the next half
 * hour that host goes straight to the relay. The relay must allow the host (its default list includes both).
 */
import { getText, type GetOptions } from "../http";
import { relayRoute } from "./edgar";

const RELAY_FIRST_MS = 30 * 60_000;
const relayFirstUntil = new Map<string, number>();

/** Pure: does this error look like a site refusing the caller's network (not a missing page or a slow reply)? */
export const refused = (e: unknown) => /\b(403|401|429)\b|cloudflare|access denied|attention required|forbidden|ip address has been blocked/i.test(e instanceof Error ? e.message : String(e));

/** Sites that do not refuse cloud addresses but never answer them (Nasdaq's API hangs, 22 Dec 2026): no answer counts as a refusal there. */
const HANGS_ON_CLOUD = new Set(["api.nasdaq.com"]);
const noAnswer = (e: unknown) => /fetch failed|timed? ?out|aborted|ECONNRESET|socket hang up|other side closed/i.test(e instanceof Error ? e.message : String(e));

export async function getTextOrRelay(url: string, opts: GetOptions = {}, env: NodeJS.ProcessEnv = process.env): Promise<{ body: string; via: "direct" | "relay" }> {
  const host = new URL(url).host;
  const r = relayRoute(env);
  const viaRelay = async () => ({ body: await getText(r!.url(url), { ...opts, headers: r!.headers, minIntervalMs: Math.max(opts.minIntervalMs ?? 0, 150), retries: 0 }), via: "relay" as const });
  if (r && (relayFirstUntil.get(host) ?? 0) > Date.now()) {
    try {
      return await viaRelay();
    } catch {
      /* the relay may be asleep: try the site itself */
    }
  }
  try {
    return { body: await getText(url, opts), via: "direct" };
  } catch (e) {
    if (!r || !(refused(e) || (HANGS_ON_CLOUD.has(host) && noAnswer(e)))) throw e;
    try {
      const out = await viaRelay();
      relayFirstUntil.set(host, Date.now() + RELAY_FIRST_MS);
      return out;
    } catch (e2) {
      throw new Error(`${e instanceof Error ? e.message : String(e)}; through the relay: ${e2 instanceof Error ? e2.message.slice(0, 160) : String(e2)}`);
    }
  }
}
