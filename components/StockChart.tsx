"use client";

import { useEffect, useRef, useState } from "react";
import TvChart from "@/components/TvChart";
import { findThreeB, THREE_B, type Bar, type ThreeB } from "@/lib/market/three-b";

interface BarsReply { symbol: string; bars: Bar[]; raw?: Array<[string, number, number]>; feed?: string; earnings: string[]; next: string | null; nextBasis: string | null; error?: string; name?: string | null; cards?: Array<{ id: number; direction: "long" | "short"; entryDate: string }>; ext?: { price: number; pct: number; label: string; at: string | null } | null }
/**
 * The scout's call on this chart: the paper entry when the trade is open, otherwise the day the card (or theme) was
 * written, priced at that day's close when no price is given.
 */
export interface ChartEntry { date: string | null; price: number | null; direction: "long" | "short"; exitBy?: string | null; exitDate?: string | null; exitPrice?: number | null; exitReason?: string | null; label?: string; cardId?: number; /** Not a trade: a day to point at (the bad-news day on Drift). Drawn as a labelled dot and a thin line, never as "short $x". */ event?: boolean }

const RANGES = [["1M", 31], ["3M", 92], ["6M", 183], ["YTD", 0], ["1Y", 365], ["2Y", 730], ["All", -1]] as const;
type Range = (typeof RANGES)[number][0];
interface Prefs { range: Range; weekly: boolean; ma: number[]; log: boolean; volume: boolean; setup: boolean }
const DEFAULT: Prefs = { range: "6M", weekly: false, ma: [], log: false, volume: true, setup: true };
/** Bumped when the default range changes, so a range remembered before then gives way to the new default once. */
const RANGE_REV = 2;
const PREFS_KEY = "scout-chart-prefs";
const MA_COLORS: Record<number, string> = { 20: "#e8a33d", 50: "#3987e5", 200: "#b36bd9" };

