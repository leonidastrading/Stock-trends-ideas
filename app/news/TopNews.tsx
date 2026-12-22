import CardChips from "@/components/CardChips";
import NewFlag, { SeenScope } from "@/components/NewFlag";
import Ticker from "@/components/Ticker";
import type { CardBrief } from "@/lib/scout/store";
import { BROAD_FUNDS, considered, storyStocks, type TopNews as Top } from "@/lib/scout/top-news";
import ResearchButton from "@/app/filings/ResearchButton";
import { ago, toEt } from "@/lib/time";

const clock = (iso: string) => {
  const d = new Date(iso);
  const t = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
  return toEt(d).date === toEt(new Date()).date ? `${t} ET` : `${d.toLocaleDateString("en-US", { weekday: "short", timeZone: "America/New_York" })} ${t} ET`;
};

/** A story is the same one when its headline is, whichever feed or copy it came from. */
const seenKey = (p: { headline: string }) => p.headline.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 120);

/** The top of the News tab: the ten most important stories of the last 24 hours. */
export default function TopNews({ top, cards, candidates = [] }: { top: Top; cards: CardBrief[]; candidates?: Array<{ createdAt: string; tickersHint: string[]; outcome: string; reason: string | null; cardId: number | null; term?: string }> }) {
  if (!top.picks.length) return null;
  // The scout's promoted cards (last 60 days) whose own stock is in the story: tagged on the headline, or named by the AI
  // as a stock the story bears on (a crypto rout: MSTR, COIN). Never via index funds like SPY or QQQ.
  const since = Date.now() - 60 * 86400_000;
  const cardsOn = (syms: string[]) => {
    const own = syms.filter((s) => !BROAD_FUNDS.has(s));
    return cards.filter((c) => c.status === "promoted" && Date.parse(c.createdAt) >= since && own.includes(c.primaryTicker));
  };
  return (
    <section className="card top-news">
      <h2>Top news · last 24 hours</h2>
      <p className="small muted">
        {top.by === "ai" ? `The ten stories that matter most today, picked by the AI from the day's strongest headlines (updated ${ago(top.at)}, every half hour).` : "The day's strongest stories by the News tab's ranking (the AI's pick appears within half an hour)."}
      </p>
      <SeenScope name="topnews" keys={top.picks.map(seenKey)}>
      <ol className="top-news-list">
        {top.picks.map((p) => (
          <li key={p.id}>
            <NewFlag k={seenKey(p)} /><a className="top-news-head" href={p.url} target="_blank" rel="noreferrer">{p.headline}</a>
            <div className="small">
              {p.why && <span className="secondary">{p.why}</span>}
              <span className="muted"> · {clock(p.at)} · {p.source}</span>
              {p.symbols.length > 0 && <> · {p.symbols.map((s, i) => <span key={s}>{i ? " " : ""}<Ticker symbol={s} /></span>)}</>}
            </div>
            {cardsOn([...p.symbols, ...(p.related ?? [])]).length > 0 && <div className="small top-news-cards"><span className="muted">Scout cards: </span><CardChips cards={cardsOn([...p.symbols, ...(p.related ?? [])])} max={3} /></div>}
            {(() => {
              // Research it, unless the scout already has a card on the story's stock since shortly before it broke, or read it and passed.
              const c = considered(p, cards, candidates);
              if (c?.kind === "card") return <div className="small muted">Scout already on it: <a href={`/cards/${c.cardId}`}>card #{c.cardId}</a> ({c.status.replace("_", " ")})</div>;
              if (c?.kind === "read") return <div className="small muted" title={c.reason}>Scout read it and made no card: {c.reason.slice(0, 140)}{c.reason.length > 140 ? "…" : ""}</div>;
              const own = storyStocks(p);
              return <div className="small"><ResearchButton from={{ label: "Top news", url: p.url || "/news" }} origin={{ outlet: p.source, author: null, url: p.url || null, publishedAt: p.at }} term={p.headline.replace(/[\u200b-\u200d\u2060\ufeff]/g, "")} ticker={own.length && own.length <= 3 ? own[0] : null} observation={`Top news (${p.source}), ${p.at.slice(0, 16).replace("T", " ")} UTC: ${p.headline}.${p.why ? ` Why it matters: ${p.why}` : ""}${own.length ? ` Tickers tagged: ${own.join(", ")}.` : ""} Link: ${p.url}`} /></div>;
            })()}
          </li>
        ))}
      </ol>
      </SeenScope>
    </section>
  );
}
