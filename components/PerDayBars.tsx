/** A bar per day: how many ideas were logged on it. One series, so no legend; the count sits on each bar when there is room. */
const label = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });

export default function PerDayBars({ days, title, unit = "idea" }: { days: Array<{ date: string; n: number }>; title: string; unit?: string }) {
  if (!days.length) return null;
  const max = Math.max(1, ...days.map((d) => d.n));
  const total = days.reduce((s, d) => s + d.n, 0);
  const few = days.length <= 16;
  const step = Math.max(1, Math.ceil(days.length / 6));
  const H = 96;
  const cell = { flex: 1, minWidth: 0 } as const;
  return (
    <section className="card section">
      <div className="small"><b>{title}</b> <span className="muted">· {total} in {days.length} day{days.length === 1 ? "" : "s"} · most in one day: {max}</span></div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: few ? 4 : 2, height: H + 18, marginTop: 8, borderBottom: "1px solid var(--border)" }}>
        {days.map((d) => (
          <div key={d.date} title={`${weekday(d.date)} ${label(d.date)}: ${d.n} ${unit}${d.n === 1 ? "" : "s"}`} style={{ ...cell, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end" }}>
            {days.length <= 31 && d.n > 0 && <span className="muted" style={{ fontSize: few ? 11 : 9, lineHeight: "14px" }}>{d.n}</span>}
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
