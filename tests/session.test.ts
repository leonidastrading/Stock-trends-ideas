import { describe, expect, it } from "vitest";
import { authUser, basicHeader, checkBasicAuth, checkSession, makeSession, sessionUser, viewerMay } from "@/lib/auth";

const env = { DASHBOARD_USER: "vadim", DASHBOARD_PASSWORD: "s3cret" };

describe("remembered sign-in cookie", () => {
  it("accepts its own cookie until it expires; rejects tampering and a changed password", async () => {
    const now = Date.parse("2026-11-17T17:00:00Z");
    const v = (await makeSession(env, now))!;
    expect(await checkSession(v, env, now + 1000)).toBe(true);
    expect(await checkSession(v, env, now + 181 * 86400_000)).toBe(false);
    const [exp, sig] = v.split(".");
    expect(await checkSession(`${Number(exp) + 1}.${sig}`, env, now)).toBe(false);
    expect(await checkSession(`${exp}.${sig.slice(0, -2)}xx`, env, now)).toBe(false);
    expect(await checkSession(v, { ...env, DASHBOARD_PASSWORD: "new" }, now)).toBe(false);
    expect(await checkSession(undefined, env, now)).toBe(false);
    expect(await makeSession({}, now)).toBeNull();
  });

  it("hands the app the same login header a browser would send", () => {
    expect(checkBasicAuth(basicHeader(env), env)).toBe(true);
    expect(basicHeader({})).toBeNull();
  });
});

describe("the second login", () => {
  const two = { ...env, DASHBOARD_USER2: "guest", DASHBOARD_PASSWORD2: "0ther" };
  const header = (u: string, p: string) => `Basic ${btoa(`${u}:${p}`)}`;

  it("signs in with its own name and password, and only when both are set", () => {
    expect(authUser(header("vadim", "s3cret"), two)).toBe(1);
    expect(authUser(header("guest", "0ther"), two)).toBe(2);
    expect(authUser(header("guest", "s3cret"), two)).toBeNull();
    expect(authUser(header("vadim", "0ther"), two)).toBeNull();
    expect(authUser(header("guest", "0ther"), env)).toBeNull();
    expect(authUser(header("guest", ""), { ...env, DASHBOARD_USER2: "guest" })).toBeNull();
    expect(checkBasicAuth(header("guest", "0ther"), two)).toBe(true);
    expect(authUser(basicHeader(two, 2), two)).toBe(2);
    expect(basicHeader(env, 2)).toBeNull();
  });

  it("gets its own remembered sign-in, which is not the owner's", async () => {
    const now = Date.parse("2026-12-03T17:00:00Z");
    const mine = (await makeSession(two, now))!, theirs = (await makeSession(two, now, 2))!;
    expect(await sessionUser(mine, two, now)).toBe(1);
    expect(await sessionUser(theirs, two, now)).toBe(2);
    expect(theirs.endsWith(".2")).toBe(true);
    // The second login's cookie cannot be turned into the owner's, and the other way round.
    expect(await sessionUser(theirs.slice(0, -2), two, now)).toBeNull();
    expect(await sessionUser(`${mine}.2`, two, now)).toBeNull();
    expect(await sessionUser(`${mine}.3`, two, now)).toBeNull();
    // Changing or removing the second login signs it out; the owner's cookie is untouched.
    expect(await sessionUser(theirs, { ...two, DASHBOARD_PASSWORD2: "new" }, now)).toBeNull();
    expect(await sessionUser(theirs, env, now)).toBeNull();
    expect(await sessionUser(mine, { ...two, DASHBOARD_PASSWORD2: "new" }, now)).toBe(1);
    expect(await makeSession(env, now, 2)).toBeNull();
  });

  it("can read every page, star cards and chat with the scout, and change nothing else", () => {
    expect(viewerMay("/ideas", "GET")).toBe(true);
    expect(viewerMay("/api/cards/12", "GET")).toBe(true);
    expect(viewerMay("/api/favorites", "POST")).toBe(true);
    expect(viewerMay("/api/chat", "POST")).toBe(true);
    expect(viewerMay("/api/chat", "GET")).toBe(true);
    expect(viewerMay("/api/chat/anything", "POST")).toBe(false);
    expect(viewerMay("/api/notice", "POST")).toBe(false);
    expect(viewerMay("/api/research", "POST")).toBe(false);
    expect(viewerMay("/api/settings", "POST")).toBe(false);
    expect(viewerMay("/api/settings", "PUT")).toBe(false);
    expect(viewerMay("/ideas", "POST")).toBe(false);
    expect(viewerMay("/api/favorites", "DELETE")).toBe(false);
    expect(viewerMay("/api/schwab/login", "GET")).toBe(false);
  });
});
