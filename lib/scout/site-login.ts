/**
 * Logins for websites whose feed is behind a sign-in (HTTP Basic, e.g. predict-ai's feed.xml). Stored encrypted
 * (AES-256-GCM, key derived from the app's CRON_SECRET) in dashboard_cache, which the read API cannot read; never
 * shown back, never logged. The login is sent only to the site's own host.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import * as store from "./store";

const KEY = (id: number) => `sitelogin:${id}`;
const secretOf = (env: NodeJS.ProcessEnv = process.env) => env.CRON_SECRET?.trim() || env.DASHBOARD_PASSWORD?.trim() || "";
const keyOf = (secret: string) => createHash("sha256").update(`trend-scout site logins:${secret}`).digest();

/** Pure: encrypt / decrypt a login. */
export function sealLogin(secret: string, login: { user: string; password: string }): string {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", keyOf(secret), iv);
  const body = Buffer.concat([c.update(JSON.stringify(login), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString("base64")).join(".");
}
export function unsealLogin(secret: string, blob: string): { user: string; password: string } | null {
  try {
    const [iv, tag, body] = blob.split(".").map((x) => Buffer.from(x, "base64"));
    const d = createDecipheriv("aes-256-gcm", keyOf(secret), iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString("utf8"));
  } catch {
    return null; // the app secret changed: enter the login again
  }
}

/** Pure: the Authorization header for a login. */
export const basicAuth = (l: { user: string; password: string }) => `Basic ${Buffer.from(`${l.user}:${l.password}`, "utf8").toString("base64")}`;

/** Pure: a fetch that adds the header to requests to the site's own host (and nowhere else). */
export function withLogin(base: typeof fetch | undefined, siteUrl: string, header: string | null): typeof fetch | undefined {
  if (!header) return base;
  const host = new URL(siteUrl).host;
  const f = base ?? fetch;
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let same = false;
    try { same = new URL(url).host === host; } catch { /* not a URL */ }
    if (!same) return f(input, init);
    const headers = new Headers(init?.headers);
    headers.set("authorization", header);
    return f(input, { ...init, headers });
  }) as typeof fetch;
}

export async function saveSiteLogin(id: number, login: { user: string; password: string }): Promise<void> {
  const secret = secretOf();
  if (!secret) throw new Error("CRON_SECRET is not set, so a login cannot be stored safely");
  await store.cachePut(KEY(id), { blob: sealLogin(secret, login) });
}
export async function clearSiteLogin(id: number): Promise<void> {
  await store.cachePut(KEY(id), { blob: null });
}
/** The header for a site, or null when it has no login (or it can no longer be opened). */
export async function siteLoginHeader(id: number): Promise<string | null> {
  const c = await store.cacheGet<{ blob: string | null }>(KEY(id)).catch(() => null);
  const l = c?.data?.blob ? unsealLogin(secretOf(), c.data.blob) : null;
  return l ? basicAuth(l) : null;
}
/** Which of these sites have a login saved (for the "login saved" tag; nothing else about it is shown). */
export async function sitesWithLogin(ids: number[]): Promise<number[]> {
  const out: number[] = [];
  for (const id of ids) if ((await store.cacheGet<{ blob: string | null }>(KEY(id)).catch(() => null))?.data?.blob) out.push(id);
  return out;
}
/** A site's fetch with its login, if it has one. */
export async function siteFetch(site: { id: number; url: string }, base?: typeof fetch): Promise<typeof fetch | undefined> {
  return withLogin(base, site.url, await siteLoginHeader(site.id));
}
