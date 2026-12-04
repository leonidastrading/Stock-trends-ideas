import { NextResponse } from "next/server";
import { z } from "zod";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import * as store from "@/lib/scout/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  enabled: z.boolean(),
  model: z.string().trim().min(1).max(60),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
  dailyCapUsd: z.number().min(0).max(1000),
  maxCandidatesPerScan: z.number().int().min(0).max(50),
  discoveryPerScan: z.number().int().min(0).max(10),
  emailDigest: z.boolean(),
  notifyPromoted: z.boolean().default(true),
  notifyStories: z.boolean().default(true),
  notifyReviews: z.boolean().default(true),
  autoApproveTerms: z.boolean().default(true),
  swingSize: z.number().min(100).max(100_000).default(2000),
  swingSpeculativeSize: z.number().min(100).max(100_000).default(1000),
  earningsCapUsd: z.number().min(0).max(100).default(1.5),
  rumorCheckCapUsd: z.number().min(0).max(100).default(0.5),
  invalidationCapUsd: z.number().min(0).max(100).default(0.5),
  themesCapUsd: z.number().min(0).max(100).default(1),
});

/** Changing the model or effort starts a new version; results are reported per version. Saving also restarts waiting research when the budget now has room. */
export async function POST(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ ok: false, errors: ["database not connected"] }, { status: 503 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 422 });
  await store.saveSettings(parsed.data);
  // Research that was waiting for budget starts at once when the new settings leave room for it (day or night).
  const resumed = await import("@/lib/scout/catchup").then(({ kickCatchUp }) => kickCatchUp(new URL(request.url).origin)).catch((err) => { console.error(`catch-up start failed: ${err instanceof Error ? err.message : String(err)}`); return 0; });
  if (resumed) console.log(`settings saved: catch-up started, ${resumed} waiting`);
  return NextResponse.json({ ok: true, resumed });
}
