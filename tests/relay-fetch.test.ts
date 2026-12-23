import { describe, expect, it } from "vitest";
import { getTextOrRelay, refused } from "@/lib/sources/relay-fetch";

const env = { EDGAR_PROXY_URL: "https://relay.example", EDGAR_PROXY_TOKEN: "t" } as unknown as NodeJS.ProcessEnv;

describe("fetch with a relay fallback", () => {
  it("knows a refusal from a missing page", () => {
    expect(refused(new Error("cdn.cboe.com 403: Attention Required! | Cloudflare"))).toBe(true);
    expect(refused(new Error("www.globenewswire.com 403: Access Denied"))).toBe(true);
    expect(refused(new Error("cdn.cboe.com 404: Not Found"))).toBe(false);
  });

  it("goes through the relay when the site refuses, and says so", async () => {
    const calls: string[] = [];
    const f = (async (u: RequestInfo | URL) => {
      calls.push(String(u));
      return String(u).startsWith("https://relay.example") ? new Response("ok via relay", { status: 200 }) : new Response("Attention Required! | Cloudflare", { status: 403 });
    }) as typeof fetch;
    const r = await getTextOrRelay("https://a1.example/x.json", { fetchImpl: f, cacheMs: 0, retries: 0, minIntervalMs: 0 }, env);
    expect(r).toEqual({ body: "ok via relay", via: "relay" });
    expect(calls[1]).toBe(`https://relay.example/fetch?url=${encodeURIComponent("https://a1.example/x.json")}`);
  });

  it("does not use the relay for a missing page or when none is set up", async () => {
    const f = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;
    await expect(getTextOrRelay("https://a2.example/x", { fetchImpl: f, cacheMs: 0, retries: 0, minIntervalMs: 0 }, env)).rejects.toThrow(/404/);
    const g = (async () => new Response("Access Denied", { status: 403 })) as typeof fetch;
    await expect(getTextOrRelay("https://a3.example/x", { fetchImpl: g, cacheMs: 0, retries: 0, minIntervalMs: 0 }, {} as NodeJS.ProcessEnv)).rejects.toThrow(/403/);
  });
});

describe("a site that never answers cloud addresses", () => {
  it("goes through the relay when Nasdaq does not answer, but not for any other host", async () => {
    const { getTextOrRelay } = await import("@/lib/sources/relay-fetch");
    const env = { EDGAR_PROXY_URL: "https://relay.example", EDGAR_PROXY_TOKEN: "t" } as unknown as NodeJS.ProcessEnv;
    const fetchImpl = (async (url: string) => { if (url.startsWith("https://relay.example")) return new Response("{\"ok\":1}"); throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    expect(await getTextOrRelay("https://api.nasdaq.com/api/calendar/earnings?date=2026-12-22", { fetchImpl, retries: 0 }, env)).toEqual({ body: "{\"ok\":1}", via: "relay" });
    await expect(getTextOrRelay("https://example.com/x", { fetchImpl, retries: 0 }, env)).rejects.toThrow(/fetch failed/);
  });
});
