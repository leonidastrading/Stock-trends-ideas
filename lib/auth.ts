/** Basic-auth and cron-secret checks. Works in the proxy and in route handlers. Fails closed if unset. */

function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/**
 * Who is signing in. 1 is the owner (DASHBOARD_USER / DASHBOARD_PASSWORD). 2 is the second login, there only when
 * both DASHBOARD_USER2 and DASHBOARD_PASSWORD2 are set: it can open every page, chat with the scout (its own chats) and
 * keeps its own Favorites, and cannot change anything else (viewerMay).
 */
export type Who = 1 | 2;

function loginOf(who: Who, env: Record<string, string | undefined>): { user: string; pass: string } | null {
  const user = who === 1 ? env.DASHBOARD_USER : env.DASHBOARD_USER2, pass = who === 1 ? env.DASHBOARD_PASSWORD : env.DASHBOARD_PASSWORD2;
  return user && pass ? { user, pass } : null;
}

/** Which login a basic-auth header belongs to, or null. The owner is tried first. */
export function authUser(header: string | null, env: Record<string, string | undefined> = process.env): Who | null {
  if (!header?.startsWith("Basic ")) return null;
  let decoded = "";
  try {
    decoded = atob(header.slice(6));
  } catch {
    return null;
  }
  const i = decoded.indexOf(":");
  if (i < 0) return null;
  for (const who of [1, 2] as const) {
    const l = loginOf(who, env);
    if (l && safeEqual(decoded.slice(0, i), l.user) && safeEqual(decoded.slice(i + 1), l.pass)) return who;
  }
  return null;
}

/** True for either login: what the second one may do is decided once, in the proxy (viewerMay). */
export function checkBasicAuth(header: string | null, env: Record<string, string | undefined> = process.env): boolean {
  return authUser(header, env) !== null;
}

/** What the second login may send besides reading: its own Favorites, questions to the scout (its own chats), and the Ideas page's CSV download (a read). */
const VIEWER_POSTS = new Set(["/api/favorites", "/api/chat", "/api/export"]);

/**
 * What the second login may do: read any page or data (GET), star or unstar a card on its own Favorites, and chat
 * with the scout (the chat reads and answers; it changes nothing). Not the broker connection, and nothing that
 * writes to the scout: no research, notes, settings or sends.
 */
export function viewerMay(pathname: string, method: string): boolean {
  const m = method.toUpperCase();
  if (m === "POST") return VIEWER_POSTS.has(pathname);
  if (m !== "GET" && m !== "HEAD") return false;
  return !pathname.startsWith("/api/schwab");
}

/** Vercel cron sends "Authorization: Bearer $CRON_SECRET". */
export function checkCronSecret(header: string | null, env: Record<string, string | undefined> = process.env): boolean {
  const secret = cleanSecret(env.CRON_SECRET);
  const got = cleanSecret(header);
  return !!secret && !!got && safeEqual(got, secret);
}

/**
 * Tolerant of what gets pasted by hand into Vercel or a scheduler: stray spaces or line breaks, "bearer" in any case,
 * "Bearer" typed twice (the scheduler's field already had it), and quotes around the value.
 */
function cleanSecret(v: string | null | undefined): string {
  let s = (v ?? "").trim();
  for (let i = 0; i < 3; i++) s = s.replace(/^bearer[\s:]+/i, "").replace(/^["'\u201c\u2018]+|["'\u201d\u2019]+$/g, "").trim();
  return s;
}

/**
 * Why a cron call was refused, without the secret: what the caller sent (its length, not its value) against what the
 * server expects. Safe to log and to return to the caller (the expected length stays in the log only).
 */
export function cronAuthProblem(header: string | null, env: Record<string, string | undefined> = process.env): { reason: string; detail: string } {
  const secret = cleanSecret(env.CRON_SECRET);
  const got = cleanSecret(header);
  if (!secret) return { reason: "CRON_SECRET is not set on the server", detail: "server has no CRON_SECRET" };
  if (header === null) return { reason: "no Authorization header reached the app", detail: "no Authorization header" };
  if (!got) return { reason: "the Authorization header is empty", detail: `header of ${header.length} chars, empty after Bearer` };
  const shape = `${/^bearer/i.test(header.trim()) ? "with" : "without"} Bearer, ${got.length} chars received, ${secret.length} expected, ${/[^\x21-\x7e]/.test(got) ? "has spaces or non-ASCII" : "plain ASCII"}`;
  return { reason: got.length === secret.length ? "the secret does not match (same length, different value)" : "the secret does not match (different length)", detail: shape };
}

/**
 * A remembered sign-in: phone browsers forget basic-auth between tabs, so after one successful sign-in the browser
 * gets a signed cookie (180 days). Its signature is keyed on that login, so changing a password signs every device
 * of that login out. Web Crypto only (works in the proxy).
 */
export const SESSION_COOKIE = "ts_session";
export const SESSION_DAYS = 180;

async function sign(message: string, env: Record<string, string | undefined>, who: Who = 1): Promise<string | null> {
  const l = loginOf(who, env);
  if (!l) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(`trend-scout-session:${who === 1 ? "" : `${who}:`}${l.user}:${l.pass}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A fresh cookie value: "<expiry ms>.<signature>" for the owner, "<expiry ms>.<signature>.2" for the second login. */
export async function makeSession(env: Record<string, string | undefined> = process.env, now = Date.now(), who: Who = 1): Promise<string | null> {
  const exp = String(now + SESSION_DAYS * 86400_000);
  const sig = await sign(exp, env, who);
  return sig ? `${exp}.${sig}${who === 1 ? "" : `.${who}`}` : null;
}

/** Whose remembered sign-in a cookie is, or null (expired, forged, or that login no longer exists). */
export async function sessionUser(value: string | undefined | null, env: Record<string, string | undefined> = process.env, now = Date.now()): Promise<Who | null> {
  if (!value) return null;
  const [exp, sig, tag, ...rest] = value.split(".");
  if (!exp || !sig || rest.length || !(Number(exp) > now)) return null;
  const who: Who | null = tag === undefined ? 1 : tag === "2" ? 2 : null;
  if (!who) return null;
  const want = await sign(exp, env, who);
  return want && safeEqual(sig, want) ? who : null;
}

export async function checkSession(value: string | undefined | null, env: Record<string, string | undefined> = process.env, now = Date.now()): Promise<boolean> {
  return (await sessionUser(value, env, now)) !== null;
}

/** The Authorization header a login would send (handed on to the app when the cookie is valid). */
export function basicHeader(env: Record<string, string | undefined> = process.env, who: Who = 1): string | null {
  const l = loginOf(who, env);
  return l ? `Basic ${btoa(`${l.user}:${l.pass}`)}` : null;
}
