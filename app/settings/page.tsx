import PerDayBars from "@/components/PerDayBars";
import SetupNotice from "@/components/SetupNotice";
import { watchedHealth } from "@/lib/scout/health";
import { SCOUT } from "@/config/scout";
import { hasDatabase } from "@/lib/db";
import { envStatus } from "@/lib/env-status";
import { lastKeyCheck } from "@/lib/scout/key-check";
import TestKeys from "./TestKeys";
import { marketDataFromEnv } from "@/lib/alpaca";
import { allSources } from "@/lib/sources";
import * as store from "@/lib/scout/store";
import { addDays, etLabelAgo, toEt } from "@/lib/time";
import RunButtons from "./RunButtons";
import PushSettings from "./PushSettings";
import SettingsForm from "./SettingsForm";
import { loadPushPrefs } from "@/lib/scout/push-prefs";
import { pushConfigured } from "@/lib/notify";
import SitesEditor from "./SitesEditor";
import SchwabPanel from "./SchwabPanel";
import { schwabConfig, schwabStatus, sharedConfig } from "@/lib/sources/schwab";
import { FEEDS } from "@/config/feeds";
import { SITES } from "@/lib/scout/sites";

/** What each kind of AI call is, in plain words. */
const PURPOSE_LABEL: Record<string, string> = {
  research: "Writing idea cards (all desks)", chat: "Chat and Ask the scout", stories: "Story desk: reading the news", triage: "Trend desk: picking what to research",
  review: "Reviewing cards after their catalyst", inbox: "Reading inbox files", inbox_digest: "Inbox digest", truth: "Reading Trump posts",
  rumors: "Reading rumor dumps", rumor_check: "Did the rumor come true?", investigate_plan: "Investigate: planning", investigate_filing: "Investigate: reading the 10-Q / 10-K", investigate_report: "Investigate: report",
  earnings_card: "Earnings drift cards", invalidation: "Invalidation watch", themes: "Themes (daily top 3)", image_read: "Reading uploaded images", dots: "Dots (second-order ideas)", dots_scan: "Dots (scanning for changes)", thesis: "One-sentence card theses",
};

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ schwab?: string }> }) {
  const env = envStatus();
  const keyCheck = await lastKeyCheck();
  const tested = new Map((keyCheck?.checks ?? []).map((c) => [c.key, c]));
  if (!hasDatabase()) return <SetupNotice />;
  const [sp, schwab] = await Promise.all([searchParams, schwabStatus().catch((): import("@/lib/sources/schwab").SchwabStatus => ({ configured: !!(schwabConfig() || sharedConfig()), connected: false, expiresAt: null, hoursLeft: null, mode: sharedConfig() ? "shared" : "own", lastError: "could not read the Schwab login" }))]);
  const [settings, health, spend, runs, versions, feedback, sites, articles] = await Promise.all([store.loadSettings(), store.allHealth(), store.spendByDay(30), store.recentRuns(60), store.listVersions(), store.recentFeedback(30), store.listSites(), store.recentSiteArticles(5)]);
  const h = new Map(health.map((x) => [x.source, x]));
  const sources = allSources(marketDataFromEnv());
  const today = toEt(new Date()).date;
  const todaySpend = spend.find((s) => s.date === today);
  const byPurpose = await store.spendByPurpose(7).catch(() => []);
  const weekTotal = byPurpose.reduce((a, b) => a + b.cost, 0);
  const { queueRows } = await import("@/lib/scout/catchup");
  const [waiting, caughtUp] = await Promise.all([queueRows("pending", 100).catch(() => []), queueRows("done", 10).catch(() => [])]);
  const what = (r: { kind: string; payload: unknown }) => r.kind === "research" ? `research: ${(r.payload as { term?: string }).term ?? "?"}` : r.kind === "rumor_doc" ? `rumor document: ${(r.payload as { source?: string }).source ?? "?"}` : `${(r.payload as { job?: string }).job ?? "job"} run`;
  return (
    <>
      <h1>Settings</h1>
      <section className="card"><h2>Scout</h2><SettingsForm initial={settings} /></section>
      <section className="card" id="alerts"><h2>Phone alerts (ntfy)</h2><PushSettings initialOff={(await loadPushPrefs().catch(() => ({ off: [] }))).off} configured={pushConfigured()} /></section>
      <PerDayBars money title="AI spend per day, last 30 days" days={Array.from({ length: 30 }, (_, i) => addDays(today, i - 29)).map((date) => ({ date, n: spend.find((x) => x.date === date)?.cost ?? 0 }))} />
      <section className="card">
        <h2>LLM spend</h2>
        <p>Today: <b>${(todaySpend?.cost ?? 0).toFixed(2)}</b> of ${settings.dailyCapUsd} cap over {todaySpend?.calls ?? 0} calls.</p>
        <p className="small">
          <b>Waiting to be researched: {waiting.length}</b>{waiting.length ? " (queued because a run was out of time or the daily budget was used; worked through as soon as there is budget, what you asked for first, then oldest first: at once when you save a higher daily cap here, otherwise after the midnight ET reset; nothing is skipped)" : " (nothing was turned away)"}.
          {caughtUp.length ? <> Last caught up: {caughtUp.slice(0, 3).map((r) => `${what(r)} → ${r.result ?? "done"}`).join("; ")}.</> : null}
        </p>
        {waiting.length > 0 && <details className="small"><summary>What is waiting ({waiting.length})</summary><ul>{waiting.map((r) => <li key={r.id}>{r.createdAt.slice(0, 16).replace("T", " ")} UTC · {what(r)}{r.attempts ? <span className="muted"> · tried {r.attempts}×</span> : null}</li>)}</ul></details>}
        <h3>What it is spent on (last 7 days)</h3>
        <div className="table-wrap"><table><thead><tr><th>For</th><th className="num">Calls</th><th className="num">Cost</th><th className="num">Per call</th><th className="num">Share</th><th className="num">Today</th></tr></thead>
          <tbody>{byPurpose.map((b) => <tr key={b.purpose}><td>{PURPOSE_LABEL[b.purpose] ?? b.purpose}</td><td className="num">{b.calls}</td><td className="num">${b.cost.toFixed(2)}</td><td className="num">${(b.cost / Math.max(1, b.calls)).toFixed(3)}</td><td className="num">{weekTotal ? `${Math.round((b.cost / weekTotal) * 100)}%` : "—"}</td><td className="num">${b.today.toFixed(2)}</td></tr>)}{byPurpose.length === 0 && <tr><td colSpan={6} className="muted">No calls yet.</td></tr>}</tbody></table></div>
        <h3>By day</h3>
        <div className="table-wrap"><table><thead><tr><th>Day</th><th className="num">Calls</th><th className="num">Cost</th></tr></thead>
          <tbody>{spend.map((s) => <tr key={s.date}><td>{s.date}</td><td className="num">{s.calls}</td><td className="num">${s.cost.toFixed(2)}</td></tr>)}{spend.length === 0 && <tr><td colSpan={3} className="muted">No calls yet.</td></tr>}</tbody></table></div>
      </section>
      <section className="card"><h2>Run now</h2><RunButtons /></section>

      <section className="card" id="sources">
        <h2>Data sources</h2>
        <p className="small secondary">Everything the scout reads. Free public sources unless a key is named; keys are set in Vercel and never shown here.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Source</th><th>What the scout gets</th><th>How often</th><th>Used by</th></tr></thead>
          <tbody>{FEEDS.map((f) => (
            <tr key={f.name}>
              <td>{f.name}<div className="small muted">{f.host}</div>{f.key && <div className="small"><span className={process.env[f.key] ? "pos" : "neg"}>{process.env[f.key] ? "key set" : `needs ${f.key}`}</span></div>}</td>
              <td className="small secondary">{f.what}</td><td className="small">{f.when}</td><td className="small">{f.usedBy}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </section>

      <section className="card" id="schwab">
        <h2>Schwab (short interest)</h2>
        <p className="small secondary">Read-only Schwab market data: the scout reads short interest (% of float short, days to cover) for the Drift tab and its research. It can only call Schwab&apos;s market-data address; your accounts, positions and orders are never reached. Schwab makes you sign in again every 7 days (in oo-trading when the login is shared); you get a phone alert the day before it lapses.</p>
        <SchwabPanel configured={schwab.configured} connected={schwab.connected} hoursLeft={schwab.hoursLeft} expiresLabel={schwab.expiresAt ? etLabelAgo(schwab.expiresAt) : null} message={sp.schwab ?? null} mode={schwab.mode} canRefresh={schwab.canRefresh} lastError={schwab.lastError ?? null} />
        {!schwab.configured && (
          <>
            <p className="small"><b>Use oo-trading&apos;s Schwab login (recommended):</b></p>
            <ol className="small secondary">
              <li>In Vercel → Storage, open the Redis (Upstash) store oo-trading uses and connect it to the <b>trend-scout</b> project too. That adds <code>KV_REST_API_URL</code> and <code>KV_REST_API_TOKEN</code> here.</li>
              <li>In trend-scout → Settings → Environment Variables, add <code>SCHWAB_CLIENT_ID</code> and <code>SCHWAB_CLIENT_SECRET</code> with the same values as oo-trading (so the scout can refresh the 30-minute token too). Redeploy.</li>
              <li>Come back here and press Test short interest.</li>
            </ol>
            <p className="small secondary">Or with a separate Schwab app: add <code>https://trend-scout-livid.vercel.app/api/schwab/callback</code> as its callback, set <code>SCHWAB_APP_KEY</code>, <code>SCHWAB_APP_SECRET</code> and <code>SCHWAB_CALLBACK_URL</code>, redeploy, then Connect Schwab.</p>
          </>
        )}
      </section>

      <section className="card" id="websites">
        <h2>Your websites</h2>
        <p className="small secondary">Add any site with news or analysis (a blog, a newsletter archive, a company newsroom, an industry site). The scout reads it once a day: its RSS feed if it has one, otherwise the article links on the page. Articles already there when you add it are only recorded; new ones (up to {SITES.maxArticlesPerRead} a day per site) are read for trade ideas, and up to {SITES.maxIdeasPerRead} ideas a day per site go to research. Their cards score as &quot;Scout · your websites&quot;. Sites behind a login or a bot check cannot be read. Polymarket is read differently (any polymarket.com address, such as its Breaking page): every 4 hours the scout takes the events whose odds moved 5 points or more in a day on at least $50k traded, leaves out sports and bets on a quoted price such as Bitcoin, and reads each as an article. A site marked &quot;for the Rumors tab&quot; (conspiracy forums, fringe news) is read the same way, but its articles go to the Rumors tab as unverified claims instead of to research.</p>
        <SitesEditor sites={sites} articles={articles} logins={await import("@/lib/scout/site-login").then(({ sitesWithLogin }) => sitesWithLogin(sites.map((x) => x.id))).catch(() => [])} quiet={Object.fromEntries((await store.quietSites(14).catch(() => [])).map((q) => [q.id, q.read]))} />
      </section>

      <section className="card">
        <h2>Source health (trend desk)</h2>
        <p className="small secondary">Status from the last scan. "missing" means no key or no data source; "down" means the source failed and the scout said so in its output; "capped" means counts are lower bounds.</p>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Source</th><th>Status</th><th>What it measures</th><th>Last check</th><th>Detail</th></tr></thead>
            <tbody>
              {sources.map((s) => {
                const x = h.get(s.id);
                const st = x?.status ?? (s.configured(process.env) ? "not checked yet" : "missing");
                return <tr key={s.id}><td>{s.label}</td><td><span className={`tag ${st.split(" ")[0]}`}>{st}</span></td><td className="small secondary">{s.about}</td><td className="small">{x ? toEt(new Date(x.checkedAt)).date : "—"}</td><td className="small muted">{x?.detail ?? ""}</td></tr>;
              })}
              {(() => {
                const x = h.get("options");
                const st = x?.status ?? "not checked yet";
                return <tr key="options"><td>Options pricing (Alpaca)</td><td><span className={`tag ${st.split(" ")[0]}`}>{st}</span></td><td className="small secondary">For the "how to trade it" note only: at-the-money implied volatility 20–60 days out vs the stock&apos;s 20-day realized volatility. Indicative, 15-minute-delayed feed; not evidence, never tracked.</td><td className="small">{x ? toEt(new Date(x.checkedAt)).date : "—"}</td><td className="small muted">{x?.detail ?? ""}</td></tr>;
              })()}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>Source health (everything else a page relies on)</h2>
        <p className="small secondary">Each reader and background job reports here when it runs. &quot;down&quot;: it failed, with the reason. &quot;stale&quot;: it has not reported for longer than it should. Home lists every one that is down or stale.</p>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Source</th><th>Status</th><th>What relies on it</th><th>Last report</th><th>Detail</th></tr></thead>
            <tbody>
              {watchedHealth(health, new Date()).map((w) => <tr key={w.source}><td>{w.label}</td><td><span className={`tag ${w.status === "stale" ? "down" : w.status.split(" ")[0]}`}>{w.status}</span></td><td className="small secondary">{w.about}</td><td className="small">{w.checkedAt ? etLabelAgo(w.checkedAt, true) : "—"}</td><td className="small muted">{(w.detail ?? "").slice(0, 160)}</td></tr>)}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>Versions and frozen rules</h2>
        <p className="small secondary">A version is the sha256 of the model, effort, prompt, reply schema, gates, source list and baseline universe. Changing any of them starts a new version. Never tune the prompt on the version being scored.</p>
        <ul className="small">{versions.map((v) => <li key={v.id}>v{v.id} · {v.model} · {v.effort} · {v.hash.slice(0, 16)} · since {toEt(new Date(v.createdAt)).date}</li>)}{versions.length === 0 && <li className="muted">No version yet (created on the first model call).</li>}</ul>
        <p className="small secondary">Gates: materiality under {SCOUT.minRevenueSharePct}% of revenue or no estimate = logged, not promoted; stock up more than {SCOUT.lateStockMove30dPct}% in 30 days or more than {SCOUT.lateNewsStories30d} mainstream stories in 30 days = late. Candidate rule: at least {SCOUT.minAcceleratingSources} sources up {SCOUT.minChangeVs12m * 100}% or more against their 12-month base, or an event's odds moving {SCOUT.minOddsMovePoints}+ points in a week; {SCOUT.candidateCooldownDays}-day cooldown per term.</p>
      </section>

      <section className="card">
        <h2>Your reactions</h2>
        <p className="small secondary">Thumbs up and down from the cards and stories, newest first. They are used: the discovery desk and the story desk are shown the latest 12 of each kind, with your notes, every time they choose what to send to research, so a thumbs-down on a kind of idea makes them propose fewer like it. They do not change how a card is written, gated or scored once an idea is researched.</p>
        <ul className="small">{feedback.map((f) => <li key={f.id}>{f.vote === "up" ? "👍" : "👎"} {f.about}{f.note ? <span className="muted"> — “{f.note}”</span> : null}</li>)}{feedback.length === 0 && <li className="muted">None yet.</li>}</ul>
      </section>

      <section className="card">
        <h2>Connections and keys</h2>
        <p className="small secondary">Whether each setting is present. Values are never shown.{keyCheck ? <> Investigation keys last tested <span suppressHydrationWarning>{etLabelAgo(keyCheck.at)}</span>.</> : null}</p>
        <TestKeys />
        <div className="table-wrap"><table><thead><tr><th>Variable</th><th>Set</th><th>For</th></tr></thead>
          <tbody>{env.map((e) => <tr key={e.key}><td><code>{e.key}</code>{e.required && <span className="tag">required</span>}</td><td className={e.set ? (tested.get(e.key)?.status === "failed" ? "neg" : "pos") : e.required ? "neg" : "muted"}>{e.set ? "yes" : "no"}{e.set && tested.get(e.key) && <div className="small" title={keyCheck ? `tested ${keyCheck.at}` : ""}>{tested.get(e.key)!.status === "works" ? `works: ${tested.get(e.key)!.detail}` : tested.get(e.key)!.status === "failed" ? `failed: ${tested.get(e.key)!.detail}` : ""}</div>}</td><td className="small secondary">{e.group}</td></tr>)}</tbody></table></div>
      </section>

      <section className="card">
        <h2>Recent runs</h2>
        <div className="table-wrap"><table><thead><tr><th>Started</th><th>Job</th><th>Status</th><th>Detail</th></tr></thead>
          <tbody>{collapseRuns(runs).map(({ r, n, from }) => <tr key={r.id}><td className="small">{etLabelAgo(r.startedAt)}{n > 1 ? <div className="muted">back to {etLabelAgo(from, true)}</div> : null}</td><td>{r.action}{n > 1 ? <span className="small muted"> ×{n}</span> : null}</td><td><span className={`tag ${r.status === "ok" ? "ok" : r.status === "error" ? "error" : "capped"}`}>{r.status}</span></td><td className="small muted">{r.error ?? summarize(r.detail)}</td></tr>)}{runs.length === 0 && <tr><td colSpan={4} className="muted">No runs yet. Vercel cron calls /api/cron/daily at midday on weekdays and /api/cron/track after the close.</td></tr>}</tbody></table></div>
      </section>
    </>
  );
}

/** Consecutive runs of the same job with the same outcome read as one row ("stories ×12, skipped"). */
function collapseRuns<T extends { id: number; action: string; status: string; startedAt: string; error: string | null; detail: unknown }>(runs: T[]): Array<{ r: T; n: number; from: string }> {
  const out: Array<{ r: T; n: number; from: string }> = [];
  for (const r of runs) {
    const prev = out.at(-1);
    if (prev && prev.r.action === r.action && prev.r.status === r.status && (prev.r.error ?? summarize(prev.r.detail)) === (r.error ?? summarize(r.detail))) {
      prev.n++;
      prev.from = r.startedAt;
    } else out.push({ r, n: 1, from: r.startedAt });
  }
  return out;
}

function summarize(d: unknown): string {
  if (!d || typeof d !== "object") return "";
  const o = d as Record<string, unknown>;
  const parts: string[] = [];
  if (Array.isArray(o.measured)) parts.push(`${o.measured.length} terms measured`);
  if (Array.isArray(o.researched)) parts.push(`${o.researched.length} researched`);
  if (o.discovery && typeof o.discovery === "object") parts.push(`discovery: ${(o.discovery as { headlinesRead: number }).headlinesRead} headlines, ${((o.discovery as { proposed: unknown[] }).proposed ?? []).length} proposed`);
  if (typeof o.digest === "string") parts.push(`digest: ${o.digest}`);
  if (typeof o.barsWritten === "number") parts.push(`${o.barsWritten} bars`);
  if (Array.isArray(o.detected)) parts.push(`${typeof o.headlinesRead === "number" ? `${o.headlinesRead.toLocaleString("en-US")} headlines read${typeof o.fromStream === "number" ? ` (${o.fromStream.toLocaleString("en-US")} from the news stream)` : ""}, ` : ""}${o.detected.length} stories, ${(o.researched as unknown[]).length} trades researched${typeof o.nearest === "string" && !o.detected.length ? ` · ${o.nearest}` : ""}`);
  if (o.stories && typeof o.stories === "object" && Array.isArray((o.stories as { detected?: unknown[] }).detected)) parts.push(`stories: ${(o.stories as { detected: unknown[] }).detected.length} detected`);
  if (Array.isArray(o.entered)) parts.push(`${o.entered.length} entered, ${(o.exited as unknown[]).length} exited, ${o.open} open`);
  if (typeof o.stoppedEarly === "string") parts.push(o.stoppedEarly);
  if (typeof o.pass === "number" && (o.pass > 1 || o.more === true)) parts.push(`pass ${o.pass}${o.more === true ? "; continues in the next pass" : ""}`);
  if (typeof o.reason === "string") parts.push(o.reason);
  // Why a run was skipped (an already-researched story, the AI cap, a source down), in the run's own words.
  if (typeof o.error === "string" && o.error) parts.push(`why: ${o.error}`);
  return parts.join(" · ");
}
