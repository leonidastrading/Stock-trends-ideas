import { describe, expect, it } from "vitest";
import { basicAuth, sealLogin, unsealLogin, withLogin } from "@/lib/scout/site-login";

describe("site logins", () => {
  it("seals and opens a login only with the same secret", () => {
    const blob = sealLogin("s".repeat(40), { user: "vadim", password: "p@ss word" });
    expect(blob).not.toContain("p@ss");
    expect(unsealLogin("s".repeat(40), blob)).toEqual({ user: "vadim", password: "p@ss word" });
    expect(unsealLogin("t".repeat(40), blob)).toBeNull();
  });

  it("sends the login to the site's own host and nowhere else", async () => {
    const seen: Array<[string, string | null]> = [];
    const base = (async (input: RequestInfo | URL, init?: RequestInit) => { seen.push([String(input), new Headers(init?.headers).get("authorization")]); return new Response("ok"); }) as typeof fetch;
    const f = withLogin(base, "https://predict-ai-rosy.vercel.app/feed.xml", basicAuth({ user: "a", password: "b" }))!;
    await f("https://predict-ai-rosy.vercel.app/post/1", { headers: { "user-agent": "x" } });
    await f("https://example.com/other");
    expect(seen).toEqual([["https://predict-ai-rosy.vercel.app/post/1", `Basic ${Buffer.from("a:b").toString("base64")}`], ["https://example.com/other", null]]);
    expect(withLogin(base, "https://x.com", null)).toBe(base);
  });
});
