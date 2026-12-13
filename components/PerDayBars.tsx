/** A bar per day: how many were logged on it. One series, so no legend; the count sits on each bar, 0 included, when there is room. */
const label = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });

/** Dollars: whole dollars from $10, else one decimal ("$4.2"); the full amount in the hover. */
const usd = (n: number, full = false) => `$${full ? n.toFixed(2) : n >= 10 ? Math.round(n) : n.toFixed(1)}`;

export default function PerDayBars({ days, title, unit = "idea", money = false }: { days: Array<{ date: string; n: number }>; title: string; unit?: string; money?: boolean }) {
  if (!days.length) return null;
  const max = Math.max(1, ...days.map((d) => d.n));
  const total = days.reduce((s, d) => s + d.n, 0);
  const few = days.length <= 16;
  const step = Math.max(1, Math.ceil(days.length / 6));
  const H = 96;
  const cell = { flex: 1, minWidth: 0 } as const;
  return (
    <section className="card section">
      <div className="small"><b>{title}</b> <span className="muted">· {money ? usd(total, true) : total} in {days.length} day{days.length === 1 ? "" : "s"} · most in one day: {money ? usd(max, true) : max}</span></div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: few ? 4 : 2, height: H + 18, marginTop: 8, borderBottom: "1px solid var(--border)" }}>
        {days.map((d, i) => (
          <div key={d.date} title={`${weekday(d.date)} ${label(d.date)}: ${money ? usd(d.n, true) : `${d.n} ${unit}${d.n === 1 ? "" : "s"}`}`} style={{ ...cell, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end" }}>
            {days.length <= 31 && <span className={`muted perday-n${few || (days.length - 1 - i) % 2 === 0 ? "" : " perday-odd"}`} style={{ fontSize: few ? 11 : 9, lineHeight: "14px" }}>{money ? usd(d.n) : d.n}</span>}
            <div style={{ width: "100%", height: d.n ? Math.max(2, Math.round((d.n / max) * H)) : 0, background: "var(--accent)", borderRadius: "3px 3px 0 0" }} />
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: few ? 4 : 2, marginTop: 2 }}>
        {days.map((d, i) => (
          <div key={d.date} className="muted" style={{ ...cell, fontSize: 11, textAlign: few ? "center" : "left", whiteSpace: "nowrap", overflow: "visible" }}>{few || i % step === 0 ? label(d.date) : ""}</div>
        ))}
      </div>
    </section>
  );
}
