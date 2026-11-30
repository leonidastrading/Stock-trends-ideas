import { NextResponse } from "next/server";
import { z } from "zod";
import { checkBasicAuth } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { fillProblem } from "@/lib/scout/fills";
import * as store from "@/lib/scout/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Live accounts and real fills, entered by hand. Nothing here places or changes an order: it only records what the
 * broker already did, so paper and real results can be compared. Fills can only go to a live account.
 */
const account = z.object({ action: z.literal("account"), name: z.string().trim().min(2).max(60), broker: z.string().trim().max(60).optional() });
const fill = z.object({
  action: z.literal("fill"), accountId: z.number().int(), cardId: z.number().int().nullable().optional(), symbol: z.string().trim().toUpperCase(),
  side: z.enum(["buy", "sell", "short", "cover"]), qty: z.number(), price: z.number(), fees: z.number().default(0),
  orderAt: z.string(), filledAt: z.string(), borrow: z.enum(["easy", "hard", "not_shortable"]).nullable().optional(), accountValue: z.number().positive().nullable().optional(), note: z.string().max(300).nullable().optional(),
});

export async function POST(request: Request) {
  if (!checkBasicAuth(request.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!hasDatabase()) return NextResponse.json({ ok: false, errors: ["database not connected"] }, { status: 503 });
  const body = await request.json().catch(() => null);
  const a = account.safeParse(body);
  if (a.success) {
    const id = await store.addLiveAccount(a.data.name, a.data.broker || null);
    return NextResponse.json({ ok: true, id });
  }
  const f = fill.safeParse(body);
  if (!f.success) return NextResponse.json({ ok: false, errors: f.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 422 });
  const d = f.data;
  const problem = fillProblem({ side: d.side, qty: d.qty, price: d.price, fees: d.fees, orderAt: d.orderAt, filledAt: d.filledAt, borrow: d.borrow ?? null, symbol: d.symbol });
  if (problem) return NextResponse.json({ ok: false, errors: [problem] }, { status: 422 });
  if (!(await store.liveAccounts()).some((x) => x.id === d.accountId)) return NextResponse.json({ ok: false, errors: ["no such live account (fills can only be recorded against a live account)"] }, { status: 422 });
  const id = await store.addFill({ accountId: d.accountId, cardId: d.cardId ?? null, symbol: d.symbol, side: d.side, qty: d.qty, price: d.price, fees: d.fees, orderAt: new Date(d.orderAt).toISOString(), filledAt: new Date(d.filledAt).toISOString(), borrow: d.borrow ?? null, accountValue: d.accountValue ?? null, note: d.note ?? null });
  return NextResponse.json({ ok: true, id });
}
