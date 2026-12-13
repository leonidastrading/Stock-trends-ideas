import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/export/route";
import { viewerMay } from "@/lib/auth";
import { setQuerierForTests } from "@/lib/db";
import * as store from "@/lib/scout/store";
import { sampleCard } from "./card.test";

let pg: PGlite;
beforeAll(() => {
  pg = new PGlite();
  setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
  process.env.DASHBOARD_USER = "u"; process.env.DASHBOARD_PASSWORD = "p";
});
afterAll(() => { setQuerierForTests(null); delete process.env.DASHBOARD_USER; delete process.env.DASHBOARD_PASSWORD; });

describe("the Ideas page's CSV download", () => {
  it("gives the listed cards only, in the page's order, with the thesis", async () => {
    const v = await store.ensureVersion("h", "m", "high", {});
    const add = async (title: string, thesis: string) => (await store.insertCard({ versionId: v.id, origin: "human", card: sampleCard({ title, thesis }), model: "m", modelServed: null, prompt: "p", replyText: "r", usage: null, costUsd: null, status: "promoted", gateNotes: [], catalystDate: null, rankScore: 1 })).id;
    const a = await add("First card", "Long A: one.");
    await add("Left out", "Long B: two.");
    const c = await add("Third card", "Long C: the new CEO, buying back stock.");
    const form = new FormData();
    form.set("ids", `${c},${a}`);
    const res = await POST(new Request("http://x/api/export", { method: "POST", body: form, headers: { authorization: `Basic ${btoa("u:p")}` } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("trend-scout-ideas.csv");
    const [head, ...rows] = (await res.text()).split("\n");
    expect(head.split(",").slice(7, 9)).toEqual(["title", "thesis"]);
    expect(rows.map((r) => Number(r.split(",")[0]))).toEqual([c, a]);
    expect(rows[0]).toContain('"Long C: the new CEO, buying back stock."');
    expect(viewerMay("/api/export", "POST")).toBe(true);
  });
  it("refuses without the login", async () => {
    const res = await POST(new Request("http://x/api/export", { method: "POST", body: new FormData() }));
    expect(res.status).toBe(401);
  });
});
