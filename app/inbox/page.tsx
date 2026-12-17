import LinkedText from "@/components/LinkedText";
import CheckInbox from "./CheckInbox";
import CardChips from "@/components/CardChips";
import { after } from "next/server";
import SetupNotice from "@/components/SetupNotice";
import { hasDatabase } from "@/lib/db";
import { trackRecord } from "@/lib/scout/inbox-record";
import { botPrompt, INBOX_EXAMPLE, INBOX_FIELDS } from "@/lib/scout/inbox-spec";
import * as store from "@/lib/scout/store";
import { DIGEST_DAYS, itemMeta, label, isBreaking, rank, shortSource, type Digest } from "@/lib/scout/inbox-digest";
import { etLabelAgo, fmtEtAgo, toEt } from "@/lib/time";
import ImportForm from "../notice/ImportForm";
import CopyBox from "./CopyBox";
import RefreshDigest from "./RefreshDigest";
import Ticker from "@/components/Ticker";
import PerDayBars from "@/components/PerDayBars";
import { perDay } from "@/lib/scout/per-day";
import SourceIcon from "@/components/SourceIcon";
import { platformOf } from "@/lib/scout/source-icon";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export default async function InboxPage() {
  if (!hasDatabase()) return <SetupNotice />;
  const repo = process.env.GITHUB_INBOX_REPO?.trim() || null;
  const path = (process.env.GITHUB_INBOX_PATH?.trim() || "inbox").replace(/^\/|\/$/g, "");
  const tokenSet = !!process.env.GITHUB_INBOX_TOKEN?.trim();
  const [files, runs, cards, briefs] = await Promise.all([store.inboxRecent(100), store.runsByAction("import", 100), store.cardsSince(365), store.cardBriefsSince(60).catch(() => [] as store.CardBrief[])]);
  const fileTypes = await store.inboxFileTypes().catch(() => new Map<string, string>());
  // Every scout card from the last 60 days on any of an item's stocks, newest first.
  const cardsOn = (tickers: string[]) => briefs.filter((c) => tickers.some((t) => c.primaryTicker === t || c.tickers.includes(t)));
  const rows = trackRecord(files, runs);
  // Uploads per New York day over the last 30 days (every file read from the inbox, not only the 100 listed below).
  const uploads = await store.inboxFilesPerDay(30).catch(() => [] as Array<{ date: string; n: number }>);
  const from30 = toEt(new Date(Date.now() - 29 * 86400_000)).date, today30 = toEt(new Date()).date;
  const uploadsByDay = perDay(uploads.flatMap((u) => Array.from({ length: u.n }, () => u.date)), from30, today30);
  const ideaDays = await store.inboxIdeasPerDay(30).catch(() => [] as Array<{ date: string; n: number }>);
  const ideasByDay = perDay(ideaDays.flatMap((u) => Array.from({ length: u.n }, () => u.date)), from30, today30);
  // When each document arrived, by its label, for the summary's time stamps.
  const received = new Map<string, string>();
  for (const f of files) if (!received.has(label(f.path))) received.set(label(f.path), f.readAt);
  // Files in the repo not read yet (one GitHub call; skipped quietly if the repo cannot be listed).
  const waiting = await (async () => {
    const { inboxConfig, listInbox, pickFiles } = await import("@/lib/scout/inbox");
    const cfg = inboxConfig();
    if (!cfg) return [] as string[];
    try {
      return pickFiles(await listInbox(cfg), await store.inboxSeen()).map((p) => p.use.path);
    } catch {
      return [] as string[];
    }
  })();
  // Files waiting: start reading them now, in the background, rather than at the next hourly check.
  if (waiting.length) {
    after(async () => {
      const [{ pollInbox }, { defaultDeps }] = await Promise.all([import("@/lib/scout/inbox"), import("@/lib/scout/engine")]);
      await pollInbox(defaultDeps(), 50, fetch, undefined, Date.now() + 240_000).catch(() => undefined);
    });
  }
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const digest = await store.latestInboxDigest<Digest>().catch(() => null);
  const today = toEt(new Date()).date;
  // Documents but no summary yet (they came before the summary existed): write one now, in the background.
  if (!digest && files.length) {
    after(async () => {
      const [{ refreshInboxDigest }, { defaultDeps }] = await Promise.all([import("@/lib/scout/inbox-digest"), import("@/lib/scout/engine")]);
      await refreshInboxDigest(defaultDeps()).catch(() => undefined);
    });
  }
  const ideas = digest ? rank(digest.digest.ideas, today) : [];
  const news = digest ? rank(digest.digest.news, today) : [];
  const base =(process.env.DASHBOARD_URL?.trim() || "https://<this app>").replace(/\/$/, "");
  return (
    <>
      <h1>Inbox</h1>
      <div className="panel-head" style={{ margin: "0 0 8px" }}>
        <span className="small secondary">{digest ? <details className="digest-docs"><summary>Summary of {digest.docs.length} document{digest.docs.length === 1 ? "" : "s"} from the last {DIGEST_DAYS} days · written {fmtEtAgo(digest.createdAt)}</summary>{digest.docs.map((d) => <div key={d}>{shortSource(d)} <span className="muted">· {received.get(d) ? `received ${etLabelAgo(received.get(d)!)}` : d.slice(0, 10)}</span></div>)}</details> : files.length ? "Writing the first summary of your documents… refresh in a minute." : "The summary appears after the first documents arrive."}</span>
        <RefreshDigest />
      </div>
      {digest && (
        <div className="panels-grid digest-grid">
          <section className="card panel">
            <div className="panel-head"><span>Top ideas</span><span className="small muted">newest first, then breaking and important · <a href="/inbox/top-ideas">track record →</a></span></div>
            {ideas.length === 0 && <p className="small muted">No ideas in these documents.</p>}
            {ideas.map((x, i) => {
              const c = x.card_id ? cardById.get(x.card_id) : undefined;
              return (
                <div key={i} className="digest-item">
                  <div>
                    {isBreaking(x, today) && <span className="tag not_promoted">breaking</span>}
                    <b className={x.direction === "long" ? "pos" : x.direction === "short" ? "neg" : ""}>{x.direction === "long" ? "▲ " : x.direction === "short" ? "▼ " : ""}</b>{x.tickers.slice(0, 4).map((tk, j) => <span key={tk}>{j ? ", " : ""}<Ticker symbol={tk} className={x.direction === "long" ? "pos" : x.direction === "short" ? "neg" : "accent"} /></span>)} <b>{x.title}</b>
                  </div>
                  <div className="small">{x.summary}</div>
                  <div className="small muted">
                    {itemMeta(x, received)}
                    {c ? <> · researched: <a href={`/cards/${c.id}`}>card #{c.id} ({c.status.replace("_", " ")})</a></> : null}
                  </div>
                  {cardsOn(x.tickers).filter((b) => b.id !== c?.id).length > 0 && <div className="small">Scout cards on {x.tickers.slice(0, 4).join(", ")}: <CardChips cards={cardsOn(x.tickers).filter((b) => b.id !== c?.id)} max={6} /></div>}
                </div>
              );
            })}
          </section>
          <section className="card panel">
            <div className="panel-head"><span>News</span><span className="small muted">newest first, then breaking and important</span></div>
            {news.length === 0 && <p className="small muted">No news in these documents.</p>}
            {news.map((x, i) => (
              <div key={i} className="digest-item">
                <div>{isBreaking(x, today) && <span className="tag not_promoted">breaking</span>}<b>{x.headline}</b>{x.tickers.length ? <span className="small"> · {x.tickers.slice(0, 4).map((tk, j) => <span key={tk}>{j ? ", " : ""}<Ticker symbol={tk} /></span>)}</span> : null}</div>
                <div className="small">{x.summary}</div>
                <div className="small muted">{itemMeta(x, received)}</div>
                {cardsOn(x.tickers).length > 0 && <div className="small">Scout cards on {x.tickers.slice(0, 4).join(", ")}: <CardChips cards={cardsOn(x.tickers)} max={6} /></div>}
              </div>
            ))}
          </section>
        </div>
      )}

      <section className="card notice small">
        Other bots can send the scout ideas as files. Each idea is researched with the scout&apos;s own data, logged as a thesis card that is never edited, gated like everything else, tracked on paper against SPY, and scored as <b>&quot;Your bot&quot;</b> on the Scoreboard. Nothing places an order.
        <div style={{ marginTop: 6 }}>
          {repo ? <>Watching <b>{repo}</b>, folder <code>{path}/</code>{tokenSet ? "" : <span className="warn"> · no GITHUB_INBOX_TOKEN set: works only if the repo is public</span>}. New files are read on the next hourly call, or now with &quot;Check for new files now&quot; below.</>
            : <span className="warn">Not connected yet: set GITHUB_INBOX_REPO (owner/name) and GITHUB_INBOX_TOKEN (fine-grained, read-only Contents on that repo) in Vercel and redeploy.</span>}
        </div>
      </section>

      <PerDayBars days={uploadsByDay} title="Uploads per day, last 30 days" unit="file" />
      <PerDayBars days={ideasByDay} title="Ideas per day, last 30 days" unit="idea" />

      <section className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
          <h2 style={{ margin: 0 }}>Track record</h2>
          {repo && <CheckInbox />}
        </div>
        <p className="small secondary">Every document received, newest first, and what the scout did with each idea. <a href="/inbox/results"><b>Inbox results</b></a>: every idea from every file, one row each, by bot, author, kind of source, platform and domain cited, file and more, with its paper result (<a href="/api/export/inbox">CSV of every idea</a>).</p>
        {waiting.length > 0 && <p className="small warn">Reading now: {waiting.join(", ")}. Opening this page starts the read; refresh in a minute or two to see them here (text and PDF files take longer than JSON, because the model pulls the ideas out of the prose).</p>}
        <div className="table-wrap"><table>
          <thead><tr><th title="Where the document came from">Source</th><th>Received</th><th>Document</th><th>How it was read</th><th className="num">Ideas</th><th>What the scout did</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.receivedAt}${r.label}`}>
                <td><SourceIcon platform={platformOf(r.file ?? r.label, r.how, r.file ? fileTypes.get(r.file) : null)} /></td>
                <td className="small">{fmtEtAgo(r.receivedAt)}</td>
                <td className="small"><b>{r.label}</b><div className="muted">{r.how === "github" ? r.file : "pasted on the page or posted to the import"}</div></td>
                <td className="small">{r.error ? <span className="neg">{r.error}</span> : r.read}{r.format ? <div className="warn">{r.format}</div> : null}</td>
                <td className="num">{r.ideas ?? "—"}</td>
                <td className="small">
                  {/* The cards this file led to, always in view: side, ticker and how the gates left it. */}
                  {r.outcomes.some((o) => o.cardId) && (
                    <div style={{ marginBottom: 4 }}>
                      {r.outcomes.filter((o) => o.cardId).map((o) => {
                        const c = cardById.get(o.cardId!), status = o.outcome.replace(/^card: /, "");
                        return <a key={o.cardId} href={`/cards/${o.cardId}`} title={c?.title ?? o.term} style={{ display: "inline-block", marginRight: 10, whiteSpace: "nowrap" }}><b className={c ? (c.direction === "long" ? "pos" : "neg") : ""}>{c ? `${c.direction === "long" ? "▲" : "▼"} ${c.primaryTicker}` : `card #${o.cardId}`}</b> <span className={`tag ${status.replace(" ", "_")}`}>{status}</span></a>;
                      })}
                    </div>
                  )}
                  {r.outcomes.length ? (
                    <details>
                      <summary>{summary(r.outcomes)}{r.researchedAt ? ` · done ${fmtEtAgo(r.researchedAt)}` : ""}</summary>
                      <ul style={{ margin: "6px 0", paddingLeft: 18 }}>
                        {r.outcomes.map((o, i) => {
                          const c = o.cardId ? cardById.get(o.cardId) : undefined;
                          return (
                            <li key={i}>
                              {o.term.replace(/^inbox: |^stream (host|agent): /, "")}: {o.cardId ? <a href={`/cards/${o.cardId}`}>{c ? `${c.direction === "long" ? "▲" : "▼"} ${c.primaryTicker}, ` : ""}{o.outcome.replace(/^card: /, "")}</a> : <span className="muted"><LinkedText text={`${o.outcome}${o.reason ? ` (${o.reason})` : ""}`} /></span>}
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                  ) : r.error ? "—" : r.researchStatus === "queued" ? "sent to research; results appear here when done" : r.researchStatus ?? "no ideas found"}
                </td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={6} className="muted">Nothing received yet.</td></tr>}
          </tbody>
        </table></div>
      </section>

      <section className="card">
        <h2>Instructions for a bot</h2>
        <p className="small secondary">Give this to any bot that should send the scout ideas. It writes one JSON file per upload into the inbox folder.</p>
        <CopyBox text={botPrompt(repo, path)} label="Copy the prompt" />
      </section>

      <section className="card">
        <h2>File format</h2>
        <p className="small secondary">One JSON object per file, named <code>{path}/YYYY-MM-DD-&lt;bot-name&gt;.json</code>; for another upload the same day put the time after the date (<code>YYYY-MM-DD-HHMM-&lt;bot-name&gt;.json</code>) and keep the bot name the same. No limit on the number of ideas in a file. Markdown, text or PDF files are read too (the model then pulls every idea out of the prose), but JSON is read idea by idea as written; small format slips are put right and said so below.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Field</th><th></th><th>What it holds</th></tr></thead>
          <tbody>{INBOX_FIELDS.map((f) => <tr key={f.name}><td><code>{f.name}</code></td><td className="small">{f.required ? "required" : "optional"}</td><td className="small">{f.about}</td></tr>)}</tbody>
        </table></div>
        <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, marginTop: 8 }}>{JSON.stringify(INBOX_EXAMPLE, null, 2)}</pre>
      </section>

      <section className="card">
        <h2>Without GitHub</h2>
        <p className="small secondary">A bot that can make web requests can send the same JSON directly:</p>
        <pre style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{`POST ${base}/api/cron/import
Authorization: Bearer <CRON_SECRET>
Content-Type: application/json

{ "text": "<the JSON file's contents as a string>", "label": "2026-11-16-my-research-bot" }`}</pre>
        <p className="small secondary">Or paste it here yourself:</p>
        <ImportForm />
      </section>
    </>
  );
}

function summary(o: Array<{ outcome: string }>): React.ReactNode {
  const n = (re: RegExp) => o.filter((x) => re.test(x.outcome)).length;
  const parts = [[n(/card: promoted/), "promoted"], [n(/card: late/), "late"], [n(/card: not_promoted/), "not promoted"], [n(/^rejected/), "rejected"], [n(/^(error|capped)/), "failed"]] as const;
  const shown = parts.filter(([k]) => k > 0);
  if (!shown.length) return `${o.length} idea(s)`;
  // Promoted in green.
  return shown.map(([k, w], i) => <span key={w}>{i ? " · " : ""}{w === "promoted" ? <span className="pos">{k} promoted</span> : `${k} ${w}`}</span>);
}
