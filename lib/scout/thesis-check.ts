/**
 * Did the thesis happen? (Vadim, 7 Dec 2026, from the Berkshire letters: the market is a voting machine in the short
 * run, so a right call can be down and a wrong one up.) Ninety days after a call's entry, the scout reads the news on
 * the stock since the entry and judges the card's facts, not its price: did the catalyst come, was the invalidation
 * met, was the thesis right. It is not shown the price, so the verdict does not just follow the result. It never
 * changes a card, a track or a score (table thesis_checks, append-only); the Scoreboard sets the verdicts beside the
 * returns, so "right but lost money" and "wrong but made money" can be counted.
 */
import { z } from "zod";
import type { MarketData } from "../alpaca";
import { query as q } from "../db";
import { addDays, toEt } from "../time";
import type { CallModel } from "./llm";

export const THESIS_CHECK_DAYS = 90;
/** The share of the day's AI cap (Settings) the thesis checks may use. */
export const THESIS_CHECK_SHARE = 0.1;
export const CHECKS_PER_RUN = 6;

export const THESIS_VERDICT_LABEL = { right: "thesis right", partly: "partly right", wrong: "thesis wrong", unclear: "unclear" } as const;
export type ThesisVerdict = keyof typeof THESIS_VERDICT_LABEL;

export const THESIS_CHECK_PROMPT = `You check whether a stock call's thesis came true, ninety days after it was made. You judge the facts, not the stock price: you are not given the price, and a thesis can be right while the stock fell, or wrong while it rose.

You get the card as it was written (its thesis, catalyst, invalidation and what had to go right) and the headlines and web results on the company from the entry to now. Use only them. Do not invent facts. When the material does not show whether something happened, say "unknown" rather than guess.

Reply with:
- catalyst_happened: "yes", "partly", "no" or "unknown": did the event the card named take place, in time?
- invalidation_met: "yes", "no" or "unknown": did what the card said would prove it wrong happen?
- verdict: "right" (the facts the thesis predicted happened), "partly" (some did), "wrong" (they did not, or the invalidation was met), or "unclear" (the material cannot tell).
- paragraph: 60 to 140 words, with dates, on what the card expected and what actually happened to the business or the event.
- evidence: up to three headlines that show it, with date and source.
This is a record, not advice.`;

export const THESIS_CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["catalyst_happened", "invalidation_met", "verdict", "paragraph", "evidence"],
  properties: {
    catalyst_happened: { type: "string", enum: ["yes", "partly", "no", "unknown"] },
    invalidation_met: { type: "string", enum: ["yes", "no", "unknown"] },
    verdict: { type: "string", enum: ["right", "partly", "wrong", "unclear"] },
    paragraph: { type: "string" },
    evidence: { type: "array", items: { type: "object", additionalProperties: false, required: ["date", "source", "headline"], properties: { date: { type: "string" }, source: { type: "string" }, headline: { type: "string" } } } },
  },
} as const;

const checkSchema = z.object({
  catalyst_happened: z.enum(["yes", "partly", "no", "unknown"]),
  invalidation_met: z.enum(["yes", "no", "unknown"]),
  verdict: z.enum(["right", "partly", "wrong", "unclear"]),
  paragraph: z.string().min(20).max(1600),
  evidence: z.array(z.object({ date: z.string(), source: z.string(), headline: z.string() })),
});
export type ThesisCheck = z.infer<typeof checkSchema>;

export function parseThesisCheck(text: string): ThesisCheck {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("thesis check reply is not valid JSON"); }
  const r = checkSchema.safeParse(raw);
  if (!r.success) throw new Error(`thesis check failed validation: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return { ...r.data, evidence: r.data.evidence.slice(0, 3) };
}

export interface CheckInputs {
  card: { id: number; createdAt: string; direction: string; primaryTicker: string; company: string; card: { title: string; thesis?: string; observation: string; catalyst: { what: string; date: string }; invalidation: string; must_go_right?: string[] } };
  entryDate: string;
  headlines: Array<{ ts: string; headline: string; source: string }>;
  web: Array<{ title: string; snippet: string; age: string }>;
}

/** Pure: what the check is shown. No prices. */
export function buildCheckPrompt(x: CheckInputs, today: string): string {
  const k = x.card.card;
  return [
    `Today: ${today}. Card #${x.card.id}, written ${toEt(new Date(x.card.createdAt)).date}, entered ${x.entryDate}: ${x.card.direction.toUpperCase()} ${x.card.primaryTicker} (${x.card.company}).`,
    `Title: ${k.title}`,
    k.thesis ? `Thesis: ${k.thesis}` : "",
    `What the card observed: ${k.observation}`,
    `Catalyst: ${k.catalyst.what} (date ${k.catalyst.date})`,
    `Invalidation: ${k.invalidation}`,
    k.must_go_right?.length ? `What had to go right: ${k.must_go_right.join("; ")}` : "",
    "",
    `Headlines tagged ${x.card.primaryTicker} from the day before the entry to now (oldest first):`,
    ...(x.headlines.length ? x.headlines.map((h) => `- ${toEt(new Date(h.ts)).date} [${h.source}] ${h.headline}`) : ["- none found"]),
    ...(x.web.length ? ["", "Web results:", ...x.web.map((w) => `- ${w.title}${w.age ? ` (${w.age})` : ""}: ${w.snippet.slice(0, 300)}`)] : []),
  ].filter((s, i, a) => s !== "" || a[i - 1] !== "").join("\n");
}

