import { zipSync, strToU8 } from "fflate";
import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { GROUPS, zipName } from "@/lib/downloads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Left out of the zip: it reads the SEC live and takes minutes (download it on its own from the page). */
const SLOW = new Set(["/api/export/sec-facts"]);


/**
 * Every download on the Downloads page in one zip. Each file is fetched from its own export route (in parallel, each
 * in its own time limit, with the caller's login passed on), and README.txt lists what is in the zip and anything that
 * could not be included.
 */
export async function GET(request: Request) {
  const auth = request.headers.get("authorization");
  if (!checkBasicAuth(auth)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const origin = new URL(request.url).origin;
  const taken = new Set<string>();
  const jobs = GROUPS.flatMap((g) => g.items.filter(([href]) => !SLOW.has(href.split("?")[0])).map(([href, label, about]) => ({ href, label, about, name: zipName(g.title, label, href, taken) })));
  const got = await Promise.all(jobs.map(async (j) => {
    try {
      const r = await fetch(`${origin}${j.href}`, { headers: auth ? { authorization: auth } : {}, signal: AbortSignal.timeout(280_000) });
      if (!r.ok) return { ...j, bytes: null, problem: `HTTP ${r.status}` };
      return { ...j, bytes: new Uint8Array(await r.arrayBuffer()), problem: null };
    } catch (e) {
      return { ...j, bytes: null, problem: e instanceof Error ? e.message.slice(0, 120) : String(e) };
    }
  }));
  const stamp = new Date().toISOString();
  const readme = [
    `Trend Scout: every download, gathered ${stamp}. Paper only; not investment advice.`,
    "CSV files open in Excel, Google Sheets or Numbers; .jsonl files hold one JSON object per line (for reading by an AI).",
    "",
    ...got.map((f) => `${f.bytes ? f.name : `MISSING ${f.name} (${f.problem})`}\n    ${f.label}: ${f.about}`),
    "",
    `Not included: ${[...SLOW].join(", ")} (it reads the SEC live and takes minutes; download it from the Downloads page).`,
  ].join("\n");
  const files: Record<string, Uint8Array> = { "README.txt": strToU8(readme) };
  for (const f of got) if (f.bytes) files[f.name] = f.bytes;
  const zip = zipSync(files, { level: 6 });
  return new NextResponse(Buffer.from(zip), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="trend-scout-downloads-${stamp.slice(0, 10)}.zip"` } });
}
