import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { breakingNews, newsFeed } from "@/lib/scout/newsfeed";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The News tab's live feed (polled every 30 seconds by the page). */
export async function GET(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    // ?symbols=ORCL,CRWV&since=ISO: the latest headlines on a card's stocks (cards poll it while open).
    const u = new URL(request.url);
    const syms = (u.searchParams.get("symbols") ?? "").toUpperCase().split(",").map((x) => x.trim()).filter((x) => /^[A-Z]{1,5}(\.[A-Z])?$/.test(x)).slice(0, 5);
    if (syms.length) {
      const { cardNews } = await import("@/lib/scout/card-news");
      return NextResponse.json({ ok: true, at: new Date().toISOString(), items: await cardNews(syms, u.searchParams.get("since"), new Date()) }, { headers: { "cache-control": "no-store" } });
    }
    // ?top=1: the running ticker's list (every page polls it): the News tab's top news, and nothing else.
    if (u.searchParams.get("top") === "1") {
      const { topNews } = await import("@/lib/scout/top-news");
      const top = await topNews(await newsFeed());
      return NextResponse.json({ ok: true, at: new Date().toISOString(), items: top.picks }, { headers: { "cache-control": "no-store" } });
    }
    // ?breaking=1: breaking stories of the last 3 hours (the ticker used this before it showed the top news).
    if (new URL(request.url).searchParams.get("breaking") === "1") return NextResponse.json({ ok: true, at: new Date().toISOString(), items: breakingNews(await newsFeed(), new Date()) }, { headers: { "cache-control": "no-store" } });
    return NextResponse.json({ ok: true, at: new Date().toISOString(), items: await newsFeed() }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ ok: false, errors: [err instanceof Error ? err.message : String(err)] }, { status: 500 });
  }
}