export interface CheckDeps { data: MarketData | null; callModel: CallModel; now: Date; env: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }

/** Check the calls whose entry is 90 days old and that have no check yet, a few a run. */
export async function runThesisChecks(deps: CheckDeps, deadline = Date.now() + 240_000): Promise<string> {
  if (!deps.data) return "thesis checks: waiting for market data (Alpaca keys)";
  const store = await import("./store");
  const settings = await store.loadSettings();
  if (!settings.enabled) return "thesis checks: the scout is switched off";
  const today = toEt(deps.now).date;
  const due = await q(`SELECT e.card_id, e.entry_date::text AS entry_date FROM call_entries e
    WHERE e.entry_date <= $1::date AND NOT EXISTS (SELECT 1 FROM thesis_checks t WHERE t.card_id = e.card_id)
    ORDER BY e.entry_date, e.card_id LIMIT $2`, [addDays(today, -THESIS_CHECK_DAYS), CHECKS_PER_RUN * 2]);
  if (!due.length) {
    const next = (await q(`SELECT min(entry_date)::text AS d FROM call_entries e WHERE NOT EXISTS (SELECT 1 FROM thesis_checks t WHERE t.card_id = e.card_id)`))[0]?.d;
    return `thesis checks: none due${next ? ` (the next on ${addDays(String(next).slice(0, 10), THESIS_CHECK_DAYS)})` : ""}`;
  }
  const budget = Math.round(settings.dailyCapUsd * THESIS_CHECK_SHARE * 100) / 100;
  let written = 0, failed = 0, cost = 0, lastError = "";
  // An item that failed several times in a row rests a day instead of being sent again on every run.
  const { resting, noteFailure } = await import("./retry-guard");
  const rest = await resting("thesis_check");
  for (const r of due) {
    if (rest.has(String(r.card_id))) continue;
    if (written >= CHECKS_PER_RUN || Date.now() > deadline) break;
    if ((await store.spendOnPurpose(today, "thesis_check")) >= budget) return `thesis checks: ${written} written; today's budget for them ($${budget.toFixed(2)}) is used, the rest wait`;
    if ((await store.spendOn(today)).cost >= settings.dailyCapUsd) return `thesis checks: ${written} written; the daily AI cap is reached, the rest wait`;
    try {
      const c = await store.getCard(Number(r.card_id));
      if (!c) continue;
      const entryDate = String(r.entry_date).slice(0, 10);
      const company = c.card.tickers.find((t) => t.symbol === c.primaryTicker)?.company ?? c.primaryTicker;
      const news = await deps.data.getNews([c.primaryTicker], new Date(`${addDays(entryDate, -1)}T00:00:00Z`), deps.now, 80).catch(() => []);
      const { hasWebSearch, webSearch } = await import("../sources/websearch");
      const web = hasWebSearch(deps.env) ? await webSearch(`${company} ${c.primaryTicker} ${c.card.catalyst.what}`.slice(0, 180), deps.env, deps.fetchImpl, 5).catch(() => []) : [];
      const prompt = buildCheckPrompt({ card: { id: c.id, createdAt: c.createdAt, direction: c.direction, primaryTicker: c.primaryTicker, company, card: c.card }, entryDate, headlines: news.slice().sort((a, b) => a.ts.localeCompare(b.ts)).slice(-50).map((n) => ({ ts: n.ts, headline: n.headline, source: n.source })), web: web.map((w) => ({ title: w.title, snippet: w.snippet, age: w.age })) }, today);
      const reply = await deps.callModel({ model: settings.model, effort: "medium", user: prompt, purpose: "thesis_check" });
      await store.logLlmCall({ etDate: today, model: settings.model, purpose: "thesis_check", usage: reply.usage, costUsd: reply.costUsd, ok: true });
      const v = parseThesisCheck(reply.text);
      await q(`INSERT INTO thesis_checks (card_id, entry_date, catalyst_happened, invalidation_met, verdict, paragraph, evidence, input_text, model, cost_usd)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (card_id) DO NOTHING`,
      [c.id, entryDate, v.catalyst_happened, v.invalidation_met, v.verdict, v.paragraph, JSON.stringify(v.evidence), prompt, reply.modelServed ?? settings.model, reply.costUsd]);
      written++; cost += reply.costUsd ?? 0;
    } catch (e) {
      failed++; lastError = e instanceof Error ? e.message.slice(0, 160) : String(e);
      await noteFailure("thesis_check", String(r.card_id), e instanceof Error ? e.message : String(e));
    }
  }
  return `thesis checks: ${written} written${written ? ` ($${cost.toFixed(2)})` : ""}${failed ? `, ${failed} failed (${lastError})` : ""}`;
}
