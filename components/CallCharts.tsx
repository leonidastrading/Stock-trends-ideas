"use client";

import { useState } from "react";
import IntradayChart, { type IntradayMark } from "@/components/IntradayChart";
import StockChart, { type ChartEntry } from "@/components/StockChart";

/** The Market call's chart: the day in 5-minute bars (the call on its bar) or the daily chart. */
export default function CallCharts({ symbol, tvSymbol, date, mark, entry }: { symbol: string; tvSymbol: string; date: string; mark?: IntradayMark; entry?: ChartEntry }) {
  const [view, setView] = useState<"5m" | "daily">("5m");
  return (
    <div style={{ marginTop: 10 }}>
      <div className="chart-tabs small" style={{ marginBottom: 6 }}>
        <button type="button" className={view === "5m" ? "active" : ""} onClick={() => setView("5m")}>5 minute</button>
        <button type="button" className={view === "daily" ? "active" : ""} onClick={() => setView("daily")}>Daily</button>
      </div>
      {view === "5m" ? <IntradayChart symbol={symbol} date={date} mark={mark} /> : <StockChart symbol={symbol} tvSymbol={tvSymbol} height={480} entry={entry} />}
    </div>
  );
}
