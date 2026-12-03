import CardCollapse, { CollapseAll } from "@/components/CardCollapse";
import Readthrough from "@/components/Readthrough";
import ResearchButton from "@/components/ResearchButton";
import SetupNotice from "@/components/SetupNotice";
import Ticker from "@/components/Ticker";
import StockChart from "@/components/StockChart";
import { tvSymbol } from "@/config/links";
import { marketDataFromEnv } from "@/lib/alpaca";
import { hasDatabase } from "@/lib/db";
import { dotDetails, dotsResearch, dotsRuns, type Crowd, type DotIdea, type DotResearch, type DotsRun } from "@/lib/scout/dots";
import * as store from "@/lib/scout/store";
import { fmtEtAgo } from "@/lib/time";
import CardChips from "@/components/CardChips";
import Pager, { paginate } from "@/components/Pager";
import DotsRefresh from "./DotsRefresh";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const pct = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}%`);
const CROWD: Record<Crowd["verdict"], { label: string; cls: string; tip: string }> = {
  early: { label: "early", cls: "ok", tip: "Little move and little news on the stock: the crowd has not connected this yet" },
  moving: { label: "starting to move", cls: "late", tip: "Either a big move or a lot of news on the stock already" },
  crowded: { label: "crowded", cls: "error", tip: "Big move and lots of news: the crowd is already there" },
  unknown: { label: "not measured", cls: "", tip: "No price or news data" },
};

/** Pure: the idea's move since it was published, direction-adjusted, on its main ticker. */
function since(t: DotIdea, now: Record<string, number>): number | null {
  const s = t.tickers[0];
  const from = t.prices?.[s], to = now[s];
  return from && to ? Math.round((t.direction === "long" ? 1 : -1) * (to / from - 1) * 1000) / 10 : null;
}


/** Dots: trade ideas from changes in what people and businesses are doing, followed to the companies nobody has connected yet. */
const PAGE_SIZE = 20;

export default async function DotsPage({ searchParams }: { searchParams: Promise<{ run?: string; p?: string }> }) {
  if (!hasDatabase()) return <SetupNotice />;
  const runs = await dotsRuns(30).catch(() => [] as DotsRun[]);
  // What the Dots desk's own research made of each idea (card, rejected with the reason, or waiting).
  const researched = await dotsResearch(runs.map((r) => r.id)).catch(() => new Map<string, DotResearch>());
  const outcomeOf = (runId: number, i: number) => {
    const x = researched.get(`${runId}:${i}`);
    if (!x) return null;
    return x.cardId ? <span>Researched by the scout: <a href={`/cards/${x.cardId}`}>card #{x.cardId}</a> ({x.outcome.replace(/^card: /, "").replace("_", " ")})</span>
      : <span className="muted">Researched by the scout: {x.outcome === "researching" ? "in progress" : x.outcome}{x.reason ? ` (${x.reason})` : ""}</span>;
  };
  // The run shown in full: the one asked for (?run=ID), else the latest.
  const sp = await searchParams;
  const wanted = Number(sp.run);
  const latest = runs.find((r) => r.id === wanted) ?? runs[0];
  const isNewest = latest?.id === runs[0]?.id;
  const info = latest ? await store.symbolInfo([...new Set(latest.ideas.map((t) => t.tickers[0]))]).catch(() => new Map<string, store.SymbolInfo>()) : new Map<string, store.SymbolInfo>();
  const syms = [...new Set(runs.flatMap((r) => r.ideas.map((t) => t.tickers[0])))];
  const snaps = syms.length ? await (marketDataFromEnv()?.getSnapshots?.(syms) ?? Promise.resolve({})).catch(() => ({})) : {};
  const now = Object.fromEntries(Object.entries(snaps as Record<string, { price: number }>).map(([s, v]) => [s, v.price]));
  const briefs = await store.cardBriefsSince(120).catch(() => [] as store.CardBrief[]);
  // Every card on any of an idea's stocks.
  const cardsFor = (t: DotIdea) => briefs.filter((c) => t.tickers.some((x) => c.primaryTicker === x || c.tickers.includes(x)));
  // Every idea from every run, newest first, a page at a time.
  const all = runs.flatMap((r) => r.ideas.map((t, i) => ({ r, t, i })));
  const page = paginate(all, Number(sp.p ?? 1), PAGE_SIZE);

  return (
    <>
      <h1>Dots</h1>
      <p className="small secondary">Trade ideas nobody has connected yet. Each weekday at about 9:05 AM ET, just before the open, the scout scans for what is changing: about 40 news searches across ten lenses (what people buy and fear, supply chains, rules and policy, weather, health, technology, security and outages, labour, geopolitics, culture), world and wire news, what Americans are searching for, what people are suddenly reading on Wikipedia, what they bet on at Polymarket, the Hacker News front page, and the scout&apos;s own rumors and stories. It picks the real changes, writes its own follow-up searches to dig into each, then follows each change to the listed companies it helps or hurts: fear of a cyber or nuclear attack → households buy backup generators → Generac. The opposite of Themes, which shows what the crowd already agrees on. Each stock is checked for how late it is: <span className="tag ok">early</span> means little move and little news so far. These are leads, not evidence, so the scout then researches every idea itself, with the same checks as any other card: those that pass become cards before the open and are scored as <b>Scout · Dots desk</b>; the rest say why not. &quot;Research it&quot; (on ideas from before the desk started) sends one to research as yours.</p>
      <div className="toolbar">
        <DotsRefresh />
        {latest && <span className="small muted">Last read {fmtEtAgo(latest.createdAt)} from {latest.headlines} lines and headlines{latest.costUsd !== null ? ` · $${latest.costUsd.toFixed(2)}` : ""}</span>}
      </div>
      {latest && !isNewest && <p className="small warn">Showing the ideas posted {fmtEtAgo(latest.createdAt)}. <a href="/dots">Back to the latest</a> · <a href="#all-ideas">all ideas</a>.</p>}
      {latest && latest.ideas.length > 0 && <p className="small muted">{isNewest ? "Latest ideas" : "Ideas"}, posted {fmtEtAgo(latest.createdAt)}. <a href="#all-ideas">All {all.length} ideas</a>.</p>}
      {latest && latest.changes.length > 0 && (
        <details className="card section">
          <summary><b>What the scout saw changing{isNewest ? " this week" : ` (run of ${latest.etDate})`}</b> <span className="small muted">{latest.changes.length} changes, the searches it ran to dig in, and what it read</span></summary>
          <ol className="small">{latest.changes.map((c, i) => <li key={i}>{c.lens ? <span className="tag">{c.lens}</span> : null} {c.change} {c.searches.length ? <span className="muted">· searched: {c.searches.map((x) => `“${x}”`).join(", ")}</span> : null}</li>)}</ol>
          <div className="small muted">Read: {Object.entries(latest.sources).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(" · ")}</div>
        </details>
      )}
      {!latest && <p className="small muted">No ideas yet. The first reading runs on the next weekday morning (from 8 AM ET), or press Refresh now.</p>}
      {latest && latest.ideas.length === 0 && <p className="small muted">The last reading found no chain worth showing.</p>}
      {latest && latest.ideas.length > 0 && <div className="toolbar"><CollapseAll /></div>}
      {latest?.ideas.map((t, i) => {
        const main = t.tickers[0];
        const s = since(t, now);
        const cards = cardsFor(t);
        return (
          <CardCollapse key={i} id={latest.id * 10 + i} prefix="dot" className="theme">
            <div>
              <div className="theme-head">
                <span className="theme-rank">#{i + 1}</span>
                <span className={`theme-dir ${t.direction === "long" ? "pos" : "neg"}`}>{t.direction === "long" ? "▲ LONG" : "▼ SHORT"}</span>
                {t.tickers.map((x) => <Ticker key={x} symbol={x} className="theme-ticker" />)}
                <span className="tag">confidence {t.confidence}</span>
                {t.crowd?.[main] && <span className={`tag ${CROWD[t.crowd[main].verdict].cls}`} title={CROWD[t.crowd[main].verdict].tip}>{CROWD[t.crowd[main].verdict].label}</span>}
                {s !== null && <span className={`tag ${s >= 0 ? "ok" : "error"}`} title="Direction-adjusted move of the main ticker since published">{pct(s)} since {latest.etDate.slice(5)}</span>}
                <span className="small muted">posted {fmtEtAgo(latest.createdAt)}</span>
              </div>
              <h3 className="theme-title">{t.title}</h3>
              <div className={`card-thesis card-thesis-${t.direction}`}><span className="card-thesis-label">{t.direction === "long" ? "▲" : "▼"} Thesis</span> {t.one_line || `${t.direction === "long" ? "Long" : "Short"} ${t.tickers.join(", ")}: ${t.title}.`}</div>
            </div>
            <div className="dot-chain">{t.chain.map((c, k) => <span key={k}>{k ? <span className="dot-arrow"> → </span> : null}{c}</span>)}</div>
            <div className="small"><b>Why the market may not have it:</b> {t.why_not_obvious}</div>
            {t.crowd && <div className="small muted">How late: {t.tickers.map((x) => { const c = t.crowd?.[x]; return c ? `${x} ${pct(c.move1m)} in 1 month, ${pct(c.move3m)} in 3, ${c.news30d ?? "?"} news stories in 30 days` : x; }).join(" · ")}</div>}
            {t.evidence.length > 0 && <ul className="small theme-quotes">{t.evidence.map((h, k) => <li key={k}>{h.url ? <a href={h.url} target="_blank" rel="noreferrer">{h.headline}</a> : h.headline} <span className="muted">— {h.source}, {h.at.slice(0, 10)}</span></li>)}</ul>}
            <div className="small"><b>Would confirm it:</b> {t.confirm_with}</div>
            <div className="small" style={{ marginTop: 4 }}><b>What would break it:</b> {t.breaks_it}</div>
            <div className="small muted" style={{ marginTop: 4 }}>Horizon about {t.horizon_days} days.</div>
            <div style={{ marginTop: 10 }}><StockChart symbol={main} tvSymbol={tvSymbol(main, info.get(main)?.exchange)} height={480} entry={{ date: latest.etDate, price: t.prices?.[main] ?? null, direction: t.direction, label: "idea published" }} /></div>
            <div className="small rumor-actions" style={{ marginTop: 8 }}>
              {cards.length ? <span>Scout cards on {t.tickers.join(", ")}: <CardChips cards={cards} max={50} /></span> : <span className="muted">No scout cards on {t.tickers.join(", ")} yet.</span>}
              {outcomeOf(latest.id, i) ?? <ResearchButton from={{ label: "Dots", url: `/dots?run=${latest.id}#dot-${latest.id * 10 + i}` }} symbol={main} term={`dots: ${t.title}`.slice(0, 80)} observation={dotDetails(t, latest.etDate)} kind={null} />}
            </div>
          </CardCollapse>
        );
      })}

      <Readthrough />

      {all.length > 0 && (
        <section className="card section" id="all-ideas">
          <h2>All ideas</h2>
          <p className="small muted">Every idea the scout has posted, newest first. Tap one to see it in full, with the chain, the headlines and a chart.</p>
          <Pager params={{ run: sp.run }} name="p" page={page.page} pages={page.pages} total={page.total} label="ideas" hash="#all-ideas" />
          <div className="table-wrap"><table>
            <thead><tr><th>Posted</th><th>Idea</th><th>Main ticker</th><th>How late then</th><th className="num">Since</th><th>Cards</th></tr></thead>
            <tbody>{page.items.map(({ r, t, i }) => {
              const s = since(t, now);
              const c = t.crowd?.[t.tickers[0]];
              const cards = cardsFor(t);
              return <tr key={`${r.id}-${i}`} className={r.id === latest?.id ? "row-current" : ""}><td className="small" style={{ whiteSpace: "nowrap" }}>{fmtEtAgo(r.createdAt)}</td><td className="small"><a href={`/dots?run=${r.id}#dot-${r.id * 10 + i}`}>{t.title}</a></td><td className="small" style={{ whiteSpace: "nowrap" }}><span className={t.direction === "long" ? "pos" : "neg"}>{t.direction === "long" ? "▲" : "▼"}</span> {t.tickers.map((x, k) => <span key={x}>{k ? " " : ""}<Ticker symbol={x} /></span>)}</td><td className="small">{c ? CROWD[c.verdict].label : "—"}</td><td className={`num ${s === null ? "" : s >= 0 ? "pos" : "neg"}`}>{pct(s)}</td><td className="small">{cards.length ? <CardChips cards={cards} max={4} /> : <span className="muted">—</span>}</td></tr>;
            })}</tbody>
          </table></div>
          <Pager params={{ run: sp.run }} name="p" page={page.page} pages={page.pages} total={page.total} label="ideas" hash="#all-ideas" />
        </section>
      )}
    </>
  );
}
