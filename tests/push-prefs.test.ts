import { afterEach, describe, expect, it, vi } from "vitest";
import { setQuerierForTests } from "../lib/db";
import { sendPush } from "../lib/notify";
import { PUSH_CATEGORIES, PUSH_IDS } from "../lib/push-categories";
import { prefsFrom } from "../lib/scout/push-prefs";

afterEach(() => setQuerierForTests(null));

describe("phone alert categories", () => {
  it("has a label and a description for every kind, with unique names", () => {
    expect(new Set(PUSH_IDS).size).toBe(PUSH_IDS.length);
    for (const c of PUSH_CATEGORIES) { expect(c.label.length).toBeGreaterThan(3); expect(c.about.length).toBeGreaterThan(10); }
  });
  it("keeps what was saved, drops unknown names, and carries over the older three switches until first saved", () => {
    expect(prefsFrom({ off: ["trump", "nonsense", "moves"] }, null)).toEqual({ off: ["trump", "moves"] });
    expect(prefsFrom(undefined, { notifyPromoted: true, notifyStories: false, notifyReviews: false })).toEqual({ off: ["stories", "reviews"] });
    expect(prefsFrom({ off: [] }, { notifyStories: false })).toEqual({ off: [] });
    expect(prefsFrom(null, null)).toEqual({ off: [] });
  });
  it("does not send a kind that is switched off, sends the rest, and always sends an uncategorised push", async () => {
    setQuerierForTests({ query: async (sql) => (/FROM settings/.test(sql) ? [{ key: "push", value: { off: ["trump"] } }] : []) });
    const env = { NTFY_TOPIC: "t" } as unknown as NodeJS.ProcessEnv;
    const fetchImpl = vi.fn(async () => new Response("ok"));
    await sendPush({ category: "trump", title: "a", message: "b" }, env, fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).not.toHaveBeenCalled();
    await sendPush({ category: "halts", title: "a", message: "b" }, env, fetchImpl as unknown as typeof fetch);
    await sendPush({ title: "test", message: "b" }, env, fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
