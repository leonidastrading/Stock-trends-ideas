import { Suspense } from "react";
import { headers } from "next/headers";
import { after } from "next/server";
import SetupNotice from "@/components/SetupNotice";
import { hasDatabase } from "@/lib/db";
import { feedInMemory, newsFeed, type FeedItem } from "@/lib/scout/newsfeed";
import * as store from "@/lib/scout/store";
import { topNews, type TopNews as Top } from "@/lib/scout/top-news";
import NewsFeed from "./NewsFeed";
import TopNews from "./TopNews";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The live list: arrives when the feed is built, so the top stories above it never wait for it. */
async function Feed({ items }: { items: Promise<FeedItem[]> }) {
  return <NewsFeed initial={await items} />;
}

export default async function NewsPage() {
  const host = (await headers()).get("host");
  if (!hasDatabase()) return <SetupNotice />;
  // The feed is built from about ten outside sources. One this server built in the last two minutes is shown at once
  // and rebuilt after the reply (the list polls for new items anyway); otherwise it is built once, while the rest renders.
  const warm = feedInMemory(120_000);
  if (warm) after(() => newsFeed().catch(() => undefined));
  const feed = warm ? Promise.resolve(warm) : newsFeed().catch(() => [] as FeedItem[]);
  const [top, cards, candidates] = await Promise.all([
    // The AI's pick is one read; the feed is waited for only when there is no fresh pick.
    topNews(() => feed).catch((): Top => ({ at: new Date().toISOString(), by: "rules", picks: [] })),
    store.cardBriefsSince(180).catch(() => [] as store.CardBrief[]),
    store.candidateBriefsSince(3).catch(() => [] as store.CandidateBrief[]),
  ]);
  // No fresh AI pick (the cron rests 8 PM to 6 AM ET): this visit starts one, at most every half hour.
  if (top.by === "rules" && host) after(() => import("@/lib/scout/jobs").then(({ startJob }) => startJob(`https://${host}`, "/api/cron/job/topnews", "lock:job:topnews", 30)).catch(() => undefined));
  return (
    <>
      <h1>News</h1>
      <TopNews top={top} cards={cards} candidates={candidates} />
      <Suspense fallback={<section className="card"><p className="small muted">Loading the live feed…</p><div className="skeleton" style={{ height: 220 }} /></section>}>
        <Feed items={feed} />
      </Suspense>
    </>
  );
}
