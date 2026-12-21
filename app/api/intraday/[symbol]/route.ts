import { NextResponse } from "next/server";
import { checkBasicAuth } from "@/lib/auth";
import { marketDataFromEnv } from "@/lib/alpaca";
import { fiveMinute } from "@/lib/scout/market-call";
import { etToIso, toEt } from "@/lib/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One day's 5-minute bars, 4 AM to 8 PM ET, for the intraday chart. Today: IEX (live, thin volume); a past day: the
 * whole market (its minute bars are free once 15 minutes old).
 */
export async function GET(request: Request, ctx: { params: Promise<{ symbol: string }> }) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const sym = decodeURIComponent((await ctx.params).symbol).toUpperCase();
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(sym)) return NextResponse.json({ error: "bad symbol" }, { status: 422 });
  const today = toEt(new Date()).date;
  const date = new URL(request.url).searchParams.get("date") ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "bad date" }, { status: 422 });
  const data = marketDataFromEnv();
  if (!data?.getMinuteBars) return NextResponse.json({ error: "market data not configured" }, { status: 503 });
  const feed = date === today ? "iex" : "sip";
  const end = date === today ? new Date() : new Date(etToIso(date, "20:00"));
  const mins = await data.getMinuteBars(sym, new Date(etToIso(date, "04:00")), end, feed).catch(() => []);
  const bars = fiveMinute(mins.filter((b) => b.c > 0)).map((b) => [Math.floor(Date.parse(b.t) / 1000), b.o, b.h, b.l, b.c, b.v] as const);
  return NextResponse.json({ symbol: sym, date, feed, bars }, { headers: { "cache-control": "no-store" } });
}
