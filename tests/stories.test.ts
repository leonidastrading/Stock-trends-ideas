import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MarketData, NewsItem } from "@/lib/alpaca";
import { query, setQuerierForTests } from "@/lib/db";
import type { CallModel } from "@/lib/scout/llm";
import { buildStoryPrompt, detectStories, nearestStories, parseStoryTriage, runStories, STORY_JSON_SCHEMA, premiumSince, STORY_SYSTEM_PROMPT, storyTerm, takeoverTalk } from "@/lib/scout/stories";
import * as store from "@/lib/scout/store";
import { sampleCard } from "./card.test";

let id = 0;
const n = (headline: string, symbols: string[], main = true, summary = ""): NewsItem => ({ id: ++id, ts: "2026-11-13T10:00:00Z", headline, summary, symbols, source: main ? "reuters" : "wire", url: main ? "https://www.reuters.com/x" : "https://wire.example/x" });

describe("story detection", () => {
  it("finds a ticker story from shock wording with mainstream coverage, and a macro story from headlines with no ticker", () => {
    const items = [
      n("Nvidia board weighs ousting CEO Huang after scandal", ["NVDA"]), n("Nvidia CEO Jensen Huang under investigation", ["NVDA"]), n("Nvidia shares slide as board meets", ["NVDA"]), n("Analyst keeps Nvidia rating", ["NVDA"], false),
      n("Apple launches new iPad", ["AAPL"]), n("Apple iPad reviews", ["AAPL"]), n("Apple ships iPad", ["AAPL"]),
      ...Array.from({ length: 7 }, (_, i) => n(`Iran war: missile strikes hit oil facilities, day ${i}`, [])),
      n("Sector roundup", ["A", "B", "C", "D", "E", "F", "G"]),
    ];
    const s = detectStories(items);
    expect(s.map((x) => x.key)).toEqual(["macro:war", "NVDA"]);
    expect(s[1]).toMatchObject({ stories: 4, mainstream: 3, shockHits: 2 });
    expect(s[0].symbols).toEqual([]);
  });
  it("says which tickers came closest when nothing qualifies", () => {
    const items = [n("Avis update", ["CAR"], false), n("Avis sued over fees", ["CAR"], false), n("Hertz update", ["HTZ"], false)];
    expect(detectStories(items)).toEqual([]);
    expect(nearestStories(items)).toMatch(/^closest: CAR 2 headlines \(0 mainstream, 1 with shock wording\); HTZ 1 headlines/);
    expect(nearestStories([])).toBe("no headlines");
    expect(nearestStories([n("World news", [])])).toBe("no headline carried a ticker");
  });
  it("a coverage spike against the ticker's daily average counts even without shock words", () => {
    const items = Array.from({ length: 9 }, (_, i) => n(`Avis update ${i}`, ["CAR"], i < 4));
    expect(detectStories(items).map((x) => x.key)).toEqual([]);
    expect(detectStories(items, { dailyAvg: { CAR: 2 } }).map((x) => x.key)).toEqual(["CAR"]);
  });
  it("prompt, parse and schema", () => {
    const [s] = detectStories([n("Reddit traffic falls as Google AI answers more queries", ["RDDT"]), n("Reddit probe into traffic drop", ["RDDT"]), n("Reddit shares slide", ["RDDT"]), n("Reddit faces lawsuit over data", ["RDDT"])]);
    const p = buildStoryPrompt([s], "2026-11-13");
    expect(p).toMatch(/## RDDT — RDDT: 4 headlines, 4 mainstream/);
    expect(JSON.stringify(STORY_JSON_SCHEMA)).not.toMatch(/"(minItems|maxItems|minimum|maximum|pattern)":/);
    const t = parseStoryTriage(JSON.stringify({ stories: [{ key: "RDDT", summary: "s", skip: false, skip_reason: "", trades: [{ ticker: "rddt", direction: "short", role: "direct", horizon_days: 20, thesis: "t", why_not_priced: "w", invalidation: "i" }] }] }));
    expect(t.stories[0].trades[0].ticker).toBe("RDDT");
    expect(() => parseStoryTriage("[]")).toThrow(/validation/);
    const lenient = parseStoryTriage(JSON.stringify({ stories: [
      { key: "A", summary: "s", skip: false, skip_reason: "", trades: [{ ticker: "$brk-b", direction: "long", role: "direct", horizon_days: 5, thesis: "t", why_not_priced: "w", invalidation: "i" }, { ticker: "RDSA.AS", direction: "long", role: "second_order", horizon_days: 5, thesis: "t", why_not_priced: "w", invalidation: "i" }] },
      { key: "B", summary: "s", skip: false, skip_reason: "", trades: [{ ticker: "TSMC TAIWAN", direction: "long", role: "direct", horizon_days: 5, thesis: "t", why_not_priced: "w", invalidation: "i" }] },
    ] }));
    expect(lenient.stories[0].trades.map((t) => t.ticker)).toEqual(["BRK.B"]);
    expect(lenient.stories[1]).toMatchObject({ skip: true, skip_reason: /no US-listed ticker/ });
    expect(lenient.dropped).toEqual(["A: RDSA.AS", "B: TSMC TAIWAN"]);
    expect(storyTerm("RDDT", "GOOGL")).toBe("story: RDDT → GOOGL");
  });
});

describe("story desk end to end", () => {
  let pg: PGlite;
  beforeAll(() => {
    pg = new PGlite();
    setQuerierForTests({ query: async (text, params) => (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[] });
  });
  afterAll(() => setQuerierForTests(null));

  it("detects, lays out trades, researches each as an event card, and does not repeat a story within 3 days", async () => {
    const items = [n("UnitedHealth CEO shot in Manhattan", ["UNH"]), n("UnitedHealth CEO killed; police investigate", ["UNH"]), n("UnitedHealth shares fall after CEO death", ["UNH"]), n("Insurers face scrutiny after UnitedHealth shooting", ["UNH", "CI", "ELV"])];
    const data: MarketData = {
      getNews: async (symbols) => (symbols.length ? [] : items),
      getDailyBars: async (symbols) => symbols.map((symbol) => ({ symbol, date: "2026-11-12", o: 100, h: 101, l: 99, c: 100, v: 1 })),
      getCalendar: async () => [],
    };
    const purposes: string[] = [];
    const callModel: CallModel = async ({ purpose, user }) => {
      purposes.push(purpose ?? "research");
      if (purpose === "stories") {
        expect(user).toMatch(/## UNH/);
        return { text: JSON.stringify({ stories: [{ key: "UNH", summary: "CEO killed; policy scrutiny likely", skip: false, skip_reason: "", trades: [
          { ticker: "UNH", direction: "short", role: "direct", horizon_days: 30, thesis: "scrutiny", why_not_priced: "slow burn", invalidation: "no policy response" },
          { ticker: "CI", direction: "short", role: "second_order", horizon_days: 30, thesis: "sector read-across", why_not_priced: "not in headlines", invalidation: "no spillover" },
        ] }] }), stopReason: "end_turn", modelServed: "m", usage: { input_tokens: 10, output_tokens: 10 }, costUsd: 0.01 };
      }
      expect(user).toMatch(/Story desk context/);
      expect(user).toMatch(/Desk classification: new news, fundamental, simple/);
      expect(user).toMatch(/a follow: riding the information/);
      const ticker = /trade \([^)]*\): short (\w+)/.exec(user)![1];
      const t = sampleCard().tickers[0];
      return { text: JSON.stringify(sampleCard({ kind: "event", direction: "short", title: `${ticker} after the shooting`, tickers: [{ ...t, symbol: ticker, sector: "health_care" }] })), stopReason: "end_turn", modelServed: "m", usage: { input_tokens: 10, output_tokens: 10 }, costUsd: 0.02 };
    };
    const deps = { data, sources: [], callModel, now: new Date("2026-11-13T12:00:00Z"), env: {} as NodeJS.ProcessEnv };
    const r = await runStories(deps);
    expect(r.headlinesRead).toBe(4);
    expect(r.detected.map((d) => d.key)).toEqual(["UNH"]);
    expect(r.researched.map((x) => x.outcome)).toEqual(["card: promoted", "card: promoted"]);
    expect(purposes).toEqual(["stories", "research", "research"]);
    const cards = await store.allCards();
    expect(cards.map((c) => [c.kind, c.direction, c.primaryTicker])).toEqual([["event", "short", "UNH"], ["event", "short", "CI"]]);
    expect((await store.getTrack(cards[1].id))?.sectorEtf).toBe("XLV");
    expect((await store.tickerDailyAverages("2026-11-01", "2026-11-14"))).toEqual({}); // needs 5 days of history first

    const again = await runStories(deps);
    expect(again.error).toMatch(/researched in the last 3 days/);
    expect(purposes).toHaveLength(3);
  });

  it("an institution acting the next day is stage 2: read at once despite the cooldown, with the earlier stage and an options read", async () => {
    const events = await store.storyEventsSince("2026-11-01");
    expect(events.map((e) => [e.key, e.etDate, e.stage])).toEqual([["UNH", "2026-11-13", 1]]);
    await expect(query(`UPDATE story_events SET summary = 'x'`)).rejects.toThrow(); // append-only

    // From 13 Dec 2026 a stage card on the same side is a repeat while the first card is still held, so the first
    // call is closed here: the test is about reading the new stage.
    await query(`UPDATE tracks SET exit_date = '2026-11-13'`);
    // The next morning's headlines (after the desk's first read): an institution acting in them is a new stage.
    const next = [n("Three House committees ask UnitedHealth for a briefing on claim denials", ["UNH"]), n("Senators press UnitedHealth after CEO killing", ["UNH"])].map((x) => ({ ...x, ts: "2026-11-14T13:00:00Z" }));
    const prompts: string[] = [];
    const data: MarketData = {
      getNews: async (symbols) => (symbols.length ? [] : next),
      getDailyBars: async (symbols) => symbols.flatMap((symbol) => Array.from({ length: 25 }, (_, i) => ({ symbol, date: `2026-10-${String(i + 1).padStart(2, "0")}`, o: 100, h: 101, l: 99, c: 100 + (i % 2), v: 1 }))),
      getCalendar: async () => [],
      getOptionSnapshots: async () => ({ UNH261218C00100000: { impliedVolatility: 0.45 }, UNH261218C00101000: { impliedVolatility: 0.47 } }),
    };
    const callModel: CallModel = async ({ purpose, user }) => {
      prompts.push(`${purpose}: ${user}`);
      if (purpose === "stories") return { text: JSON.stringify({ stories: [{ key: "UNH", summary: "Congress now involved: briefing requested", skip: false, skip_reason: "", trades: [{ ticker: "UNH", direction: "short", role: "reaction", horizon_days: 30, thesis: "hearings ahead", why_not_priced: "process just started", invalidation: "briefing goes nowhere" }] }] }), stopReason: "end_turn", modelServed: "m", usage: { input_tokens: 10, output_tokens: 10 }, costUsd: 0.01 };
      const t = sampleCard().tickers[0];
      return { text: JSON.stringify(sampleCard({ kind: "event", direction: "short", tickers: [{ ...t, symbol: "UNH", sector: "health_care" }] })), stopReason: "end_turn", modelServed: "m", usage: { input_tokens: 10, output_tokens: 10 }, costUsd: 0.02 };
    };
    const deps = { data, sources: [], callModel, now: new Date("2026-11-14T15:00:00Z"), env: {} as NodeJS.ProcessEnv };
    const r = await runStories(deps);
    expect(r.detected).toEqual([expect.objectContaining({ key: "UNH", stage: 2 })]);
    expect(prompts[0]).toMatch(/Stage 2 of a story first seen 2026-11-13/);
    expect(prompts[0]).toMatch(/earlier, 2026-11-13 \(stage 1\): CEO killed; policy scrutiny likely/);
    expect(r.researched).toEqual([expect.objectContaining({ term: "story: UNH (stage 2) → UNH", outcome: expect.stringMatching(/^card: /) })]);
    expect(prompts[1]).toMatch(/Earlier stages:\n- 2026-11-13 \(stage 1\)/);
    expect(prompts[1]).toMatch(/Options pricing .*implied volatility 46%/);
    expect((await store.allHealth()).find((h) => h.source === "options")?.status).toBe("ok");
    expect((await store.storyEventsSince("2026-11-01")).map((e) => e.stage)).toEqual([1, 2]);

    const same = await runStories(deps);
    expect(same.researched).toEqual([]); // stage read once a day
    expect(prompts.filter((p) => p.startsWith("stories:"))).toHaveLength(1);
  });

  it("coverage growing every weekday makes a known story 'building': read again with no institution acting, with public attention", async () => {
    for (const [date, n] of [["2026-11-10", 1], ["2026-11-11", 2], ["2026-11-12", 3], ["2026-11-16", 9]] as const) await query(`INSERT INTO ticker_news_daily (date, symbol, stories, mainstream) VALUES ($1, 'UNH', $2, 1) ON CONFLICT DO NOTHING`, [date, n]);
    const quiet = [n("Readers share UnitedHealth claim stories by the thousands", ["UNH"]), n("UnitedHealth anger spreads online", ["UNH"])];
    const prompts: string[] = [];
    const wiki = (async (url: string) => {
      if (url.includes("list=search")) return new Response(JSON.stringify({ query: { search: [{ title: "UnitedHealth Group" }] } }));
      return new Response(JSON.stringify({ items: [{ timestamp: "2026101500", views: 3000 }, { timestamp: "2026101600", views: 3000 }, { timestamp: "2026101700", views: 3000 }, { timestamp: "2026101800", views: 3000 }, { timestamp: "2026101900", views: 3000 }, { timestamp: "2026102000", views: 3000 }, { timestamp: "2026102100", views: 3000 }, { timestamp: "2026111600", views: 30000 }] }));
    }) as unknown as typeof fetch;
    const data: MarketData = { getNews: async (symbols) => (symbols.length ? [] : quiet), getDailyBars: async () => [], getCalendar: async () => [] };
    const callModel: CallModel = async ({ purpose, user }) => {
      prompts.push(`${purpose}: ${user}`);
      if (purpose === "stories") return { text: JSON.stringify({ stories: [{ key: "UNH", summary: "Public anger at insurers keeps growing", company: "UnitedHealth Group", people: [], skip: false, skip_reason: "", trades: [{ ticker: "UNH", direction: "short", role: "reaction", horizon_days: 30, thesis: "anger forces a political response", why_not_priced: "no bill yet", invalidation: "coverage fades" }] }] }), stopReason: "end_turn", modelServed: "m", usage: { input_tokens: 10, output_tokens: 10 }, costUsd: 0.01 };
      const t = sampleCard().tickers[0];
      return { text: JSON.stringify(sampleCard({ kind: "event", direction: "short", tickers: [{ ...t, symbol: "UNH", sector: "health_care" }] })), stopReason: "end_turn", modelServed: "m", usage: { input_tokens: 10, output_tokens: 10 }, costUsd: 0.02 };
    };
    const r = await runStories({ data, sources: [], callModel, now: new Date("2026-11-17T15:00:00Z"), env: {} as NodeJS.ProcessEnv, fetchImpl: wiki });
    expect(r.detected).toEqual([expect.objectContaining({ key: "UNH", stage: null, building: true })]);
    expect(prompts[0]).toMatch(/UNH coverage 2 → 3 → 4 → 9 stories\/day over the last 4 weekdays \(up 4 days in a row: building\)\. What will this growing attention force/);
    expect(prompts[0]).toMatch(/Building story, first seen 2026-11-13/);
    expect(r.researched).toEqual([expect.objectContaining({ term: "story: UNH (building) → UNH" })]);
    expect(r.triage[0].attention).toEqual([expect.stringMatching(/^Wikipedia "UnitedHealth Group": 30k views on 2026-11-16 vs 3,000\/day .*\(10\.0x\)/)]);
    const ev = (await store.storyEventsSince("2026-11-17"))[0];
    expect(ev).toMatchObject({ key: "UNH", stage: 2, company: "UnitedHealth Group" });
  });
});

describe("private-company liquidity events", () => {
  it("an IPO filing about a private company is a story even with no ticker and modest volume, and discovery lists it", async () => {
    const { summarizeNews } = await import("@/lib/scout/discovery");
    const items = [
      n("Anthropic files publicly for IPO, sets price range", []), n("Anthropic IPO: what the S-1 shows", []), n("Small biotech prices $20 million offering", [], false),
      n("Zoom shares jump as Anthropic files to go public", ["ZM"]),
    ];
    const s = detectStories(items);
    expect(s.map((x) => x.key)).toContain("macro:ipo");
    expect(s.find((x) => x.key === "macro:ipo")!.headlines.map((h) => h.headline)).toContain("Anthropic files publicly for IPO, sets price range");
    expect(summarizeNews(items).deals.map((d) => d.headline)).toEqual(expect.arrayContaining(["Anthropic IPO: what the S-1 shows", "Zoom shares jump as Anthropic files to go public"]));
  });
});

describe("story freshness", () => {
  it("lists the freshest story first and headlines newest first, with full timestamps", () => {
    const at = (h: string, ts: string, symbols: string[]) => ({ ...n(h, symbols), ts });
    const items = [
      at("Old: Nvidia CEO ousted", "2026-11-13T08:00:00Z", ["NVDA"]), at("Old: Nvidia probe", "2026-11-13T09:00:00Z", ["NVDA"]), at("Old: Nvidia scandal", "2026-11-13T09:30:00Z", ["NVDA"]),
      at("Microsoft outage hits Teams", "2026-11-13T14:00:00Z", ["MSFT"]), at("Microsoft outage spreads", "2026-11-13T15:00:00Z", ["MSFT"]), at("Microsoft probe of outage", "2026-11-13T16:30:00Z", ["MSFT"]),
    ];
    const s = detectStories(items);
    expect(s.map((x) => x.key)).toEqual(["MSFT", "NVDA"]);
    expect(s[0].latest).toBe("2026-11-13T16:30:00Z");
    expect(s[0].headlines[0].headline).toBe("Microsoft probe of outage");
    expect(buildStoryPrompt(s, "2026-11-13")).toMatch(/- 16:30Z \[reuters · MSFT\] Microsoft probe of outage/);
  });
  it("formats ET timestamps", async () => {
    const { fmtEt } = await import("@/lib/time");
    expect(fmtEt("2026-11-13T19:14:00Z")).toBe("Nov 13, 2:14 PM ET");
    expect(fmtEt("nonsense")).toBe("");
  });
});

describe("takeover talk: one credible report is the story", () => {
  it("knows talk of a sale from a signed deal and from boilerplate (headlines from the live feed)", () => {
    for (const h of [
      "Ambarella in Final-Stage Acquisition Talks With NXP Semiconductors",
      "Exclusive: Chipmaker explores sale after takeover interest, sources say",
      "Warner rejects $2 billion takeover bid from rival",
      "Retailer said to weigh a sale of the company",
      "Software maker draws buyout interest from private equity firms",
      "Paramount makes hostile bid for Warner Bros",
    ]) expect(takeoverTalk(h), h).toBe(true);
    for (const h of [
      "MISTRAS Group, Inc. Stockholders Approve Acquisition by H.I.G. Capital",
      "Merck KGaA Commences Tender Offer for Rapid Micro Biosystems",
      "Coign Capital Advisors LLC Acquires Shares of Vertex Pharmaceuticals Incorporated",
      "SunScout Holding Limited to Acquire BestMow Robotic Mower Technology and Assets",
      "Georgia Ports Authority Endorses Union Pacific-Norfolk Southern Merger",
      "Bold Eagle Acquisition Corp. files 8-K: material agreement",
      "Local Bounti Corporation/DE files 8-K: material agreement; acquisition or sale completed",
      "SHAREHOLDER ALERT: law firm investigates the proposed acquisition of Acme, considers whether the offer is fair",
      "Automaker in talks with union over pay",
      "Chipmaker in talks to supply processors to phone maker",
      "Acme agrees to acquire Widget Co in $3 billion deal",
      "Oppenheimer and Fubon Adjust Price Targets for Marvell Technology",
    ]) expect(takeoverTalk(h), h).toBe(false);
  });

  it("a single report from a trusted source is a story for the target and the buyer; a wire rumour alone is not", () => {
    const report = n("Ambarella in Final-Stage Acquisition Talks With NXP Semiconductors", ["AMBA", "NXPI"]);
    const s = detectStories([report, n("Apple launches new iPad", ["AAPL"])]);
    expect(s.map((x) => x.key).sort()).toEqual(["AMBA", "NXPI"]);
    expect(s[0]).toMatchObject({ takeover: 1, stories: 1, mainstream: 1 });
    expect(s[0].headlines[0].headline).toMatch(/Final-Stage Acquisition Talks/);
    expect(detectStories([n("Ambarella in Final-Stage Acquisition Talks With NXP Semiconductors", ["AMBA", "NXPI"], false)])).toEqual([]);
    // A sector round-up that happens to use the words is not about one company.
    expect(detectStories([n("Chip stocks: who is in takeover talks this week", ["A", "B", "C", "D"])])).toEqual([]);
  });

  it("tells the model it is talk, not a deal, and when the company reports", () => {
    const [amba] = detectStories([n("Ambarella in Final-Stage Acquisition Talks With NXP Semiconductors", ["AMBA"])]);
    amba.earnings = "AMBA reports earnings on 2026-11-24 (after close), in 5 days: before any deal can be signed.";
    const p = buildStoryPrompt([amba], "2026-11-19");
    expect(p).toMatch(/takeover or sale talk reported \(not a signed deal\)/);
    expect(p).toMatch(/AMBA reports earnings on 2026-11-24 \(after close\), in 5 days/);
    expect(STORY_SYSTEM_PROMPT).toMatch(/Takeover or sale talk/);
    expect(STORY_SYSTEM_PROMPT).toMatch(/loses the premium and the miss together/);
  });
});

describe("is there a takeover premium to fade? (card #394, Ashland)", () => {
  const bar = (symbol: string, date: string, c: number) => ({ symbol, date, c });
  // Fri Nov 20, Mon Nov 23, Tue Nov 24.
  const ash = [bar("ASH", "2026-11-19", 74), bar("ASH", "2026-11-20", 72), bar("ASH", "2026-11-23", 69.7), bar("ASH", "2026-11-24", 69.55)];
  const spy = [bar("SPY", "2026-11-19", 600), bar("SPY", "2026-11-20", 598), bar("SPY", "2026-11-23", 590), bar("SPY", "2026-11-24", 592)];

  it("measures from the close before the first report: a Sunday-night report from Friday's close", () => {
    const r = premiumSince("ASH", "2026-11-23T02:02:00Z", [...ash, ...spy])!; // Sunday 9:02 PM ET
    expect(r.pct).toBeCloseTo(-3.4, 1);
    expect(r.spyPct).toBeCloseTo(-1, 1);
    expect(r.line).toMatch(/Since the close before the first takeover report \(2026-11-22\), ASH is -3\.4% against SPY -1%: little or no takeover premium/);
  });
  it("a report during the day is measured from the day before, and a real jump is called a premium", () => {
    const amba = [bar("AMBA", "2026-11-18", 33), bar("AMBA", "2026-11-19", 45), bar("AMBA", "2026-11-23", 55.5)];
    const r = premiumSince("AMBA", "2026-11-19T15:30:00Z", [...amba, ...spy])!; // 10:30 AM ET
    expect(r.pct).toBeCloseTo(68.2, 1);
    expect(r.line).toMatch(/about \d+(\.\d)? points of takeover premium are in the price/);
  });
  it("says nothing without prices before and after the report", () => {
    expect(premiumSince("ASH", "2026-11-25T02:00:00Z", ash)).toBeNull();
    expect(premiumSince("ZZZ", "2026-11-23T02:02:00Z", spy)).toBeNull();
  });
  it("shows the model the reports and the move, and tells it what no premium means", () => {
    const [s] = detectStories([n("Evonik Reportedly Abandons Potential Acquisition Plans for Ashland", ["ASH"])]);
    expect(s.takeover).toBe(1);
    s.talkLog = ['2026-11-22 "Clariant and CD&R Reportedly in Talks to Acquire Ashland"', '2026-11-24 "Evonik Reportedly Abandons Potential Acquisition Plans for Ashland"'];
    s.premium = premiumSince("ASH", "2026-11-23T02:02:00Z", [...ash, ...spy])!.line;
    const p = buildStoryPrompt([s], "2026-11-24");
    expect(p).toMatch(/Takeover reports on ASH in the last 30 days, oldest first: 2026-11-22 "Clariant and CD&R/);
    expect(p).toMatch(/little or no takeover premium is in the price/);
    expect(STORY_SYSTEM_PROMPT).toMatch(/has nothing to earn/);
  });
});
