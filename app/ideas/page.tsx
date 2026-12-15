import { Suspense } from "react";
import { SCOUT } from "@/config/scout";
import CardActions from "@/components/CardActions";
import CardView from "@/components/CardView";
import { CollapseAll } from "@/components/CardCollapse";
import Pager, { hrefWith, paginate } from "@/components/Pager";
import IdeasFilters, { type FilterGroup } from "@/components/IdeasFilters";
import SetupNotice from "@/components/SetupNotice";
import TickerSearch from "@/components/TickerSearch";
import { hasDatabase } from "@/lib/db";
import { opposingCalls } from "@/lib/scout/calendar";
import { repeatCards } from "@/lib/scout/dedupe";
import { FILINGS_PARTS, filingsPart, PLAYER_LABEL, PLAYERS, playerOf, playerTerm, type Player } from "@/lib/scout/scoreboard";
import * as store from "@/lib/scout/store";
import { swingConfigured } from "@/lib/scout/swing";
import { toEt } from "@/lib/time";
import { docKind } from "@/lib/scout/origin-tag";
import RememberFilters from "@/components/RememberFilters";
import PerDayBars from "@/components/PerDayBars";
import { byStockCount, cardsPerStock, perDay } from "@/lib/scout/per-day";
import { marketDataFromEnv } from "@/lib/alpaca";
import { isPennyShort } from "@/lib/scout/card";
import { profilesForCards, shortPct, SIZE_KEYS, sizeKey } from "@/lib/scout/card-profiles";
import { DEAL_OPTIONS, dealKey } from "@/lib/scout/deal-filter";
import { band, CONF_BANDS, SCORE_BANDS, SCORE_FILTERS, SHORT_BANDS, type ScoreParam } from "@/lib/scout/idea-bands";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const STATUS_RANK: Record<string, number> = { promoted: 0, late: 1, not_promoted: 2 };
/** What to sort by, and the two orders each can be shown in (the first is the default). */
const SORTS = [
  { value: "best", label: "Best", fwd: "Best first", rev: "Worst first" },
  { value: "newest", label: "Date", fwd: "Newest first", rev: "Oldest first" },
  { value: "confidence", label: "Confidence", fwd: "Highest first", rev: "Lowest first" },
  { value: "catalyst", label: "Catalyst date", fwd: "Soonest first", rev: "Latest first" },
  { value: "short", label: "Short interest", fwd: "Highest first", rev: "Lowest first" },
  { value: "stock", label: "Cards on the stock", fwd: "Most first", rev: "Fewest first" },
];
/** Earlier links: the reversed orders used to be sorts of their own. */
const OLD_SORTS: Record<string, string> = { oldest: "newest", confidence_low: "confidence" };
/** The periods on offer; ALL_DAYS reaches back before the first card. */
const ALL_DAYS = 3650;
const PERIODS = [7, 30, 90, 365, ALL_DAYS];
const periodLabel = (d: number) => (d === ALL_DAYS ? "All dates" : d === 365 ? "1 year" : `${d} days`);
const PAGE = 10;

/** Where a card came from, in words: the desk or person, and the story / document / signal behind it. */
/** The "From:" line: where the idea came from (and a link to it), what it was, and whose score it counts for. */

type SP = { days?: string; source?: string; hide?: string; platform?: string; deal?: string; words?: string; status?: string; sort?: string; rev?: string; conf?: string; cap?: string; short?: string; dir?: string; penny?: string; page?: string; card?: string } & Partial<Record<ScoreParam, string>>;

