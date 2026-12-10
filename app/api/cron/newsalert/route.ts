import { after, NextResponse } from "next/server";
import { quietReply } from "@/lib/quiet-hours";
import { checkCronSecret, cronAuthProblem } from "@/lib/auth";
import { marketDataFromEnv } from "@/lib/alpaca";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Phone alerts for breaking news on your stocks: halts, SEC filings, press releases and event headlines on any stock
 * with a recent card or on the watch-list. Meant for cron-job.org every minute (bearer CRON_SECRET); cheap, no AI.
 */
export async function GET(request: Request) {
  if (!checkCronSecret(request.headers.get("authorization"))) {
    const why = cronAuthProblem(request.headers.get("authorization"));
    console.warn(`cron auth refused ${new URL(request.url).pathname}: ${why.detail}`);
    return NextResponse.json({ error: "unauthorized", reason: why.reason }, { status: 401 });
  }
  // Quiet hours: nothing from midnight to 6 AM ET, hourly on weekends, so the database can sleep (lib/quiet-hours.ts).
  const resting = quietReply(request, "minute");
  if (resting) return NextResponse.json(resting);
  // Cards a coding session asked to read are written to the log once (config/card-peek.ts) (not in quiet hours: its check reads the database); nothing when none are asked for.
  after(() => import("@/lib/scout/card-peek").then(({ runCardPeek }) => runCardPeek(new URL(request.url).origin)).catch((e) => console.warn(`card peek failed: ${e instanceof Error ? e.message : e}`)));
  // One-off: live entries taken in the 10 Dec late-open window are cleared at once (tracking.ts LATE_OPEN); the lock makes it run once.
  after(async () => { const store = await import("@/lib/scout/store"); if (await store.tryLock("once:late-open-fix:2026-12-10", 60 * 24 * 30).catch(() => false)) await import("@/lib/scout/tracking").then(({ fixLateOpenEntries }) => fixLateOpenEntries()); });
  // The work runs after the reply: cron-job.org gives up after 30 seconds, and the inbox re-send alone may take 20.
  after(() => (async () => {
    // Inbox ideas that were read but never researched go to research (at most every 5 minutes; the stories job's own inbox check only runs when it has time left).
    await (async () => {
      const store = await import("@/lib/scout/store");
      if (!(await store.tryLock("lock:inbox-resend", 5))) return;
      const [{ resendMissed }, { sendToImport }] = await Promise.all([import("@/lib/scout/inbox-ideas"), import("@/lib/scout/inbox")]);
      const line = await resendMissed(sendToImport(process.env), Date.now() + 20_000);
      if (line) console.log(line);
    })().catch((e) => console.warn(`inbox re-send failed: ${e instanceof Error ? e.message : e}`));
    // The catch-up queue is worked by the stories job (every 5 minutes, 2.5-minute budget): a research call can outlast
    // this job's 60 seconds, which timed it out.
    const { runNewsAlerts } = await import("@/lib/scout/news-alerts");
    const data = marketDataFromEnv(), now = new Date();
    await runNewsAlerts({ data, now });
    // The press-release desk rides on the same minute (logging only in its windows; no AI).
    const pr = await import("@/lib/scout/pr-desk").then(({ runPrDesk }) => runPrDesk({ data, now })).catch((e) => `pr desk failed: ${e instanceof Error ? e.message.slice(0, 120) : e}`);
    // One line when the desk logged or filled something, so a coding session can see it working.
    if (typeof pr === "string" && !/^pr desk: (0 logged, 0 outcomes|another pass|no market data)/.test(pr)) console.log(pr);
  })().catch((err) => console.error(`newsalert failed: ${err instanceof Error ? err.message : String(err)}`)));
  return NextResponse.json({ status: "started" }, { status: 202 });
}
