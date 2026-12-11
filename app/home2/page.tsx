import { Suspense } from "react";
import Direction from "@/components/Direction";
import MovableBlocks from "@/components/MovableBlocks";
import PerDayBars from "@/components/PerDayBars";
import SectionLoading from "@/components/SectionLoading";
import SetupNotice from "@/components/SetupNotice";
import Ticker from "@/components/Ticker";
import TickerSearch from "@/components/TickerSearch";
import { marketDataFromEnv } from "@/lib/alpaca";
import { hasDatabase } from "@/lib/db";
import { breadthPanel, panel } from "@/lib/market/panels";
import { botOf } from "@/lib/scout/card-files";
import { PANEL_AGE_MIN } from "@/lib/scout/dashboard-warm";
import { newsFeed } from "@/lib/scout/newsfeed";
import { perDay } from "@/lib/scout/per-day";
import { notStock, stSnapshots, type StSnapshot } from "@/lib/scout/st-trending";
import * as store from "@/lib/scout/store";
import { topNews, type TopNews } from "@/lib/scout/top-news";
import { addDays, ago, fmtEtAgo, toEt } from "@/lib/time";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DAYS = 30;
const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** The last 30 New York days, oldest first. */
const window30 = () => { const today = toEt(new Date()).date; return { from: addDays(today, 1 - DAYS), today }; };
const Empty = ({ children }: { children: React.ReactNode }) => <section className="card small muted">{children}</section>;

async function Spend() {
  const { from, today } = window30();
  const spend = await store.spendByDay(DAYS).catch(() => []);
  const days = perDay([], from, today).map((d) => ({ date: d.date, n: spend.find((x) => x.date === d.date)?.cost ?? 0 }));
  return <PerDayBars money title="AI spend per day, last 30 days" days={days} />;
}

async function CardsWritten() {
  const { from, today } = window30();
  const cards = await store.cardBriefsSince(DAYS).catch(() => [] as store.CardBrief[]);
  return <PerDayBars title="Cards written per day, last 30 days" unit="card" days={perDay(cards.map((c) => toEt(new Date(c.createdAt)).date), from, today)} />;
}

async function Breadth() {
  const now = new Date();
  const [live, close] = await Promise.all([
    import("@/lib/scout/price-watch").then(({ liveBreadth }) => liveBreadth(marketDataFromEnv())).catch(() => null),
    panel("breadth", PANEL_AGE_MIN.breadth, () => breadthPanel(now)).then((p) => p.data).catch(() => null),
  ]);
  const adv = live?.advancing ?? close?.advancing ?? 0, dec = live?.declining ?? close?.declining ?? 0;
  if (!live && !close) return <Empty>Advancers and decliners are not loaded yet.</Empty>;
  const share = (adv / Math.max(adv + dec, 1)) * 100;
  return (
    <section className="card">
      <div className="statbar-labels small"><span>Advancing <b>{Math.round(share)}%</b> ({adv})</span><span>Declining <b>{Math.round(100 - share)}%</b> ({dec})</span></div>
      <div className="statbar-track split" style={{ height: 10, borderRadius: 5 }}><span style={{ width: `${share}%` }} /></div>
      <p className="small muted" style={{ margin: "8px 0 0" }}>
        {live ? `Live: the scout's ${live.advancing + live.declining + live.unchanged} large and mid caps that have traded today, against yesterday's close, as of ${fmtEtAgo(live.at)}.` : `At the close on ${fmtDay(close!.asOf)}: the scout's ${close!.stocks} large and mid caps.`} Not the whole market.
        {close ? ` New highs ${close.highs}, new lows ${close.lows} at the last close.` : ""}
      </p>
    </section>
  );
}

