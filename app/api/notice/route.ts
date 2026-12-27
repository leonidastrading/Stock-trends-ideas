import { after, NextResponse } from "next/server";
import { z } from "zod";
import { KINDS } from "@/config/scout";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { defaultDeps, runImportJob } from "@/lib/scout/engine";
import { researchCandidate } from "@/lib/scout/research";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Longer than this, the text is treated as a pasted page or article: the ideas are pulled out of it first. */
const PASTE_CHARS = 1500;
/** An uploaded document: this many ideas are researched at once (inside this call's 5 minutes, three at a time)... */
const UPLOAD_IDEAS = 6;
/** ...and every other idea in the document waits in line and is researched one after another, straight after (no limit on how many). */
/** Pasted text: this many are researched inside the call; any more wait in line the same way. */
const PASTE_IDEAS = 12;

const schema = z.object({
  observation: z.string().trim().min(5), // No upper limit: a long paste is read in parts of 60,000 characters.
  term: z.string().trim().min(1).max(80).optional(),
  kind: z.enum(KINDS).nullable().optional(),
  tickers: z.array(z.string().trim().toUpperCase().regex(/^[A-Z]{1,5}(\.[A-Z])?$/)).max(5).optional(),
  /** Sent by a page's "Research it" button: researched as it is (never read as a pasted article), with its source. */
  direct: z.boolean().optional(),
  from: z.object({ label: z.string().trim().min(1).max(40), url: z.string().trim().max(400).nullable().optional() }).optional(),
  /** The original item behind a page's "Research it" (a headline): its outlet, author, link and publish time. */
  origin: z.object({ outlet: z.string().max(120).nullable(), author: z.string().max(120).nullable(), url: z.string().max(400).nullable(), publishedAt: z.string().max(40).nullable() }).partial().optional(),
  /** Sent by the Research tab: start the research and answer at once; the result shows on the tab when it is done. */
  background: z.boolean().optional(),
  /** Sent by the Research tab's upload: the observation is this document's text (the file name, for the record). */
  doc: z.string().trim().min(1).max(200).optional(),
  /** Whose idea a short note is: Vadim's own, or one he is passing on. Kept beside the card; the research never sees it. */
  whose: z.enum(["own", "passed_on"]).optional(),
});

/**
 * "I noticed something": research Vadim's observation now and return the card (human-originated).
 * A long paste (a whole page or article) is read for ideas first, like an inbox document; each idea is then
 * researched in the background and scored as Vadim's.
 */
/** The listed tickers a typed idea names, at most 5 (the form's own limit). Empty when the listings cannot be read. */
async function namedTickers(text: string): Promise<string[]> {
  try {
    const listed = new Set((await import("@/lib/scout/symbol-search").then(({ listings }) => listings())).map((l) => l.s));
    return (await import("@/lib/scout/live-context")).tickersAsked(text, listed, 5);
  } catch {
    return [];
  }
}

