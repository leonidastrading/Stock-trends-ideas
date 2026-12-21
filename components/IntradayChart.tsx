"use client";

import { useEffect, useRef, useState } from "react";

type Bar = readonly [number, number, number, number, number, number];
export interface IntradayMark { at: string; price: number; text: string; up: boolean }

/** Seconds of UTC to the same wall-clock time in New York, so the time axis reads ET. */
const etShift = (sec: number) => {
  const d = new Date(sec * 1000);
  const et = new Date(d.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const utc = new Date(d.toLocaleString("en-US", { timeZone: "UTC" }));
  return sec + Math.round((et.getTime() - utc.getTime()) / 1000);
};

/** One day's 5-minute candles (Lightweight Charts), regular hours shaded apart from pre- and after-market, with a mark on the bar of `mark`. */
export default function IntradayChart({ symbol, date, mark, height = 480 }: { symbol: string; date: string; mark?: IntradayMark; height?: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ bars: Bar[]; feed: string } | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => fetch(`/api/intraday/${encodeURIComponent(symbol)}?date=${date}`).then((r) => r.json()).then((r) => { if (live) setState(r.error ? { error: r.error } : { bars: r.bars, feed: r.feed }); }).catch(() => live && setState({ error: "could not load" }));
    load();
    const t = setInterval(load, 60_000); // today's bars grow every minute
    return () => { live = false; clearInterval(t); };
  }, [symbol, date]);
  useEffect(() => {
    if (!host.current || !state || "error" in state || !state.bars.length) return;
    let gone = false;
    let cleanup = () => {};
    (async () => {
      const lib = await import("lightweight-charts");
      if (gone || !host.current) return;
      const cs = getComputedStyle(host.current);
      const text = cs.color || "#999";
      const chart = lib.createChart(host.current, {
        height, layout: { background: { color: "transparent" }, textColor: text }, grid: { vertLines: { visible: false }, horzLines: { color: "rgba(128,128,128,0.15)" } },
        timeScale: { timeVisible: true, secondsVisible: false, borderVisible: false }, rightPriceScale: { borderVisible: false }, crosshair: { mode: 0 },
      });
      const candles = chart.addCandlestickSeries({ upColor: "#3fb27f", downColor: "#e5534b", wickUpColor: "#3fb27f", wickDownColor: "#e5534b", borderVisible: false });
      const t = (s: number) => etShift(s) as unknown as import("lightweight-charts").UTCTimestamp;
      candles.setData(state.bars.map(([s, o, h, l, c]) => ({ time: t(s), open: o, high: h, low: l, close: c })));
      const vol = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
      chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
      vol.setData(state.bars.map(([s, o, , , c, v]) => ({ time: t(s), value: v, color: c >= o ? "rgba(63,178,127,0.35)" : "rgba(229,83,75,0.35)" })));
      if (mark) {
        // The mark sits on the 5-minute bar that holds its moment, with a line at its price.
        const at = Math.floor(Date.parse(mark.at) / 1000 / 300) * 300;
        const bar = state.bars.find(([s]) => s === at) ?? state.bars.filter(([s]) => s <= at).at(-1);
        if (bar) candles.setMarkers([{ time: t(bar[0]), position: mark.up ? "belowBar" : "aboveBar", color: "#3987e5", shape: mark.up ? "arrowUp" : "arrowDown", text: mark.text }]);
        candles.createPriceLine({ price: mark.price, color: "#3987e5", lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: "call" });
      }
      chart.timeScale().fitContent();
      const ro = new ResizeObserver(() => host.current && chart.applyOptions({ width: host.current.clientWidth }));
      ro.observe(host.current);
      cleanup = () => { ro.disconnect(); chart.remove(); };
    })();
    return () => { gone = true; cleanup(); };
  }, [state, mark, height]);
  if (!state) return <div className="small muted" style={{ height }}>Loading {symbol} 5-minute bars…</div>;
  if ("error" in state) return <div className="small muted">5-minute chart unavailable: {state.error}</div>;
  if (!state.bars.length) return <div className="small muted">No trades yet on {date}.</div>;
  return (
    <div className="scout-chart">
      <div ref={host} style={{ width: "100%", height }} aria-label={`${symbol} 5-minute chart, ${date}`} />
      <p className="small muted" style={{ margin: "4px 0 0" }}>{symbol} 5-minute bars, {date}, New York time, pre-market to after-hours · {state.feed === "iex" ? "today: IEX (live; volume is IEX's share only)" : "whole market"}.</p>
    </div>
  );
}
