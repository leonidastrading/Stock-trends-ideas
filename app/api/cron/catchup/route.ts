import { NextResponse } from "next/server";
import { checkCronSecret, cronAuthProblem } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Work the wait queue now, in this call's own 5 minutes, day or night (lib/scout/catchup.ts starts it: the
 * 5-minute schedule, Settings being saved, an upload with ideas in line). No new item starts after 3 minutes, so
 * the last one has time to finish. While work is still waiting and the day's AI budget has room, the next call
 * starts itself.
 */
export async function GET(request: Request) {
  if (!checkCronSecret(request.headers.get("authorization"))) {
    const why = cronAuthProblem(request.headers.get("authorization"));
    return NextResponse.json({ error: "unauthorized", reason: why.reason }, { status: 401 });
  }
  try {
    const { catchUp, catchUpState, kickCatchUp } = await import("@/lib/scout/catchup");
    const result = await catchUp(180_000);
    const { waiting, room } = await catchUpState();
    console.log(`catch-up now: ${result}${waiting ? ` (${waiting} waiting, budget ${room ? "has room" : "used"})` : ""}`);
    // Go on only after a pass that got something done: an item that keeps failing must not start call after call
    // (the 5-minute schedule tries it again), and another runner or a used budget ends it here.
    const more = /^[1-9]\d* caught up/.test(result) && (await kickCatchUp(new URL(request.url).origin)) > 0;
    return NextResponse.json({ status: "ok", result, waiting, more });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`catch-up now failed: ${msg}`);
    return NextResponse.json({ status: "error", error: msg }, { status: 500 });
  }
}