export async function POST(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ ok: false, errors: ["database not connected"] }, { status: 503 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 422 });
  const { observation, term, kind, tickers, direct, from, background, doc, whose, origin } = parsed.data;
  try {
    // A long paste, or a document uploaded on its own (however short): the ideas are pulled out first.
    if ((observation.length > PASTE_CHARS || doc) && !direct) {
      const deps = defaultDeps();
      const { ideasFrom } = await import("@/lib/scout/inbox");
      // An upload's reading and research are traced by a hash of its text, so the Research tab can show the thinking.
      const docSha = doc ? (await import("node:crypto")).createHash("sha1").update(observation).digest("hex") : undefined;
      const { withTrace } = await import("@/lib/scout/thoughts");
      const traced = <T,>(fn: () => Promise<T>) => (docSha ? withTrace({ doc: docSha }, fn) : fn());
      const { items } = await traced(() => ideasFrom(observation, doc ? `document Vadim uploaded: ${doc}` : "text pasted into I noticed something", deps));
      if (!items.length) return NextResponse.json({ ok: false, errors: [`No tradeable ideas found in the ${doc ? "document" : "pasted text"}. Add a sentence saying what you noticed, or name the tickers.`] }, { status: 422 });
      const { importResearchInput } = await import("@/lib/scout/importer");
      const { mergeSameStock } = await import("@/lib/scout/dedupe");
      const pre = items.map((it) => ({ ...it, source: "you" as const, kind: kind ?? it.kind, tickers: tickers?.length ? [...new Set([...tickers, ...it.tickers])].slice(0, 8) : it.tickers }));
      const all = mergeSameStock(pre);
      const label = `${doc ? `uploaded ${doc.slice(0, 60)}` : "pasted"} ${new Date().toISOString().slice(0, 10)}`;
      // An upload: the first six are researched inside this call's 5 minutes, three at a time; the rest wait in line.
      const now = doc ? UPLOAD_IDEAS : PASTE_IDEAS, mine = all.slice(0, now), later = all.slice(now);
      const from = { label: doc ? "Uploaded document" : "Pasted text", url: "/research" };
      // The uploaded document's name, kept with each card it leads to (a paste has no file).
      // Its version: a hash of the text, so the same name uploaded again with new text is a new version.
      const upFile = doc ? { kind: "upload" as const, path: doc.slice(0, 300), sha: docSha! } : null;
      // An uploaded document's ideas are kept one row each, like an inbox file's.
      if (upFile) await import("@/lib/scout/inbox-ideas").then(({ ideaRows, recordIdeas }) => recordIdeas(ideaRows(pre, { path: upFile.path, sha: upFile.sha, repo: null, bytes: observation.length, via: "model", readAt: new Date().toISOString(), kind: "upload" }, null, () => "uploaded document"))).catch((err) => console.error(`upload ideas not stored: ${err instanceof Error ? err.message : String(err)}`));
      if (later.length) {
        const { startRequest } = await import("@/lib/scout/research-requests");
        const { enqueue } = await import("@/lib/scout/catchup");
        for (const it of later) {
          const input = importResearchInput(it, label, upFile);
          const requestId = await traced(() => startRequest({ term: input.term, tickers: input.tickersHint, from }, "queued")).catch(() => undefined);
          await enqueue("research", `upload:${label}:${input.term.toLowerCase()}:${input.tickersHint.join(",")}`, { ...input, requestId });
        }
      }
      const origin = new URL(request.url).origin;
      after(async () => {
        await traced(() => runImportJob(mine, label, deps, doc ? from : undefined, upFile)).catch((err) => console.error(`pasted import failed: ${err instanceof Error ? err.message : String(err)}`));
        // The ideas in line start as soon as the first six are done (day or night), in calls of their own.
        if (later.length) await import("@/lib/scout/catchup").then(({ kickCatchUp }) => kickCatchUp(origin)).catch(() => undefined);
      });
      return NextResponse.json({ ok: true, extracted: mine.map((m) => ({ term: m.term, tickers: m.tickers, direction: m.direction ?? null })), queued: later.map((m) => ({ term: m.term, tickers: m.tickers })), found: items.length }, { status: 202 });
    }
    const { tracked } = await import("@/lib/scout/research-requests");
    // Invisible characters (Reuters puts zero-width joiners in its headlines) would make every search miss.
    const label = (term || observation.split(/[.!?\n]/)[0]).replace(/[\u200b-\u200d\u2060\ufeff]/g, "").slice(0, 80);
    // No ticker in the ticker box: the ones named in the idea itself are used ("goog googl, I think will lead ..."),
    // read the way the chat reads them ($NVDA, NVDA, or a lower-case word that is a listed symbol and not an English word).
    const named = tickers?.length ? tickers : await namedTickers(label);
    const source = from ?? (background ? { label: "Research tab", url: "/research" } : { label: "Your note", url: "/notice" });
    // A "what if" question with no ticker named has no facts to check: answered in Chat, not researched into a card.
    const { isScenario } = await import("@/lib/scout/scenario");
    if (!direct && !named.length && isScenario(observation)) {
      const { authUser } = await import("@/lib/auth");
      const who = authUser(request.headers.get("authorization")) ?? 1;
      const answer = () => tracked({ term: label, tickers: [], from: source }, async () => {
        const st = await import("@/lib/scout/store");
        const { buildBriefing, chatTurn } = await import("@/lib/scout/chat");
        const id = await st.createChatThread(await buildBriefing(), who);
        const thread = (await st.getChatThread(id, who))!;
        const at = new Date().toISOString();
        const reply = (await chatTurn(thread, observation, () => undefined)).text;
        await st.appendChat(id, [{ role: "user", content: observation, at }, { role: "assistant", content: reply, at: new Date().toISOString() }]);
        return { outcome: "answered in Chat", reason: `a what-if question, so no card: read the answer at /chat?thread=${id} — ${reply.replace(/\s+/g, " ").slice(0, 300)}…` };
      });
      if (background) {
        after(async () => { await answer().catch((err) => console.error(`scenario answer failed: ${err instanceof Error ? err.message : String(err)}`)); });
        return NextResponse.json({ ok: true, started: true }, { status: 202 });
      }
      const a = await answer();
      return NextResponse.json({ ok: false, outcome: a.outcome, errors: [a.reason] }, { status: 422 });
    }
    const run = () => tracked({ term: label, tickers: named, from: source }, async () => {
      const originSource = origin ? { outlet: origin.outlet ?? null, author: origin.author ?? null, url: origin.url ?? null, publishedAt: origin.publishedAt ?? null } : null;
      const r = await researchCandidate({ origin: "human", term: label, kindHint: kind ?? null, tickersHint: named, observation, source, originSource }, defaultDeps());
      return r.outcome === "card" ? { outcome: "card", cardId: r.card.id, status: r.card.status } : { outcome: r.outcome, reason: r.reason };
    });
    if (background) {
      after(async () => { await run().catch((err) => console.error(`research failed: ${err instanceof Error ? err.message : String(err)}`)); });
      return NextResponse.json({ ok: true, started: true }, { status: 202 });
    }
    const r = await run();
    if (r.cardId && whose) await import("@/lib/scout/store").then((s) => s.setNoteTag(r.cardId!, whose)).catch((err) => console.error(`note tag not saved for #${r.cardId}: ${err instanceof Error ? err.message : String(err)}`));
    if (r.cardId) return NextResponse.json({ ok: true, cardId: r.cardId, status: r.status });
    return NextResponse.json({ ok: false, outcome: r.outcome, errors: [r.reason] }, { status: 422 });
  } catch (err) {
    return NextResponse.json({ ok: false, errors: [err instanceof Error ? err.message : String(err)] }, { status: 500 });
  }
}

