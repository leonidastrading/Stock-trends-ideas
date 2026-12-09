/**
 * Inbox results, as finely as the data allows: every idea stored from every file (inbox_idea_results), grouped by bot,
 * author, kind of source, cited platform and domain, file, idea kind, direction, how it was read and more. Each group
 * runs the whole funnel (ideas → researched → cards → promoted → tracked → closed) and the paper result, against SPY
 * on the Scoreboard's $1,000 stake. A card two ideas were merged into counts once per group. Pure.
 */
import { canonBot } from "./card-files";
import type { IdeaResult } from "./scoring";

export interface IdeaRec {
  id: number; filePath: string; fileSha: string | null; fileName: string; fileExt: string; bot: string; readAt: string; via: string; docKind: string | null;
  ideaNo: number; mergedInto: number | null; term: string; kind: string | null; tickers: string[]; direction: string | null; catalystDate: string | null; horizonDays: number | null;
  confirmed: string | null; author: string | null; authorKey: string | null; sourceType: string | null; sourceTypes: string[]; sourceDomains: string[]; publishedAt: string | null; recorded: string;
  cardId: number | null; cardStatus: string | null; lastOutcome: string | null; lastReason: string | null;
}

const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const str = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

/** Pure: one row of the inbox_idea_results view. */
export function toIdeaRec(r: Record<string, unknown>): IdeaRec {
  return {
    id: Number(r.id), filePath: String(r.file_path), fileSha: str(r.file_sha), fileName: String(r.file_name ?? ""), fileExt: String(r.file_ext ?? ""), bot: canonBot(String(r.bot ?? "")),
    readAt: r.read_at ? new Date(r.read_at as string).toISOString() : "", via: String(r.via ?? ""), docKind: str(r.doc_kind), ideaNo: Number(r.idea_no), mergedInto: r.merged_into === null || r.merged_into === undefined ? null : Number(r.merged_into),
    term: String(r.term ?? ""), kind: str(r.kind), tickers: arr(r.tickers), direction: str(r.direction), catalystDate: str(r.catalyst_date), horizonDays: r.horizon_days === null || r.horizon_days === undefined ? null : Number(r.horizon_days),
    confirmed: str(r.confirmed), author: str(r.author), authorKey: str(r.author_key), sourceType: str(r.source_type), sourceTypes: arr(r.source_types), sourceDomains: arr(r.source_domains), publishedAt: str(r.published_at), recorded: String(r.recorded ?? ""),
    cardId: r.card_id === null || r.card_id === undefined ? null : Number(r.card_id), cardStatus: str(r.card_status), lastOutcome: str(r.last_outcome), lastReason: str(r.last_reason),
  };
}

export interface FunnelRow {
  key: string; ideas: number; merged: number; researched: number; cards: number; promoted: number; late: number; held: number; rejected: number; errors: number; queued: number; leftOut: number;
  tracked: number; closed: number; wins: number; hitRate: number | null; meanExcess: number | null; medianExcess: number | null; banked: number; inPlay: number;
}

const STAKE = 1000;

/** The outcome stored for an idea that did not fit the Inbox format, so it was never researched (the reason says what was wrong). */
export const LEFT_OUT = "left out";

/** Pure: what became of one idea, in one word. */
export function fate(i: IdeaRec): "merged" | "card" | "rejected" | "error" | "queued" | "not researched" | "left out" {
  if (i.mergedInto !== null) return "merged";
  if (i.cardId !== null) return "card";
  const o = (i.lastOutcome ?? "").toLowerCase();
  if (o === LEFT_OUT) return LEFT_OUT;
  if (o.startsWith("card")) return "card";
  if (o === "rejected") return "rejected";
  if (o === "error") return "error";
  if (/capped|queued|waiting/.test(o)) return "queued";
  return "not researched";
}

