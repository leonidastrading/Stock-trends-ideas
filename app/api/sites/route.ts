import { after, NextResponse } from "next/server";
import { z } from "zod";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { defaultDeps, runImportJob } from "@/lib/scout/engine";
import type { ImportItem } from "@/lib/scout/importer";
import { addSite, checkSite, LATEST, readArticles, readLatest } from "@/lib/scout/sites";
import { sendToImport } from "@/lib/scout/inbox";
import * as store from "@/lib/scout/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), url: z.string().trim().min(3).max(500), label: z.string().trim().max(60).optional(), kind: z.enum(["ideas", "rumors"]).optional(), readLatest: z.boolean().optional(), login: z.object({ user: z.string().min(1).max(200), password: z.string().min(1).max(500) }).optional() }),
  z.object({ action: z.literal("login"), id: z.number().int(), user: z.string().max(200).optional(), password: z.string().max(500).optional(), clear: z.boolean().optional() }),
  z.object({ action: z.literal("latest"), id: z.number().int() }),
  z.object({ action: z.literal("all"), id: z.number().int(), from: z.number().int().min(0).optional() }),
  z.object({ action: z.literal("kind"), id: z.number().int(), kind: z.enum(["ideas", "rumors"]) }),
  z.object({ action: z.literal("pause"), id: z.number().int(), active: z.boolean() }),
  z.object({ action: z.literal("remove"), id: z.number().int() }),
  z.object({ action: z.literal("check"), id: z.number().int() }),
]);

/** Settings → Your websites: add, pause, remove, or read one now. */
export async function POST(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ ok: false, errors: ["database not connected"] }, { status: 503 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 422 });
  const b = parsed.data;
  // Ideas are researched after the reply, in this function's remaining time.
  const deliver = async (items: ImportItem[], label: string) => {
    after(() => runImportJob(items, label).then(() => undefined).catch((err) => console.error(`site import failed: ${err instanceof Error ? err.message : String(err)}`)));
    return `${items.length} idea(s) sent to research`;
  };
  // The latest articles take minutes (PDFs, two AI calls, research): read after the reply.
  const latestLater = (site: store.Site) => after(() => readLatest(site, defaultDeps(), deliver).then((r) => console.log(`site latest: ${r}`)).catch((err) => console.error(`site latest failed: ${err instanceof Error ? err.message : String(err)}`)));
  try {
    if (b.action === "add") {
      const { site, found } = await addSite(b.url, b.label, undefined, b.kind ?? "ideas", b.login);
      if (b.readLatest !== false) latestLater(site);
      return NextResponse.json({ ok: true, message: `Added ${site.label}: ${site.detail}${b.readLatest !== false ? `. Reading the latest ${LATEST.articles} now: digests, ${site.kind === "rumors" ? "rumors" : "trade ideas to research"} in a few minutes (refresh to see).` : ""}`, found });
    }
    if (b.action === "latest") {
      const site = await store.getSite(b.id);
      if (!site) return NextResponse.json({ ok: false, errors: ["no such site"] }, { status: 404 });
      latestLater(site);
      return NextResponse.json({ ok: true, message: `${site.label}: reading the latest ${LATEST.articles} articles or reports now (a few minutes; this row updates when done, refresh to see).` });
    }
    if (b.action === "login") {
      // A sign-in for a feed behind a login: stored encrypted, never shown back or logged.
      const site = await store.getSite(b.id);
      if (!site) return NextResponse.json({ ok: false, errors: ["no such site"] }, { status: 404 });
      const { clearSiteLogin, saveSiteLogin } = await import("@/lib/scout/site-login");
      if (b.clear) { await clearSiteLogin(site.id); return NextResponse.json({ ok: true, message: `${site.label}: login removed.` }); }
      if (!b.user || !b.password) return NextResponse.json({ ok: false, errors: ["enter both the user name and the password"] }, { status: 422 });
      await saveSiteLogin(site.id, { user: b.user, password: b.password });
      const r = await checkSite(site, defaultDeps(), deliver).catch((err) => ({ status: "down", error: err instanceof Error ? err.message : String(err) }) as { status: string; error?: string });
      return NextResponse.json({ ok: true, message: `${site.label}: login saved. ${r.status === "down" ? `The site still refused: ${"error" in r && r.error ? r.error : "check the user name and password"}` : "The feed opens with it."}` });
    }
    if (b.action === "all") {
      // The entire feed, 10 articles a batch; each batch hands its ideas to the import (its own function, so research does
      // not eat this call's time).
      const site = await store.getSite(b.id);
      if (!site) return NextResponse.json({ ok: false, errors: ["no such site"] }, { status: 404 });
      const from = b.from ?? 0, auth = request.headers.get("authorization");
      // Batches run one after another in this call (about 15 seconds each); only when its time runs short does it call
      // this route again for the rest. Calling itself for every batch tripped Vercel's loop guard (508) after four.
      const started = Date.now();
      after(async () => {
        let at = from;
        for (;;) {
          const r = await readArticles(site, defaultDeps(), sendToImport(process.env), at, LATEST.articles).catch((err) => ({ line: `failed: ${err instanceof Error ? err.message : String(err)}`, total: 0 }));
          console.log(`site all (from ${at}): ${r.line}`);
          at += LATEST.articles;
          if (r.total <= at) return;
          if (Date.now() - started > 200_000) break;
        }
        if (auth) await fetch(new URL(request.url), { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify({ action: "all", id: site.id, from: at }) }).catch((err) => console.error(`site all: next batch not started: ${err instanceof Error ? err.message : String(err)}`));
      });
      return NextResponse.json({ ok: true, message: `${site.label}: reading every article in the feed now, ${LATEST.articles} at a time (a few minutes per ${LATEST.articles}; this row updates as each batch is done, refresh to see).` });
    }
    if (b.action === "kind") {
      await store.setSiteKind(b.id, b.kind);
      return NextResponse.json({ ok: true });
    }
    if (b.action === "pause") {
      await store.setSiteActive(b.id, b.active);
      return NextResponse.json({ ok: true });
    }
    if (b.action === "remove") {
      await store.deleteSite(b.id);
      return NextResponse.json({ ok: true });
    }
    const site = await store.getSite(b.id);
    if (!site) return NextResponse.json({ ok: false, errors: ["no such site"] }, { status: 404 });
    const r = await checkSite(site, defaultDeps(), deliver);
    return NextResponse.json({ ok: true, message: r.error ? `${site.label}: ${r.error}` : `${site.label}: ${r.newArticles ?? 0} new article(s)${r.read ? `, ${r.read} read, ${r.ideas} idea(s) sent to research (cards in a few minutes)` : ""}` });
  } catch (err) {
    return NextResponse.json({ ok: false, errors: [err instanceof Error ? err.message : String(err)] }, { status: 422 });
  }
}