async function News() {
  // The AI's pick is one cached read; the live feed (about ten outside sources) is built only when there is no fresh pick.
  const top = await topNews(() => newsFeed().catch(() => [])).catch((): TopNews => ({ at: new Date().toISOString(), by: "rules", picks: [] }));
  if (!top.picks.length) return <Empty>No top stories yet. The full feed is on <a href="/news">News</a>.</Empty>;
  return (
    <section className="card top-news">
      <p className="small muted" style={{ margin: 0 }}>{top.by === "ai" ? `Picked by the AI from the day's strongest headlines, updated ${ago(top.at)}.` : "The day's strongest stories by the News tab's ranking."} All ten are on <a href="/news">News</a>.</p>
      <ol className="top-news-list">
        {top.picks.slice(0, 5).map((p) => (
          <li key={p.id}>
            <a className="top-news-head" href={p.url} target="_blank" rel="noreferrer">{p.headline}</a>
            <div className="small">
              {p.why && <span className="secondary">{p.why} </span>}
              <span className="muted">{p.source} · {ago(p.at)}</span>
              {p.symbols.slice(0, 6).map((s) => <span key={s}> <Ticker symbol={s} /></span>)}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

async function InboxFiles() {
  const { from, today } = window30();
  const files = await store.inboxFilesPerDay(DAYS).catch(() => [] as Array<{ date: string; n: number }>);
  return <PerDayBars title="Inbox files read per day, last 30 days" unit="file" days={perDay(files.flatMap((u) => Array.from({ length: u.n }, () => u.date)), from, today)} />;
}

async function InboxTop() {
  const top = await store.topInboxCards(3).catch(() => [] as store.InboxTopCard[]);
  if (!top.length) return <Empty>No cards from inbox files in the last two weeks. Files and their results are on <a href="/inbox">Inbox</a>.</Empty>;
  return (
    <section className="card">
      <p className="small muted" style={{ margin: 0 }}>The three highest-ranked cards from inbox files on {fmtDay(top[0].day)}, by the scout&apos;s rank score. Every file and idea is on <a href="/inbox">Inbox</a>.</p>
      <ol className="top-news-list">
        {top.map((c) => (
          <li key={c.id}>
            <Direction direction={c.direction} ticker={c.ticker} size="small" /> <a className="top-news-head" href={`/cards/${c.id}`}>{c.title}</a>
            <div className="small muted"><span className={`tag ${c.status}`}>{c.status.replace("_", " ")}</span> rank {c.rankScore} · {c.filePath ? `from ${botOf(c.filePath)}` : "file not recorded"} · {fmtEtAgo(c.createdAt)}</div>
          </li>
        ))}
      </ol>
    </section>
  );
}

async function Stocktwits() {
  const snap = (await stSnapshots(1).catch(() => [] as StSnapshot[]))[0];
  if (!snap) return <Empty>The Stocktwits trending list is kept at 9 AM and 3 PM New York time; the first one has not arrived yet.</Empty>;
  const five = snap.items.slice().sort((a, b) => a.rank - b.rank).slice(0, 5);
  return (
    <section className="card">
      <p className="small muted" style={{ margin: 0 }}>The top five of the trending ten, kept {fmtEtAgo(snap.takenAt)}. The full list is on <a href="/stocktwits">Stocktwits</a>.</p>
      <div className="table-wrap"><table>
        <thead><tr><th>#</th><th>Stock</th><th>Why it is trending</th><th className="num">Price then</th><th className="num">Watchers</th></tr></thead>
        <tbody>
          {five.map((i) => (
            <tr key={i.symbol}>
              <td>{i.rank}</td>
              <td>{notStock(i) ? <b>{i.symbol}</b> : <Ticker symbol={i.symbol} />}{i.name ? <div className="small muted">{i.name}</div> : null}</td>
              <td className="small">{i.summary ?? i.headlines[0]?.headline ?? "—"}</td>
              <td className="num">{i.price === null ? "—" : `$${i.price.toFixed(2)}`}</td>
              <td className="num">{i.watchers === null ? "—" : i.watchers.toLocaleString("en-US")}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </section>
  );
}

const block = (id: string, title: string, node: React.ReactNode, height = 150) => ({ id, title, node: <Suspense fallback={<SectionLoading label={title.toLowerCase()} height={height} />}>{node}</Suspense> });

/** Home 2: a second home page to try a new layout on. The search box stays on top; every block below can be moved. */
export default function Home2() {
  if (!hasDatabase()) return <SetupNotice />;
  return (
    <>
      <h1>Home 2</h1>
      <TickerSearch />
      <p className="small muted" style={{ margin: "0 0 12px" }}>Move a block with its arrows, or drag it by its bar. This browser remembers the order.</p>
      <MovableBlocks storageKey="home2" blocks={[
        block("spend", "AI spend", <Spend />),
        block("cards", "Cards written", <CardsWritten />),
        block("breadth", "Advancers and decliners", <Breadth />, 90),
        block("news", "Top 5 news", <News />, 300),
        block("inbox-files", "Inbox files", <InboxFiles />),
        block("inbox-top", "Top 3 inbox ideas", <InboxTop />, 180),
        block("stocktwits", "Top 5 on Stocktwits", <Stocktwits />, 260),
      ]} />
    </>
  );
}