/** Pure: the funnel and paper result for each group; an idea can sit in several groups (keysOf returns them all). */
export function funnel(ideas: IdeaRec[], results: Map<number, IdeaResult>, keysOf: (i: IdeaRec) => string[], minIdeas = 1): FunnelRow[] {
  const groups = new Map<string, IdeaRec[]>();
  for (const i of ideas) for (const k of new Set(keysOf(i).filter(Boolean))) groups.set(k, [...(groups.get(k) ?? []), i]);
  const rows: FunnelRow[] = [];
  for (const [key, list] of groups) {
    if (list.length < minIdeas) continue;
    const f = list.map(fate);
    const cardIds = [...new Set(list.map((i) => i.cardId).filter((x): x is number => x !== null))];
    const statusOf = new Map(list.filter((i) => i.cardId !== null).map((i) => [i.cardId!, i.cardStatus]));
    const res = cardIds.map((id) => results.get(id)).filter((r): r is IdeaResult => !!r && r.excess !== null);
    const closed = res.filter((r) => r.closed);
    const wins = closed.filter((r) => r.excess! > 0).length;
    const xs = closed.map((r) => r.excess!).sort((a, b) => a - b);
    const mid = xs.length ? (xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2) : null;
    rows.push({
      key, ideas: list.length, merged: f.filter((x) => x === "merged").length, researched: f.filter((x) => x === "card" || x === "rejected" || x === "error").length,
      cards: cardIds.length, promoted: cardIds.filter((id) => statusOf.get(id) === "promoted").length, late: cardIds.filter((id) => statusOf.get(id) === "late").length, held: cardIds.filter((id) => statusOf.get(id) === "not_promoted").length,
      rejected: f.filter((x) => x === "rejected").length, errors: f.filter((x) => x === "error").length, queued: f.filter((x) => x === "queued").length, leftOut: f.filter((x) => x === LEFT_OUT).length,
      tracked: res.length, closed: closed.length, wins, hitRate: closed.length ? wins / closed.length : null,
      meanExcess: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null, medianExcess: mid,
      banked: Math.round(closed.reduce((a, r) => a + r.excess! * STAKE, 0)), inPlay: Math.round(res.filter((r) => !r.closed).reduce((a, r) => a + r.excess! * STAKE, 0)),
    });
  }
  return rows.sort((a, b) => b.ideas - a.ideas || a.key.localeCompare(b.key));
}

const horizon = (d: number | null) => (d === null ? "not given" : d <= 5 ? "1-5 days" : d <= 20 ? "6-20 days" : d <= 60 ? "21-60 days" : "61-180 days");
/** Days from the source's publication to the file being read: how fresh the idea was when it reached the scout. */
export function ageBucket(i: IdeaRec): string {
  const p = i.publishedAt ? Date.parse(i.publishedAt.length === 10 ? `${i.publishedAt}T12:00:00Z` : i.publishedAt) : NaN;
  if (!Number.isFinite(p) || !i.readAt) return "publication date not given";
  const d = (Date.parse(i.readAt) - p) / 86400_000;
  return d < 1 ? "under a day old" : d < 3 ? "1-2 days old" : d < 8 ? "3-7 days old" : d < 31 ? "8-30 days old" : "over 30 days old";
}

/** Channels that reach the inbox under more than one name (Vadim, 9 Dec: tradingfraternity is The Stock Market's channel). */
const CHANNEL_ALIAS: Record<string, Record<string, string>> = { youtube: { tradingfraternity: "thestockmarket", realeismanplaybook: "eismanplaybook" }, discord: { itm: "inthemoney", martinshkreli: "shkreli", wallstreetbets: "wsb" } };
/** Discord servers, matched from the start of the name with its dashes removed ("dumb-money" is "dumbmoney"). */
const DISCORD_SERVERS = ["dumbmoney", "inthemoney", "itm", "martinshkreli", "shkreli", "wallstreetbets", "wsb", "meetkevin", "scraper"];
const PLATFORM_NAME: Record<string, string> = { youtube: "YouTube", discord: "Discord", reddit: "Reddit", website: "Website" };

/**
 * Pure: the channel a bot's files come from, so a channel's many file names count together: the platform and the
 * channel, server or subreddit, without the video title, the AI that summarized it (grok, muse) or a numbered part.
 * "youtube-thestockmarket-capex-cycle-is-over-12-8-muse" and "youtube-tradingfraternity" are both "YouTube · thestockmarket".
 */