/** A colour from the chart's own box (globals.css .scout-chart keeps the chart's colours as they were before the 13 Dec theme). */
const css = (name: string, fallback: string, el?: Element | null) => getComputedStyle(el ?? document.documentElement).getPropertyValue(name).trim() || fallback;
const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const weekday = (d: string) => ![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
/** Monday of the date's week. */
const weekOf = (d: string) => { const t = new Date(`${d}T12:00:00Z`); return plusDays(d, -((t.getUTCDay() + 6) % 7)); };

/** Pure: daily bars into weekly ones, each dated by its first trading day. */
function toWeekly(bars: Bar[]): Bar[] {
  const out: Bar[] = [];
  let key = "";
  for (const b of bars) {
    const k = weekOf(b[0]);
    const cur = out[out.length - 1];
    if (k !== key || !cur) { out.push([...b] as Bar); key = k; continue; }
    cur[2] = Math.max(cur[2], b[2]); cur[3] = Math.min(cur[3], b[3]); cur[4] = b[4]; cur[5] += b[5];
  }
  return out;
}
const sma = (bars: Bar[], n: number) => bars.map((b, i) => (i + 1 < n ? null : { time: b[0], value: bars.slice(i + 1 - n, i + 1).reduce((a, x) => a + x[4], 0) / n })).filter(Boolean) as Array<{ time: string; value: number }>;

/**
 * The scout's own chart (TradingView's open-source Lightweight Charts, fed with whole-market daily bars), so it can mark
 * what the embedded TradingView chart can't: every earnings release (SEC 8-K item 2.02) as a thin line, the next
 * expected report in its real place on the calendar, the card's paper entry, and the 3b short setup.
 * Ranges, daily or weekly bars, moving averages, log scale and volume are on the toolbar; drawing tools are in the
 * TradingView tab.
 */
/** An extra marker on the chart: an insider's buy (below the line, green) or sale (above, red), or a plain note (a grey dot), with its text. */
export interface ChartMark { date: string; side: "buy" | "sell" | "note"; text: string }

export default function StockChart({ symbol, tvSymbol, height = 680, entry, line = false, marks: extraMarks, tvOnly = false, card = false }: { symbol: string; tvSymbol: string; height?: number; entry?: ChartEntry; line?: boolean; marks?: ChartMark[]; tvOnly?: boolean; /** On a thesis card: opens on daily bars (the last six months), and remembers its settings apart from the other charts. */ card?: boolean }) {
  // Currencies, gold and crypto have no US stock prices for the scout chart: TradingView only.
  const [tab, setTab] = useState<"scout" | "tv">(tvOnly ? "tv" : "scout");
  // On an idea card the chart opens on one year; a range picked on a card before this default gives way to it once.
  const base: Prefs = card ? { ...DEFAULT, weekly: false, range: "1Y" } : DEFAULT;
  const rev = card ? RANGE_REV + 1 : RANGE_REV;
  const prefsKey = card ? `${PREFS_KEY}:card` : PREFS_KEY;
  const [prefs, setPrefs] = useState<Prefs>(base);
  const box = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(false);
  const [res, setRes] = useState<BarsReply | null>(null);
  const [state, setState] = useState<{ error?: string; legend?: string }>({});
  const [setups, setSetups] = useState<ThreeB[]>([]);
  // Shorter on phones (set after the first render, so the server and browser render the same thing).
  const [h, setH] = useState(height);
  useEffect(() => { if (window.matchMedia?.("(max-width: 640px)").matches) setH(Math.min(height, 460)); }, [height]);

  // Remembered per viewer (this browser only).
  useEffect(() => { try { const p = JSON.parse(localStorage.getItem(prefsKey) ?? "null"); if (p) { const { range, rangeRev, ...rest } = p; setPrefs({ ...base, ...rest, ...(rangeRev === rev && range ? { range } : {}) }); } } catch { /* no storage */ } }, []);
  const set = (p: Partial<Prefs>) => setPrefs((old) => { const next = { ...old, ...p }; try { localStorage.setItem(prefsKey, JSON.stringify({ ...next, rangeRev: rev })); } catch { /* no storage */ } return next; });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!("IntersectionObserver" in window)) { setShow(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setShow(true); io.disconnect(); } }, { rootMargin: "300px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!show || res) return;
    fetch(`/api/bars/${encodeURIComponent(symbol)}`).then((r) => r.json() as Promise<BarsReply>).then((r) => {
      if (r.error || !r.bars?.length) { setState({ error: r.error ?? "no price data" }); return; }
      setRes(r);
      setSetups(findThreeB(r.bars, r.raw?.length ? new Map(r.raw.map(([d, c, v]) => [d, { c, v }])) : undefined));
    }).catch(() => setState({ error: "could not load the chart" }));
  }, [show, res, symbol]);

  useEffect(() => {
    if (tab !== "scout" || !res || !host.current) return;
    let dead = false;
    let cleanup = () => {};
    (async () => {
      const lib = await import("lightweight-charts");
      if (dead || !host.current) return;
      const at = host.current;
      const text = css("--text-secondary", "#555", at), grid = css("--grid", "#eee", at), pos = css("--pos", "#067647", at), neg = css("--neg", "#b42318", at), warn = css("--warn", "#b54708", at), accent = css("--accent", "#2a78d6", at), muted = css("--text-muted", "#888", at);
      const bars = prefs.weekly ? toWeekly(res.bars) : res.bars;
      const last = bars[bars.length - 1][0];
      // The bar a date belongs to: its week, the next trading day (a filing made on a weekend), or a future weekday.
      const keyOf = (d: string) => {
        if (prefs.weekly) return bars.find((b) => weekOf(b[0]) === weekOf(d))?.[0] ?? weekOf(d);
        if (d <= last) return bars.find((b) => b[0] >= d)?.[0] ?? d;
        let x = d;
        while (!weekday(x)) x = plusDays(x, 1);
        return x;
      };
      const chart = lib.createChart(host.current, {
        autoSize: true,
        layout: { background: { type: lib.ColorType.Solid, color: "transparent" }, textColor: text, fontSize: 12 },
        grid: { vertLines: { color: grid }, horzLines: { color: grid } },
        rightPriceScale: { borderVisible: false, mode: prefs.log ? lib.PriceScaleMode.Logarithmic : lib.PriceScaleMode.Normal },
        timeScale: { borderVisible: false, fixLeftEdge: true },
        crosshair: { mode: lib.CrosshairMode.Normal },
      });

      // Future trading days up to the next report (and a little room), so a future date sits where it belongs.
      const future: string[] = [];
      const until = res.next && res.next > last ? res.next : last;
      for (let d = plusDays(last, 1), pad = 0; d <= until || pad < 8; d = plusDays(d, 1)) {
        if (!weekday(d)) continue;
        if (prefs.weekly && weekOf(d) === weekOf(future[future.length - 1] ?? last)) continue;
        future.push(prefs.weekly ? weekOf(d) : d);
        if (d > until) pad++;
      }
      // Candles, or a line of closes (the insider chart: the buys read more easily against a plain line).
      const candles = line ? chart.addLineSeries({ color: accent, lineWidth: 2, priceLineVisible: false }) : chart.addCandlestickSeries({ upColor: pos, downColor: neg, wickUpColor: pos, wickDownColor: neg, borderVisible: false });
      // The latest pre-market or after-hours trade, as a dotted line (only on the daily chart, where it belongs to today).
      if (res.ext && !prefs.weekly) candles.createPriceLine({ price: res.ext.price, color: res.ext.pct >= 0 ? pos : neg, lineWidth: 1, lineStyle: lib.LineStyle.Dotted, axisLabelVisible: true, title: res.ext.label === "pre-market" ? "PM" : "AH" });
      if (line) (candles as ReturnType<typeof chart.addLineSeries>).setData([...bars.map(([time, , , , close]) => ({ time, value: close })), ...future.map((time) => ({ time }))]);
      else (candles as ReturnType<typeof chart.addCandlestickSeries>).setData([...bars.map(([time, open, high, low, close]) => ({ time, open, high, low, close })), ...future.map((time) => ({ time }))]);
      if (prefs.volume) {
        const vol = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
        chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
        vol.setData(bars.map(([time, open, , , close, v]) => ({ time, value: v, color: close >= open ? `${pos}55` : `${neg}55` })));
      }
      for (const n of prefs.ma) chart.addLineSeries({ color: MA_COLORS[n], lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, title: `${n}${prefs.weekly ? "w" : "d"}` }).setData(sma(bars, n));

      type Mark = { time: string; position: "aboveBar" | "belowBar"; color: string; shape: "arrowUp" | "arrowDown" | "square" | "circle"; text: string };
      const marks: Mark[] = [];
      const seg = (a: string, b: string, value: number, color: string, style: number, title = "") => {
        const s = chart.addLineSeries({ color, lineWidth: 1, lineStyle: style, lastValueVisible: !!title, priceLineVisible: false, crosshairMarkerVisible: false, title });
        s.setData(a === b ? [{ time: a, value }] : [{ time: a, value }, { time: b, value }]);
      };
      // The scout's call: an arrow on the day and a dashed line at the price, labelled on the price axis.
      // A pending entry: the open of the session it enters at (no price until that session has opened).
      const entryPrice = entry?.date ? entry.price ?? bars.find((b) => b[0] >= keyOf(entry.date!))?.[1] ?? null : null;
      if (entry?.date && entryPrice) {
        const long = entry.direction === "long";
        const label = entry.label ?? "scout entry";
        if (entry.event) {
          // A day to point at, not a trade: no arrow, no "short $x", only a thin line at that day's price.
          marks.push({ time: keyOf(entry.date), position: "aboveBar", color: muted, shape: "circle", text: label });
          candles.createPriceLine({ price: entryPrice, color: muted, lineWidth: 1, lineStyle: lib.LineStyle.Dotted, axisLabelVisible: false, title: "" });
        } else {
        // Just the card number and price: longs under the bar, shorts above it; the axis shows the price alone.
        marks.push({ time: keyOf(entry.date), position: long ? "belowBar" : "aboveBar", color: accent, shape: long ? "arrowUp" : "arrowDown", text: `${entry.cardId ? `#${entry.cardId} ` : ""}${long ? "long" : "short"} $${entryPrice.toFixed(2)}` });
        candles.createPriceLine({ price: entryPrice, color: accent, lineWidth: 2, lineStyle: lib.LineStyle.Dashed, axisLabelVisible: true, title: "" });
        if (entry.exitDate) {
          marks.push({ time: keyOf(entry.exitDate), position: long ? "aboveBar" : "belowBar", color: accent, shape: "square", text: `exit${entry.exitPrice ? ` $${entry.exitPrice.toFixed(2)}` : ""}${entry.exitReason ? ` (${entry.exitReason.replace(/_/g, " ")})` : ""}` });
          if (entry.exitPrice) candles.createPriceLine({ price: entry.exitPrice, color: muted, lineWidth: 1, lineStyle: lib.LineStyle.Dotted, axisLabelVisible: true, title: "exit" });
        }
        }
      }
      // Every other card the scout wrote on this stock, at its paper entry: just the card number, longs green under the bar, shorts red over it.
      for (const c of res.cards ?? []) {
        if (c.id === entry?.cardId) continue;
        const long = c.direction === "long";
        marks.push({ time: keyOf(c.entryDate), position: long ? "belowBar" : "aboveBar", color: long ? pos : neg, shape: long ? "arrowUp" : "arrowDown", text: `#${c.id}` });
      }
      // The 3b short setup (daily bars only): peak, first low, the 50% level, and the trade once it starts.
      if (prefs.setup && !prefs.weekly) {
        for (const s of setups) {
          const end = s.until;
          seg(s.peak.date, end, s.peak.price, neg, lib.LineStyle.Dotted, s === setups[setups.length - 1] ? "peak" : "");
          seg(s.firstLow.date, end, s.firstLow.price, muted, lib.LineStyle.Dotted, s === setups[setups.length - 1] ? "first low" : "");
          seg(s.firstLow.date, s.trigger?.date ?? end, s.level, warn, lib.LineStyle.Dashed, s === setups[setups.length - 1] ? "50% level" : "");
          marks.push({ time: s.peak.date, position: "aboveBar", color: neg, shape: "circle", text: `peak $${s.peak.price.toFixed(2)}` });
          marks.push({ time: s.firstLow.date, position: "belowBar", color: muted, shape: "circle", text: `low $${s.firstLow.price.toFixed(2)} (−${s.firstLow.dropPct}%)` });
          if (s.trigger) marks.push({ time: s.trigger.date, position: "belowBar", color: warn, shape: "square", text: "trigger" });
          if (s.status === "waiting for entry" && s.trigger && s.entryLevel) seg(s.trigger.date, end, s.entryLevel, warn, lib.LineStyle.Solid, "short below");
          if (s.entry && s.stop) {
            const stopAt = s.exit?.date ?? end;
            seg(s.entry.date, stopAt, s.stop, neg, lib.LineStyle.Solid, s.exit ? "" : "stop");
            seg(s.entry.date, stopAt, s.target, pos, lib.LineStyle.Solid, s.exit ? "" : "target");
            marks.push({ time: s.entry.date, position: "aboveBar", color: neg, shape: "arrowDown", text: `short $${s.entry.price.toFixed(2)}${s.filters.ok ? "" : " (fails the filters)"}` });
            if (s.exit) marks.push({ time: s.exit.date, position: "belowBar", color: s.exit.reason === "target" ? pos : s.exit.reason === "stop" ? neg : accent, shape: "arrowUp", text: `cover (${s.exit.reason}) ${s.returnPct! >= 0 ? "+" : ""}${s.returnPct}%` });
          }
        }
      }
      for (const m of extraMarks ?? []) marks.push({ time: keyOf(m.date), position: m.side === "buy" ? "belowBar" : "aboveBar", color: m.side === "buy" ? pos : m.side === "note" ? muted : neg, shape: m.side === "buy" ? "arrowUp" : m.side === "note" ? "circle" : "arrowDown", text: m.text });
      const known = new Set(bars.map((b) => b[0]));
      candles.setMarkers(marks.filter((m) => known.has(m.time)).sort((a, b) => a.time.localeCompare(b.time)));

      // Range: by position, with room on the right for the next report.
      const startFor = (r: Range): string => {
        const days = RANGES.find((x) => x[0] === r)![1];
        return days === -1 ? bars[0][0] : days === 0 ? `${last.slice(0, 4)}-01-01` : plusDays(last, -days);
      };
      const startIdx = Math.max(0, bars.findIndex((b) => b[0] >= startFor(prefs.range)));
      const nextIdx = res.next && res.next > last ? bars.length + future.indexOf(keyOf(res.next)) : -1;
      // The next report is pulled into view only when it is near (6 weeks); otherwise its label waits off to the right.
      const near = nextIdx >= 0 && nextIdx - (bars.length - 1) <= (prefs.weekly ? 6 : 30);
      chart.timeScale().setVisibleLogicalRange({ from: startIdx, to: Math.max(bars.length - 1 + (prefs.weekly ? 2 : 5), near ? nextIdx + 3 : 0) });

      // Earnings: thin, faint lines drawn over the chart (the next one dashed), kept in place as it scrolls and resizes.
      const past = res.earnings.filter((d) => d >= res.bars[0][0]);
      const lines = [...past.map((d) => ({ d, next: false })), ...(res.next && res.next > last ? [{ d: res.next, next: true }] : [])];
      const draw = () => {
        const o = overlay.current;
        if (!o) return;
        o.innerHTML = "";
        for (const l of lines) {
          const x = chart.timeScale().timeToCoordinate(keyOf(l.d));
          // Off the visible dates (for example the next report, months ahead): no line and no clipped label at the edge.
          if (x === null || x < 0 || x > o.clientWidth - 40) continue;
          const el = document.createElement("div");
          el.className = `earn-line${l.next ? " next" : ""}`;
          el.style.left = `${Math.round(x)}px`;
          el.title = l.next ? `Next earnings, about ${fmtDay(l.d)} (estimated from past reports)` : `Earnings released ${fmtDay(l.d)}`;
          el.innerHTML = `<span>${l.next ? `next E about ${fmtDay(l.d).replace(/, \d{4}$/, "")}` : "E"}</span>`;
          o.appendChild(el);
        }
      };
      let raf = 0;
      const redraw = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); };
      chart.timeScale().subscribeVisibleLogicalRangeChange(redraw);
      const ro = new ResizeObserver(redraw);
      ro.observe(host.current);
      redraw();

      const byDay = new Map(bars.map((b) => [b[0], b]));
      const earnWeeks = new Set(past.map(keyOf));
      const legendFor = (d: string | null) => {
        const b = d ? byDay.get(d) : bars[bars.length - 1];
        if (!b) return d && res.next && keyOf(res.next) === d ? `${fmtDay(res.next)}: next earnings (estimated)` : "";
        const prev = bars[bars.indexOf(b) - 1];
        const pct = prev ? Math.round((b[4] / prev[4] - 1) * 1000) / 10 : null;
        const chg = pct === null ? null : pct === 0 ? "0.0" : `${pct > 0 ? "+" : "−"}${Math.abs(pct).toFixed(1)}`;
        return `${prefs.weekly ? "Week of " : ""}${fmtDay(b[0])}  O ${b[1].toFixed(2)}  H ${b[2].toFixed(2)}  L ${b[3].toFixed(2)}  C ${b[4].toFixed(2)}${chg ? ` (${chg}%)` : ""}${earnWeeks.has(b[0]) ? "  · earnings" : ""}`;
      };
      // Not hovering: the last session, then the pre-market or after-hours trade against its close.
      const extLine = res.ext ? `  · ${res.ext.label === "pre-market" ? "Pre-market" : "After hours"} ${res.ext.price.toFixed(2)} (${res.ext.pct > 0 ? "+" : res.ext.pct < 0 ? "−" : ""}${Math.abs(res.ext.pct).toFixed(1)}%)` : "";
      setState({ legend: legendFor(null) + extLine });
      const dayOf = (t: unknown): string | null => {
        if (typeof t === "string") return t;
        const v = t as { year?: number; month?: number; day?: number } | null;
        return v?.year && v.month && v.day ? `${v.year}-${String(v.month).padStart(2, "0")}-${String(v.day).padStart(2, "0")}` : null;
      };
      chart.subscribeCrosshairMove((p) => setState((s) => ({ ...s, legend: legendFor(dayOf(p.time)) + (p.time ? "" : extLine) })));
      // Scrolling the page with the mouse resting on the chart moves the chart under the cursor without a mouse move,
      // so the crosshair would stay behind. On each scroll, send the cursor's position to the chart again.
      const hostEl = host.current;
      let mouse: { x: number; y: number } | null = null;
      const onMove = (e: MouseEvent) => { if (e.isTrusted) mouse = { x: e.clientX, y: e.clientY }; };
      const onLeave = () => { mouse = null; };
      const onScroll = () => {
        if (!mouse) return;
        const el = document.elementFromPoint(mouse.x, mouse.y);
        if (el && hostEl.contains(el)) el.dispatchEvent(new MouseEvent("mousemove", { clientX: mouse.x, clientY: mouse.y, bubbles: true }));
        else { mouse = null; chart.clearCrosshairPosition(); }
      };
      // An up/down trackpad swipe or mouse wheel over the chart scrolls the page (it used to zoom the chart and hold
      // the page still); a pinch (sent as a wheel with Ctrl) zooms, and a sideways swipe pans the dates.
      const onWheel = (e: WheelEvent) => { if (!e.ctrlKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.stopPropagation(); };
      hostEl.addEventListener("wheel", onWheel, { capture: true, passive: true });
      hostEl.addEventListener("mousemove", onMove);
      hostEl.addEventListener("mouseleave", onLeave);
      window.addEventListener("scroll", onScroll, { passive: true, capture: true });
      cleanup = () => {
        cancelAnimationFrame(raf); ro.disconnect();
        hostEl.removeEventListener("wheel", onWheel, { capture: true }); hostEl.removeEventListener("mousemove", onMove); hostEl.removeEventListener("mouseleave", onLeave); window.removeEventListener("scroll", onScroll, { capture: true });
        chart.remove(); if (overlay.current) overlay.current.innerHTML = "";
      };
    })().catch((err) => !dead && setState({ error: String(err).slice(0, 120) }));
    return () => { dead = true; cleanup(); };
  }, [tab, res, setups, prefs, entry?.date, entry?.price, entry?.direction, entry?.exitDate, entry?.event, line, JSON.stringify(extraMarks ?? [])]);

  const latest = setups[setups.length - 1];
  const toggleMa = (n: number) => set({ ma: prefs.ma.includes(n) ? prefs.ma.filter((x) => x !== n) : [...prefs.ma, n].sort((a, b) => a - b) });
  return (
    <div ref={box}>
      <div className="chart-tabs small">
        {!tvOnly && <button type="button" className={tab === "scout" ? "active" : ""} onClick={() => setTab("scout")}>Scout chart</button>}
        <button type="button" className={tab === "tv" ? "active" : ""} onClick={() => setTab("tv")}>TradingView</button>
        {tab === "scout" && <>
          <span className="chart-sep" />
          {RANGES.map(([r]) => <button key={r} type="button" className={prefs.range === r ? "active" : ""} onClick={() => set({ range: r })}>{r}</button>)}
          <span className="chart-sep" />
          <button type="button" className={!prefs.weekly ? "active" : ""} onClick={() => set({ weekly: false })}>Daily</button>
          <button type="button" className={prefs.weekly ? "active" : ""} onClick={() => set({ weekly: true })}>Weekly</button>
          <span className="chart-sep" />
          {[20, 50, 200].map((n) => <button key={n} type="button" className={prefs.ma.includes(n) ? "active" : ""} onClick={() => toggleMa(n)} title={`${n}-${prefs.weekly ? "week" : "day"} moving average`}><span className="ma-dot" style={{ background: MA_COLORS[n] }} />MA {n}</button>)}
          <button type="button" className={prefs.log ? "active" : ""} onClick={() => set({ log: !prefs.log })} title="Logarithmic price scale">Log</button>
          <button type="button" className={prefs.volume ? "active" : ""} onClick={() => set({ volume: !prefs.volume })}>Volume</button>
          <button type="button" className={prefs.setup ? "active" : ""} onClick={() => set({ setup: !prefs.setup })} title="3b shorts, rules v3: a 5x run-up, a fall of 44% or more, a bounce to the 50% level, short the break (daily bars)">3b shorts{setups.length ? ` (${setups.length})` : ""}</button>
        </>}
      </div>
      {tab === "tv" ? <TvChart symbol={symbol} tvSymbol={tvSymbol} height={height} /> : (
        <>
          <div className="tv-chart scout-chart" style={{ height: h }}>
            <div className="chart-legend small">{state.error ? <span className="warn">Chart unavailable: {state.error}</span> : state.legend ?? `Chart of ${symbol} loads as you scroll…`}</div>
            {/* The ticker and company name, faint, behind the candles (the chart's background is transparent). */}
            <div className="chart-mark" aria-hidden="true"><div className="chart-mark-sym">{symbol}</div>{res?.name ? <div className="chart-mark-name">{res.name}</div> : null}</div>
            <div ref={host} className="chart-host" aria-label={`${symbol} chart with earnings dates`} />
            <div ref={overlay} className="chart-overlay" />
          </div>
          <div className="small muted chart-foot">
            <span className="key-earn" /> earnings (SEC 8-K)
            {res?.next ? <><span className="key-next" /> next report about {fmtDay(res.next)} (estimated)</> : null}
            {entry?.date ? <><span className="key-entry" /> {entry.cardId ? `card #${entry.cardId} ` : ""}{entry.label ?? "scout entry"}{entry.event ? " (the day of the news, not a trade)" : ""}</> : null}
            {res?.feed === "iex" ? <span className="warn"> · prices from IEX only (whole-market data unavailable)</span> : null}
          </div>
          {prefs.setup && setups.length > 0 && (
            <div className="small setup-list">
              {setups.slice().reverse().map((s, i) => (
                <div key={s.peak.date} className={i === 0 ? "" : "muted"}>
                  <b>{s === latest ? "3b short setup" : "Earlier 3b setup"}:</b> peak ${s.peak.price.toFixed(2)} on {fmtDay(s.peak.date)} ({s.peak.runUp}× its 1-year low) → fell {s.firstLow.dropPct}% to ${s.firstLow.price.toFixed(2)} ({fmtDay(s.firstLow.date)}, {s.firstLow.daysFromPeak} trading days after the peak) → 50% level ${s.level.toFixed(2)}
                  {s.trigger ? <>, reached {fmtDay(s.trigger.date)}</> : null}
                  {s.entry && s.stop ? <> → short ${s.entry.price.toFixed(2)} on {fmtDay(s.entry.date)}; stop ${s.stop.toFixed(2)} ({s.stopBasis === "bounce high" ? "the bounce high" : `the ${THREE_B.minStopPct}% minimum; the bounce high was $${s.bounceHigh?.toFixed(2)}`}, {((s.stop / s.entry.price - 1) * 100).toFixed(1)}% above the entry); target ${s.target.toFixed(2)} (90% of the first low); size {s.sizePct}% of the account ({THREE_B.riskPct}% risk)</> : null}
                  {". "}<span className={s.status === "closed" ? (s.returnPct! >= 0 ? "pos" : "neg") : s.status === "cancelled" ? "muted" : "warn"}>{s.note}{s.returnPct !== null ? ` Result ${s.returnPct >= 0 ? "+" : ""}${s.returnPct}% on the short${s.accountPct !== null ? `, ${s.accountPct >= 0 ? "+" : ""}${s.accountPct}% on the account` : ""}${s.status === "short open" ? " so far" : ""}.` : ""}</span>
                  {!s.filters.ok && <span className="warn"> Fails the 3b filters, so not a 3b trade: {s.filters.why.join("; ")}.</span>}
                  {s.filters.flags.length > 0 && <span className="muted"> Flagged: {s.filters.flags.join("; ")}.</span>}
                </div>
              ))}
              <div className="muted">3b rules v3 (28 Nov), on daily highs and lows. Stop: the highest high from the trigger day to the day before the entry, never closer than {THREE_B.minStopPct}% above the entry. Target: 90% of the first low. Time: the close {THREE_B.holdDays} trading days after the entry. A day that touches both stop and target counts as the stop. Stocks, ETFs and ADRs all count; a SPAC is not detected here. Prices are split-adjusted; the $10 test uses the actual traded price.</div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