/** Say whose idea a note card was (own or passed on), now or later. */
export async function PATCH(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ ok: false, errors: ["database not connected"] }, { status: 503 });
  const body = z.object({ cardId: z.number().int().positive(), whose: z.enum(["own", "passed_on"]) }).safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ ok: false, errors: ["send a card number and own or passed_on"] }, { status: 422 });
  await import("@/lib/scout/store").then((s) => s.setNoteTag(body.data.cardId, body.data.whose));
  return NextResponse.json({ ok: true });
}

/** Read an uploaded image (base64, already shrunk in the browser) and return what to fill the form with. */
export async function PUT(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ ok: false, errors: ["database not connected"] }, { status: 503 });
  const { IMAGE_TYPES, observationFrom, readImage } = await import("@/lib/scout/image-read");
  const body = z.object({ mediaType: z.enum(IMAGE_TYPES), data: z.string().min(100).max(6_000_000), note: z.string().max(2000).default("") }).safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ ok: false, errors: ["send a JPEG, PNG, GIF or WebP image (under about 4 MB)"] }, { status: 422 });
  try {
    const r = await readImage({ mediaType: body.data.mediaType, data: body.data.data }, body.data.note, { callModel: defaultDeps().callModel, now: new Date() });
    return NextResponse.json({ ok: true, reading: r, observation: observationFrom(r, body.data.note), term: r.term, tickers: r.tickers });
  } catch (err) {
    return NextResponse.json({ ok: false, errors: [err instanceof Error ? err.message : String(err)] }, { status: 500 });
  }
}
