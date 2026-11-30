"use client";
/**
 * The paper book's equity curve: the account value at each close (closed trades at their exit, open trades marked at
 * that close), next to the same start money held in SPY from the first entry. One axis (dollars), a crosshair and a
 * tooltip on hover, both lines labelled at their ends. Paper only.
 */
import { useRef, useState } from "react";

export interface CurvePoint { date: string; value: number; spy: number | null; open: number }

const W = 760, H = 240, L = 64, R = 92, T = 12, B = 26;
const money = (x: number) => `$${Math.round(x).toLocaleString("en-US")}`;
const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(2)}%`;
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export default function EquityCurve({ points, start, label = "Paper book" }: { points: CurvePoint[]; start: number; label?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  if (points.length < 2) return <p className="muted small">The curve starts once the book has two closes.</p>;

  const vals = points.flatMap((p) => (p.spy === null ? [p.value] : [p.value, p.spy])).concat(start);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max((hi - lo) * 0.08, start * 0.002);
  lo -= pad; hi += pad;
  const x = (i: number) => L + (i / (points.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const path = (get: (p: CurvePoint) => number | null) => points.reduce((d, p, i) => { const v = get(p); return v === null ? d : `${d}${d ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`; }, "");
  // Round tick steps (1, 2 or 5 times a power of ten), inside the plotted range.
  const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map((m) => m * mag).find((v) => v >= raw)!;
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  const every = Math.max(1, Math.ceil(points.length / 6));
  const last = points[points.length - 1];
  const lastSpy = [...points].reverse().find((p) => p.spy !== null);
  // Keep the two end labels apart.
  let yBook = y(last.value), ySpy = lastSpy ? y(lastSpy.spy!) : null;
  if (ySpy !== null && Math.abs(yBook - ySpy) < 14) { const mid = (yBook + ySpy) / 2; if (yBook <= ySpy) { yBook = mid - 7; ySpy = mid + 7; } else { yBook = mid + 7; ySpy = mid - 7; } }

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const px = ((e.clientX - box.left) / box.width) * W;
    setHover(Math.max(0, Math.min(points.length - 1, Math.round(((px - L) / (W - L - R)) * (points.length - 1)))));
  };
  const h = hover === null ? null : points[hover];

  return (
    <div className="equity">
      <div className="equity-legend small">
        <span><i style={{ background: "var(--series-1)" }} /> {label}</span>
        <span><i style={{ background: "var(--series-2)" }} /> Same money in SPY</span>
      </div>
      <div style={{ position: "relative" }}>
        <svg ref={ref} viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Paper book value from ${money(points[0].value)} on ${day(points[0].date)} to ${money(last.value)} on ${day(last.date)}`}
          onPointerMove={onMove} onPointerLeave={() => setHover(null)} style={{ display: "block", touchAction: "none" }}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--grid)" strokeWidth={1} />
              <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--text-muted)">{money(v)}</text>
            </g>
          ))}
          <line x1={L} x2={W - R} y1={y(start)} y2={y(start)} stroke="var(--text-muted)" strokeWidth={1} strokeDasharray="3 3" />
          {points.map((p, i) => ((i % every === 0 && points.length - 1 - i >= every / 2) || i === points.length - 1 ? <text key={p.date} x={x(i)} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--text-muted)">{day(p.date)}</text> : null))}
          <path d={path((p) => p.spy)} fill="none" stroke="var(--series-2)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <path d={path((p) => p.value)} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <text x={W - R + 6} y={yBook + 4} fontSize={11} fill="var(--text-primary)">{label === "Paper book" ? "Book" : "Filtered"} {pct(last.value / start - 1)}</text>
          {lastSpy && ySpy !== null ? <text x={W - R + 6} y={ySpy + 4} fontSize={11} fill="var(--text-secondary)">SPY {pct(lastSpy.spy! / start - 1)}</text> : null}
          {h && hover !== null ? (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke="var(--text-muted)" strokeWidth={1} />
              {h.spy !== null ? <circle cx={x(hover)} cy={y(h.spy)} r={4} fill="var(--series-2)" stroke="var(--surface-1)" strokeWidth={2} /> : null}
              <circle cx={x(hover)} cy={y(h.value)} r={4} fill="var(--series-1)" stroke="var(--surface-1)" strokeWidth={2} />
            </g>
          ) : null}
        </svg>
        {h && hover !== null ? (
          <div className="equity-tip small" style={{ left: `${(x(hover) / W) * 100}%`, transform: hover > points.length / 2 ? "translateX(calc(-100% - 10px))" : "translateX(10px)" }}>
            <strong>{day(h.date)}</strong>
            <div><i style={{ background: "var(--series-1)" }} /> {label === "Paper book" ? "Book" : "Filtered"} {money(h.value)} ({pct(h.value / start - 1)})</div>
            {h.spy !== null ? <div><i style={{ background: "var(--series-2)" }} /> SPY {money(h.spy)} ({pct(h.spy / start - 1)})</div> : null}
            <div className="muted">{h.open} positions open</div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
