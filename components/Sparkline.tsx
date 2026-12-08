/** A small line of closing prices, green when the last close is above the first, red when below. Server-rendered SVG. */
export default function Sparkline({ closes, width = 72, height = 22 }: { closes: number[]; width?: number; height?: number }) {
  if (closes.length < 2) return null;
  const lo = Math.min(...closes), hi = Math.max(...closes), span = hi - lo || 1;
  const pts = closes.map((c, i) => `${((i / (closes.length - 1)) * (width - 2) + 1).toFixed(1)},${(height - 1 - ((c - lo) / span) * (height - 2)).toFixed(1)}`).join(" ");
  const up = closes.at(-1)! >= closes[0];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-label={`${closes.length} closes`} style={{ verticalAlign: "middle", marginLeft: 6 }}>
      <polyline points={pts} fill="none" stroke={up ? "var(--pos)" : "var(--neg)"} strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}
