/**
 * One-off log peek (temporary): what each inbox bot's files became, so the cost of a source can be set against what
 * the scout got from it. One log line per bot with the whole funnel, the paper results and the never-exit record,
 * then the AI spend that reading and researching inbox ideas cost. Reads only; removed once read.
 */
import { query as q } from "../db";
import { funnel } from "./inbox-report";
import { loadInboxResults } from "./inbox-results-load";

const r1 = (x: number | null) => (x === null ? "n/a" : String(Math.round(x * 10) / 10));

export async function inboxPeek(): Promise<string> {
  const { ideas, raw, results } = await loadInboxResults();
  const rows = funnel(ideas, results, (i) => [i.bot]);
  const all = funnel(ideas, results, () => ["ALL INBOX"])[0];
  for (const f of [...(all ? [all] : []), ...rows]) {
    const mine = raw.filter((x, k) => f.key === "ALL INBOX" || ideas[k].bot === f.key);
    const files = new Map<string, number>();
    for (const x of mine) files.set(`${x.file_path}@${x.file_sha ?? ""}`, Number(x.file_bytes ?? 0));
    const dates = mine.map((x) => String(x.file_name ?? "").slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    // The never-exit record, one row per distinct card (open and closed alike).
    const cards = new Map<number, { held: number | null; worst: number | null; best: number | null }>();
    for (const x of mine) if (x.card_id !== null && x.card_id !== undefined && x.never_exit_held_pct !== null && x.never_exit_held_pct !== undefined) cards.set(Number(x.card_id), { held: Number(x.never_exit_held_pct), worst: x.never_exit_max_loss_pct === null ? null : Number(x.never_exit_max_loss_pct), best: x.never_exit_max_gain_pct === null ? null : Number(x.never_exit_max_gain_pct) });
    const held = [...cards.values()].map((c) => c.held!).filter((v) => Number.isFinite(v));
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const med = (xs: number[]) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
    console.log(`inbox peek | ${f.key} | files ${files.size}, ${Math.round([...files.values()].reduce((a, b) => a + b, 0) / 1024)} KB, ${dates[0] ?? "?"} to ${dates.at(-1) ?? "?"} | ideas ${f.ideas}, merged ${f.merged}, researched ${f.researched}, rejected ${f.rejected}, errors ${f.errors}, queued ${f.queued} | cards ${f.cards}: promoted ${f.promoted}, late ${f.late}, held back ${f.held} | priced ${f.tracked}, closed ${f.closed}, wins ${f.wins}, mean vs SPY ${f.meanExcess === null ? "n/a" : r1(f.meanExcess * 100)}%, median ${f.medianExcess === null ? "n/a" : r1(f.medianExcess * 100)}%, banked ${f.banked} pts, in play ${f.inPlay} pts | never-exit: ${held.length} cards, avg ${r1(avg(held))}%, median ${r1(med(held))}%, up ${held.filter((v) => v > 0).length}, worst-point avg ${r1(avg([...cards.values()].flatMap((c) => (c.worst === null ? [] : [c.worst]))))}%, fell 10%+ ${[...cards.values()].filter((c) => c.worst !== null && c.worst <= -10).length}, best-point avg ${r1(avg([...cards.values()].flatMap((c) => (c.best === null ? [] : [c.best]))))}%`);
  }
  // Every card (all desks), for comparison.
  const base = (await q(`SELECT count(*)::int AS n, avg(held_pct) AS a, percentile_cont(0.5) WITHIN GROUP (ORDER BY held_pct) AS m, count(*) FILTER (WHERE held_pct > 0)::int AS up, count(*) FILTER (WHERE max_loss_pct <= -10)::int AS big FROM call_excursions WHERE held_pct IS NOT NULL`))[0];
  console.log(`inbox peek | ALL CARDS (every desk) | never-exit: ${base?.n} cards, avg ${r1(base?.a === null ? null : Number(base?.a))}%, median ${r1(base?.m === null ? null : Number(base?.m))}%, up ${base?.up}, fell 10%+ ${base?.big}`);
  const spend = await q(`SELECT purpose, count(*)::int AS calls, round(sum(cost_usd)::numeric, 2) AS cost, round(avg(cost_usd)::numeric, 4) AS each FROM llm_calls WHERE et_date >= current_date - 30 AND purpose IN ('inbox', 'research', 'inbox_digest', 'themes') GROUP BY purpose ORDER BY sum(cost_usd) DESC NULLS LAST`);
  console.log(`inbox peek | AI spend, last 30 days | ${spend.map((s) => `${s.purpose}: ${s.calls} calls, $${s.cost} ($${s.each} each)`).join("; ")}`);
  // Research calls by where the idea came from (candidates' origin and source label), to split the research spend.
  const byOrigin = await q(`SELECT coalesce(source_label, CASE WHEN term LIKE 'story:%' THEN 'story desk' ELSE origin END) AS src, count(*)::int AS n, count(*) FILTER (WHERE outcome = 'card')::int AS cards FROM candidates WHERE created_at >= now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC LIMIT 25`);
  console.log(`inbox peek | researched ideas by source, last 30 days | ${byOrigin.map((s) => `${s.src}: ${s.n} (${s.cards} cards)`).join("; ")}`);
  return `inbox peek: ${rows.length} bots printed`;
}