export function channelOf(bot: string): string {
  const b = bot.trim().toLowerCase();
  const m = b.match(/^(youtube|discord|reddit|website)(?:-(.*))?$/);
  if (!m) return b.replace(/-\d+$/, "") || bot;
  const rest = (m[2] ?? "").replace(/(-(grok|muse|discord|stonks|youtube))+$/, "").replace(/(-\d+)+$/, "");
  let ch = "";
  if (m[1] === "discord") { const flat = rest.replace(/-/g, ""); ch = DISCORD_SERVERS.find((x) => flat.startsWith(x)) ?? rest.split("-")[0]; }
  else ch = rest.split("-")[0];
  ch = CHANNEL_ALIAS[m[1]]?.[ch] ?? ch;
  return `${PLATFORM_NAME[m[1]]} · ${ch && !/^\d+$/.test(ch) ? ch : "channel not named"}`;
}

/** The ways to slice the inbox, in the order the results page shows them. */
export const DIMENSIONS: Array<{ id: string; title: string; about: string; keys: (i: IdeaRec) => string[] }> = [
  { id: "channel", title: "Channel", about: "the bot's files from one channel, server or subreddit counted together, whatever the video title, the AI that summarized it or the part number in the file name", keys: (i) => [channelOf(i.bot)] },
  { id: "bot", title: "Bot", about: "from the file name (YYYY-MM-DD-<bot>.json)", keys: (i) => [i.bot] },
  { id: "author", title: "Author or channel", about: "who made or reported the idea, as the file or the document says (case and a leading @ ignored)", keys: (i) => [i.author ? (i.authorKey ?? i.author) : "not given"] },
  { id: "type", title: "Kind of source", about: "the idea's own source: declared, else read from its link", keys: (i) => [i.sourceType ?? "not given"] },
  { id: "platform", title: "Platforms cited", about: "every platform among the idea's links (an idea citing two counts in both)", keys: (i) => (i.sourceTypes.length ? i.sourceTypes : ["no links"]) },
  { id: "domain", title: "Domains cited", about: "every web domain among the idea's links (shown with 2 or more ideas)", keys: (i) => (i.sourceDomains.length ? i.sourceDomains : ["no links"]) },
  { id: "age", title: "How old the source was", about: "from the source's publication date to the scout reading the file", keys: (i) => [ageBucket(i)] },
  { id: "kind", title: "Kind of idea", about: "the kind the bot or the model gave", keys: (i) => [i.kind ?? "not given"] },
  { id: "direction", title: "Direction proposed", about: "as the idea proposed it (the card can differ)", keys: (i) => [i.direction ?? "none proposed"] },
  { id: "horizon", title: "Horizon given", about: "the days the idea said it needs", keys: (i) => [horizon(i.horizonDays)] },
  { id: "catalyst", title: "Catalyst date given", about: "", keys: (i) => [i.catalystDate ? "with a catalyst date" : "no catalyst date"] },
  { id: "confirmed", title: "Facts marked confirmed", about: "", keys: (i) => [i.confirmed ? "some facts confirmed" : "nothing marked confirmed"] },
  { id: "via", title: "How the file was read", about: "block: the file's own JSON; model: ideas pulled from prose; log: rebuilt from the import log", keys: (i) => [i.via] },
  { id: "ext", title: "File type", about: "", keys: (i) => [i.fileExt || "none"] },
  { id: "dockind", title: "Document kind (from its name)", about: "", keys: (i) => [i.docKind ?? "not named"] },
  { id: "position", title: "Position in the file", about: "the first ideas are meant to be the most concrete", keys: (i) => [i.ideaNo <= 3 ? "ideas 1-3" : i.ideaNo <= 6 ? "ideas 4-6" : "idea 7 or later"] },
  { id: "month", title: "Month read", about: "", keys: (i) => [i.readAt.slice(0, 7)] },
  { id: "file", title: "File and version", about: "", keys: (i) => [`${i.filePath}${i.fileSha ? ` · ${i.fileSha.slice(0, 7)}` : ""}`] },
];
