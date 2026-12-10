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

/** Pure: how many cards each stock has, with its longs and shorts. */
export function cardsPerStock(cards: Array<{ primaryTicker: string; direction: "long" | "short" }>): Map<string, { n: number; long: number; short: number }> {
  const out = new Map<string, { n: number; long: number; short: number }>();
  for (const c of cards) {
    const x = out.get(c.primaryTicker) ?? { n: 0, long: 0, short: 0 };
    x.n++; x[c.direction]++;
    out.set(c.primaryTicker, x);
  }
  return out;
}

/** Pure: stocks with the most cards first (fewest first when flipped); a stock's cards stay together, newest first. */
export function byStockCount<T extends { primaryTicker: string; createdAt: string }>(counts: Map<string, { n: number }>, flip: 1 | -1 = 1): (a: T, b: T) => number {
  const n = (c: T) => counts.get(c.primaryTicker)?.n ?? 0;
  return (a, b) => flip * (n(b) - n(a)) || a.primaryTicker.localeCompare(b.primaryTicker) || b.createdAt.localeCompare(a.createdAt);
}
