/** Pure: how many items fall on each calendar day from `from` to `to` (YYYY-MM-DD, inclusive), empty days included. */
export function perDay(dates: string[], from: string, to: string): Array<{ date: string; n: number }> {
  const count = new Map<string, number>();
  for (const d of dates) count.set(d, (count.get(d) ?? 0) + 1);
  const out: Array<{ date: string; n: number }> = [];
  for (let t = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`); t <= end && out.length < 4000; t += 86400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    out.push({ date, n: count.get(date) ?? 0 });
  }
  return out;
}