export default async function IdeasPage({ searchParams }: { searchParams: Promise<SP> }) {
  if (!hasDatabase()) return <SetupNotice />;
  const sp = await searchParams;
  const days = PERIODS.includes(Number(sp.days)) ? Number(sp.days) : 7;
  const sort = SORTS.some((s) => s.value === sp.sort) ? sp.sort! : OLD_SORTS[sp.sort ?? ""] ?? "best";
  const rev = sp.rev === "1" || !!OLD_SORTS[sp.sort ?? ""];
  // Each filter group takes any number of values (comma-separated in the address); none = any.
  const many = (v: string | undefined, ok: (x: string) => boolean) => new Set((v ?? "").split(",").map((x) => x.trim()).filter((x) => x && ok(x)));
  const sel: Record<string, Set<string>> = {
    dir: many(sp.dir, (x) => x === "long" || x === "short"),
    status: many(sp.status, (x) => x in STATUS_RANK),
    deal: many(sp.deal, (x) => DEAL_OPTIONS.some((o) => o.value === x)),
    conf: many(sp.conf, (x) => CONF_BANDS.some((b) => b.key === x)),
    cap: many(sp.cap, (x) => SIZE_KEYS.some((s) => s.key === x) || x === "unknown"),
    short: many(sp.short, (x) => SHORT_BANDS.some((b) => b.key === x)),
    ...Object.fromEntries(SCORE_FILTERS.map((f) => [f.param, many(sp[f.param], (x) => SCORE_BANDS(f.param).some((b) => b.key === x))])),
    source: many(sp.source, (x) => (PLAYERS as readonly string[]).includes(x)),
    hide: many(sp.hide, (x) => (PLAYERS as readonly string[]).includes(x) || x in FILINGS_PARTS),
    platform: many(sp.platform, (x) => /^[A-Za-z ]{1,20}$/.test(x)),
  };
  // Thesis words: any of the comma-separated words or phrases in the card's title or thesis.
  const words = (sp.words ?? "").trim().slice(0, 200);
  const joined = (k: string) => (sel[k].size ? [...sel[k]].join(",") : undefined);
  const params: Record<string, string | undefined> = { days: days === 7 ? undefined : String(days), sort: sort === "best" ? undefined : sort, rev: rev ? "1" : undefined, ...Object.fromEntries(Object.keys(sel).map((k) => [k, joined(k)])), words: words || undefined, penny: sp.penny, page: sp.page };

  // The list is filtered and sorted on light rows (no card text); the full card is read only for the ten on the page.
  const [cards, terms, tracks, fb, recent] = await Promise.all([store.cardListSince(days), store.cardTermsSince(days), store.allTracks(), store.latestFeedback(), store.cardBriefsSince(120)]);
  const withWords = words ? await store.cardIdsWithWords(days, words) : null;
  // No shorts under the price floor: such cards stay in the log but are hidden unless asked for (older cards checked at today's price).
  const showPenny = sp.penny === "1";
  const shortSyms = [...new Set(cards.filter((c) => c.direction === "short").map((c) => c.primaryTicker))];
  const noPx = {} as Record<string, { price: number }>;
  const [reviews, profiles, files, shortPx] = await Promise.all([store.allReviews(), profilesForCards(cards), store.allCardFiles().catch(() => [] as store.CardFile[]),
    shortSyms.length ? (marketDataFromEnv()?.getSnapshots?.(shortSyms) ?? Promise.resolve(noPx)).catch(() => noPx) : noPx]);
  const penny = new Set(cards.filter((c) => isPennyShort(c, shortPx[c.primaryTicker]?.price)).map((c) => c.id));
  // Size and short-interest filters: the card's market cap and % of float short (frozen when written, else today's).
  const opp = opposingCalls(recent, tracks);
  const t = new Map(tracks.map((x) => [x.cardId, x]));
  const termOf = new Map(terms.map((c) => [c.cardId, playerTerm(c)]));
  const playerFor = (c: store.CardLite) => playerOf(c.origin, termOf.get(c.id));
  // For hiding, the insiders, filings & Congress desk splits into its three kinds, so insider buys can go on their own.
  // Your bot's cards by where the idea came from: the platform in the inbox file's name (2026-12-08-youtube-...).
  const fileOf = new Map(files.map((f) => [f.cardId, f]));
  const PLATFORM: Record<string, string> = { youtube: "YouTube", reddit: "Reddit", discord: "Discord", x: "X", twitter: "X", website: "Website", web: "Website", stocktwits: "Stocktwits", telegram: "Telegram", podcast: "Podcast", substack: "Newsletter", newsletter: "Newsletter" };
  const platformOf = (c: store.CardLite): string => {
    if (playerFor(c) !== "inbox_bot") return "";
    const name = (fileOf.get(c.id)?.filePath ?? "").split("/").pop() ?? "";
    const word = /^\d{4}-\d{2}-\d{2}(?:-\d{4})?-([a-z]+)-/.exec(name.toLowerCase())?.[1];
    return (word && PLATFORM[word]) || docKind(name) || "Other";
  };
  const hideKeyOf = (c: store.CardLite) => { const pl = playerFor(c); return pl === "scout_filings" ? filingsPart(termOf.get(c.id)) : pl; };
  // A later card that repeats an earlier call by the same source is folded under the first one (and scored once).
  const repeats = repeatCards(cards, termOf, tracks);
  const angles = new Map<number, number[]>();
  for (const [dup, first] of repeats) angles.set(first, [...(angles.get(first) ?? []), dup]);
  const today = toEt(new Date()).date;
  const sw = swingConfigured();

  // The filter groups: what each card's value is in that group, and the choices offered.
  const GROUPS: Array<{ param: string; title: string; options: Array<{ value: string; label: string }>; keyOf: (c: store.CardLite) => string; scores?: boolean; exclude?: boolean }> = [
    { param: "dir", title: "Side", options: [{ value: "long", label: "▲ Long" }, { value: "short", label: "▼ Short" }], keyOf: (c) => c.direction },
    { param: "status", title: "Status", options: [{ value: "promoted", label: "Promoted" }, { value: "late", label: "Late" }, { value: "not_promoted", label: "Not promoted" }], keyOf: (c) => c.status },
    { param: "conf", title: "Confidence", options: CONF_BANDS.map((b) => ({ value: b.key, label: b.label.replace(/^Confidence /, "") })), keyOf: (c) => band(CONF_BANDS, c.card.confidence) },
    { param: "cap", title: "Size", options: [...SIZE_KEYS.map((s) => ({ value: s.key, label: s.label })), { value: "unknown", label: "unknown" }], keyOf: (c) => sizeKey(profiles.get(c.id)?.marketCap) ?? "unknown" },
    { param: "short", title: "Short interest", options: SHORT_BANDS.map((b) => ({ value: b.key, label: b.label.replace(/^Short /, "") })), keyOf: (c) => band(SHORT_BANDS.filter((b) => b.key !== "unknown"), shortPct(profiles.get(c.id))) },
    ...SCORE_FILTERS.map((f) => ({ param: f.param, title: `${f.label[0].toUpperCase()}${f.label.slice(1)}`, options: SCORE_BANDS(f.param).map((b) => ({ value: b.key, label: b.label })), keyOf: (c: store.CardLite) => band(SCORE_BANDS(f.param), f.get(c)), scores: true })),
    { param: "source", title: "Source", options: PLAYERS.filter((pl) => cards.some((c) => playerFor(c) === pl)).map((pl) => ({ value: pl, label: PLAYER_LABEL[pl].replace(/^Scout · /, "") })), keyOf: (c) => playerFor(c) },
    // Ticked sources are left out (the one group that excludes rather than includes).
    { param: "hide", title: "Hide source", exclude: true, keyOf: hideKeyOf,
      options: PLAYERS.flatMap((pl) => (pl === "scout_filings" ? Object.keys(FILINGS_PARTS) : [pl])).filter((k) => cards.some((c) => hideKeyOf(c) === k))
        .map((k) => ({ value: k, label: k in FILINGS_PARTS ? FILINGS_PARTS[k] : PLAYER_LABEL[k as Player].replace(/^Scout · /, "") })) },
    // Your bot's ideas by platform (YouTube, Reddit, Discord, ...); ticking one shows only those inbox cards.
    { param: "deal", title: "Takeover", options: DEAL_OPTIONS, keyOf: dealKey },
    { param: "platform", title: "Inbox platform", keyOf: platformOf,
      options: [...new Set(cards.map(platformOf).filter((x) => x))].sort((a, b) => (a === "Other" ? 1 : b === "Other" ? -1 : a.localeCompare(b))).map((k) => ({ value: k, label: k })) },
  ];
  /** Does a card pass every group (but one, for that group's own counts)? A hide group passes cards it does not name. */
  const passes = (c: store.CardLite, except?: string) => GROUPS.every((g) => g.param === except || !sel[g.param].size || (g.exclude ? !sel[g.param].has(g.keyOf(c)) : sel[g.param].has(g.keyOf(c))));

  // One list of every card in the window: filtered by source and status, sorted, 10 a page.
  const wantedId = Number(sp.card);
  const base = cards.filter((c) => (!withWords || withWords.has(c.id) || c.id === wantedId) && (!repeats.has(c.id) || c.id === wantedId) && (showPenny || !penny.has(c.id) || c.id === wantedId));
  // A catalyst still to come, else none (those go last in either order).
  const due = (c: { catalystDate: string | null }) => (c.catalystDate && c.catalystDate >= today ? c.catalystDate : null);
  const flip = rev ? -1 : 1;
  // % of float short (the same number the Short interest filter uses); cards without one go last in either order.
  const si = (c: { id: number }) => shortPct(profiles.get(c.id)) ?? null;
  // Every card on each stock in the period (repeats and filtered-out cards too): the "Cards on the stock" order and its headings.
  const perStock = cardsPerStock(cards);
  const stockOrder = byStockCount<store.CardLite>(perStock, flip);
  const sorted = base.filter((c) => passes(c) || c.id === wantedId).sort((a, b) =>
    sort === "stock" ? stockOrder(a, b)
    : sort === "newest" ? flip * b.createdAt.localeCompare(a.createdAt)
      : sort === "confidence" ? flip * (b.card.confidence - a.card.confidence || b.rankScore - a.rankScore)
      : sort === "short" ? (si(a) !== null && si(b) !== null ? flip * (si(b)! - si(a)!) : Number(si(a) === null) - Number(si(b) === null)) || b.rankScore - a.rankScore
      : sort === "catalyst" ? (due(a) && due(b) ? flip * due(a)!.localeCompare(due(b)!) : Number(!due(a)) - Number(!due(b))) || b.rankScore - a.rankScore
        : flip * (STATUS_RANK[a.status] - STATUS_RANK[b.status] || b.rankScore - a.rankScore || b.createdAt.localeCompare(a.createdAt)));
  // By cards on the stock: each stock once, shown by its newest card; its other cards are linked from the heading.
  const rows = sort === "stock" ? sorted.filter((c, i) => sorted[i - 1]?.primaryTicker !== c.primaryTicker || c.id === wantedId) : sorted;
  const shownIds = new Set(rows.map((c) => c.id));
  const restOf = (ticker: string) => sorted.filter((c) => c.primaryTicker === ticker && !shownIds.has(c.id));
  // The ranking itself, for the table above the cards: every stock with more than one card in the period, most first.
  const shownOf = new Map(rows.map((c) => [c.primaryTicker, c.id]));
  const newestOf = new Map<string, string>();
  for (const c of cards) if ((newestOf.get(c.primaryTicker) ?? "") < c.createdAt) newestOf.set(c.primaryTicker, c.createdAt);
  const ranking = [...perStock.entries()].filter(([, v]) => v.n > 1).sort((a, b) => flip * (b[1].n - a[1].n) || a[0].localeCompare(b[0]));
  const wanted = Number(sp.card);
  const at = wanted ? rows.findIndex((c) => c.id === wanted) : -1;
  const page = paginate(rows, at >= 0 ? Math.floor(at / PAGE) + 1 : Number(sp.page ?? 1), PAGE);
  const full = new Map((await store.cardsWithIds(page.items.map((c) => c.id))).map((c) => [c.id, c]));

  // Each choice's count: the cards it would add, given the other groups as they are now.
  const filterGroups: FilterGroup[] = GROUPS.map((g) => ({
    param: g.param, title: g.title, scores: g.scores, selected: [...sel[g.param]],
    options: g.options.map((o) => ({ ...o, count: base.filter((c) => passes(c, g.param) && g.keyOf(c) === o.value).length })),
  }));
  // What is filtered, in words, for the folded filters line.
  const summary = [periodLabel(days), (() => { const x = SORTS.find((o) => o.value === sort)!; return `${x.label}: ${(rev ? x.rev : x.fwd).toLowerCase()}`; })(),
    words ? `thesis words: ${words}` : "",
    ...GROUPS.filter((g) => sel[g.param].size).map((g) => `${g.exclude ? "hiding" : g.title.toLowerCase()}: ${g.options.filter((o) => sel[g.param].has(o.value)).map((o) => o.label).join(g.exclude ? " and " : " or ")}`),
    `${rows.length} card${rows.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ");

  // Ideas per day (New York dates): every card logged over the last 30 days, whatever the period and filters below.
  const etDay = (iso: string) => toEt(new Date(iso)).date;
  const byDay = perDay(recent.map((c) => etDay(c.createdAt)), toEt(new Date(Date.now() - 29 * 86400_000)).date, today);
  const promotedByDay = perDay(recent.filter((c) => c.status === "promoted").map((c) => etDay(c.createdAt)), toEt(new Date(Date.now() - 29 * 86400_000)).date, today);

  return (
    <>
      <h1>Cards</h1>
      <RememberFilters keys={["days", "sort", "rev", "status", "source", "hide", "conf", "cap", "short", "dir", ...SCORE_FILTERS.map((f) => f.param)]} />
      <TickerSearch />
      <details className="card notice small section">
        <summary><b>How this page works</b></summary>
        Every thesis card from every desk in one list: the trend desk (watch-list and discovery), the story desk (breaking news), filings, insiders and Congress, unusual options positions, Trump&apos;s posts, your bot&apos;s inbox, and what you noticed yourself.
        &quot;Best first&quot; puts promoted cards first, then late, then not promoted, each by novelty × materiality. Every promoted and late card is tracked on paper from the next open after the card to the earlier of the day after its catalyst, its time limit or the invalidation being met, whether or not you send it to the Swing ideas log.
        Late cards (already up a lot or already everywhere in the news) are logged and tracked so the lateness gate can be checked. Market panels, upcoming catalysts and the desks' reports (including everything considered and rejected) are on Home.
        {!sw && <div className="muted" style={{ marginTop: 6 }}>Sending to the Swing ideas log is not configured yet (SWING_API_URL / SWING_API_USER / SWING_API_PASSWORD).</div>}
      </details>
      <span id="cards" />
      {/* All the filters fold away (remembered); tick any number per group, then Apply. */}
      <IdeasFilters days={String(days)} sort={sort} rev={rev} sorts={SORTS} groups={filterGroups} words={words} summary={summary} keep={{ penny: sp.penny ?? "" }} />
      {sorted.length > 0 && <CsvDownload ids={sorted.map((c) => c.id)} label={`Download these ${sorted.length} card${sorted.length === 1 ? "" : "s"} (CSV)`} />}
      <PerDayBars days={byDay} title="Cards per day, last 30 days" unit="card" />
      <PerDayBars days={promotedByDay} title="Promoted cards per day, last 30 days" unit="promoted card" />
      {penny.size > 0 && <p className="small muted">{showPenny ? <>Showing {penny.size} short{penny.size === 1 ? "" : "s"} on stocks under ${SCOUT.minShortPrice} (the scout does not suggest these). <a href={hrefWith(params, { penny: undefined })}>Hide them</a> <CsvDownload inline ids={cards.filter((c) => penny.has(c.id)).map((c) => c.id)} label="Download them (CSV)" /></> : <>{penny.size} short{penny.size === 1 ? "" : "s"} on stocks under ${SCOUT.minShortPrice} hidden (the scout does not suggest these). <a href={hrefWith(params, { penny: "1" })}>Show</a></>}</p>}
      {sort === "stock" && (
        <section className="card">
          <h2>Stocks by number of cards, {periodLabel(days).toLowerCase()}</h2>
          <p className="small secondary">{ranking.length} stock{ranking.length === 1 ? "" : "s"} with more than one card{perStock.size > ranking.length ? `; ${perStock.size - ranking.length} more have one` : ""}. Every card counts, including repeats the list hides. A ticker jumps to its newest card below; the cards under this table follow the same order, one stock each.</p>
          <div className="table-wrap" style={{ maxHeight: 440, overflowY: "auto" }}><table>
            <thead><tr><th>#</th><th>Stock</th><th className="num">Cards</th><th className="num">Long</th><th className="num">Short</th><th>Newest card</th></tr></thead>
            <tbody>
              {ranking.map(([sym, v], i) => (
                <tr key={sym}>
                  <td className="muted">{i + 1}</td>
                  <td>{shownOf.has(sym) ? <a href={hrefWith(params, { card: String(shownOf.get(sym)), page: undefined }, `#card-${shownOf.get(sym)}`)}><b>{sym}</b></a> : <b title="Hidden by the filters above">{sym}</b>}</td>
                  <td className="num"><b>{v.n}</b></td><td className="num pos">{v.long || ""}</td><td className="num neg">{v.short || ""}</td>
                  <td className="small muted">{newestOf.get(sym) ? new Date(newestOf.get(sym)!).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" }) : ""}</td>
                </tr>
              ))}
              {ranking.length === 0 && <tr><td colSpan={6} className="muted small">No stock has more than one card in this period.</td></tr>}
            </tbody>
          </table></div>
        </section>
      )}
      <div className="toolbar" style={{ justifyContent: "space-between" }}><CollapseAll /><Pager params={params} name="page" page={page.page} pages={page.pages} total={page.total} label="cards" hash="#cards" /></div>
      {page.items.map((lite, i) => {
        const c = full.get(lite.id);
        if (!c) return null;
        const tr = t.get(c.id) ?? null;
        const ps = sort === "stock" && page.items[i - 1]?.primaryTicker !== c.primaryTicker ? perStock.get(c.primaryTicker) : undefined;
        return (
          <div key={c.id}>
            {ps && (
              <div style={{ margin: "14px 0 6px" }}>
                <h3 style={{ margin: 0 }}>{c.primaryTicker} <span className="small muted" style={{ fontWeight: 400 }}>· {ps.n} card{ps.n === 1 ? "" : "s"} {days === ALL_DAYS ? "in all" : `in the last ${days} days`}: {ps.long} long, {ps.short} short</span></h3>
                {restOf(c.primaryTicker).length > 0 && <div className="small">The newest is below. The others: {restOf(c.primaryTicker).map((o) => <a key={o.id} href={`/cards/${o.id}`} title={o.title} style={{ marginRight: 10, whiteSpace: "nowrap" }}><span className={o.direction === "long" ? "pos" : "neg"}>{o.direction === "long" ? "▲" : "▼"}</span> #{o.id} {new Date(o.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })}</a>)}</div>}
              </div>
            )}
            {/* The source is on the card's badge (and in full in the CSV export); only same-call and repeat notes are shown here. */}
            {(angles.get(c.id)?.length || repeats.has(c.id)) ? (
              <div className="small muted from-line">
                {angles.get(c.id)?.length ? <>Also {angles.get(c.id)!.map((id, j) => <span key={id}>{j ? ", " : ""}<a href={hrefWith(params, { card: String(id), page: undefined }, `#card-${id}`)}>card #{id}</a></span>)} <span title="Another angle on the same call from the same source within 14 days: kept on file, scored once">(same call, scored once)</span></> : null}
                {repeats.has(c.id) ? <>{angles.get(c.id)?.length ? " · " : ""}<span className="warn">Repeat of <a href={hrefWith(params, { card: String(repeats.get(c.id)), page: undefined }, `#card-${repeats.get(c.id)}`)}>card #{repeats.get(c.id)}</a>: not scored</span></> : null}
              </div>
            ) : null}
            {/* Each card arrives when its own prices and notes are read, so the list and the pager never wait for the slowest one. */}
            <Suspense fallback={<section className="card"><h3 style={{ margin: 0 }}>{c.primaryTicker} <span className="small muted" style={{ fontWeight: 400 }}>· {c.title}</span></h3><div className="skeleton" style={{ height: 180, marginTop: 10 }} /></section>}>
            <CardView c={c} track={tr} feedback={fb.get(`card:${c.id}`) ?? null} opposing={opp.get(c.id)} review={reviews.get(c.id) ?? null} actions={<CardActions cardId={c.id} canSend={c.status !== "not_promoted"} sent={!!tr?.tappedAt} open={!!tr && !tr.exitDate && !tr.invalidatedAt} swingConfigured={sw} excluded={!!tr?.excluded} />} />
            </Suspense>
          </div>
        );
      })}
      {page.total === 0 && <section className="card"><p className="muted">{cards.length ? "No cards match these filters." : `No cards ${days === ALL_DAYS ? "yet" : `in the last ${days} days`}. The scans run at midday on weekdays and hourly for stories.`}</p></section>}
      <Pager params={params} name="page" page={page.page} pages={page.pages} total={page.total} label="cards" hash="#cards" />

    </>
  );
}

/** A button that downloads the given cards (in this order) as the card export's CSV. */
function CsvDownload({ ids, label, inline }: { ids: number[]; label: string; inline?: boolean }) {
  return (
    <form method="post" action="/api/export" className="small" style={inline ? { display: "inline" } : { margin: "6px 0 10px" }}>
      <input type="hidden" name="ids" value={ids.join(",")} />
      <button type="submit" className="chip">{label}</button>
    </form>
  );
}
