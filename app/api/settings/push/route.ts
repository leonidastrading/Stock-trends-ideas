import { NextResponse } from "next/server";
import { z } from "zod";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { pushConfigured, sendPush } from "@/lib/notify";
import { PUSH_CATEGORIES, PUSH_IDS } from "@/lib/push-categories";
import { loadPushPrefs, savePushPrefs } from "@/lib/scout/push-prefs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ off: z.array(z.enum(PUSH_IDS as [string, ...string[]])).max(PUSH_IDS.length), test: z.boolean().optional() });

/** Phone alerts (ntfy): which kinds are switched off. POST { off: [...] } saves; with test: true, also sends a test push. */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ error: "database not connected" }, { status: 503 });
  return NextResponse.json({ ...(await loadPushPrefs()), configured: pushConfigured() });
}

export async function POST(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ ok: false, errors: ["database not connected"] }, { status: 503 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 422 });
  const off = parsed.data.off as typeof PUSH_IDS;
  await savePushPrefs({ off });
  if (parsed.data.test) {
    if (!pushConfigured()) return NextResponse.json({ ok: true, tested: false, note: "Saved. No test sent: NTFY_TOPIC is not set." });
    const on = PUSH_CATEGORIES.filter((c) => !off.includes(c.id)).map((c) => c.label);
    try {
      await sendPush({ title: "Trend scout: phone alerts saved", message: on.length ? `On: ${on.join(", ")}.` : "Every kind of alert is switched off.", tags: ["bell"], click: process.env.DASHBOARD_URL });
    } catch (e) {
      return NextResponse.json({ ok: true, tested: false, note: `Saved, but the test push failed: ${e instanceof Error ? e.message : String(e)}` });
    }
    return NextResponse.json({ ok: true, tested: true });
  }
  return NextResponse.json({ ok: true });
}
