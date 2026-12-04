import { describe, expect, it } from "vitest";
import { findThreeB, sizeFor, stopFor, type Bar } from "@/lib/market/three-b";

/** Weekday dates from 2025-01-02. */
function days(n: number): string[] {
  const out: string[] = [];
  for (let d = new Date("2025-01-02T12:00:00Z"); out.length < n; d = new Date(d.getTime() + 86400000)) if (![0, 6].includes(d.getUTCDay())) out.push(d.toISOString().slice(0, 10));
  return out;
}
type Row = [number, number, number, number];
/** Bars from [open, high, low, close] rows, 1M shares a day. */
const make = (rows: Row[]): Bar[] => { const ds = days(rows.length); return rows.map((r, i) => [ds[i], ...r, 1_000_000] as Bar); };

/** `quiet` days near $4, then a run-up to a peak with a $25 high (6x the low). */
function runUp(quiet = 220, peak: Row = [24, 25, 23.5, 24.6]): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < quiet; i++) rows.push([4.2, 4.4, 4, 4.2]);
  for (let i = 1; i <= 20; i++) { const p = 4 + i; rows.push([p - 0.5, p + 0.2, p - 0.8, p]); } // up to 24
  rows.push(peak);
  return rows;
}
// The run-up, a fall to $12 in three days, a bounce to the 50% level, then whatever follows.
const story = (after: Row[], quiet = 220, peak?: Row): Row[] => [
  ...runUp(quiet, peak),
  [22, 22.5, 18, 18.5],
  [17, 17.5, 13, 13.5],    // low 13 is under 60% of 25 (15): the first break
  [13.5, 14, 12, 12.8],    // lower low: first low 12 (down 52%), 3 days after the peak
  [13, 15, 12.6, 14.8],
  [15, 19, 17.5, 18.6],    // high 19 >= 12 + (25 - 12) / 2 = 18.5: trigger, its low 17.5
  ...after,
];

describe("3b short, rules v3", () => {
  it("finds the peak, the first low and the trigger, shorts the break, and covers at 90% of the first low", () => {
    const bars = make(story([
      [18.4, 18.9, 17.8, 18.2],   // no trade below 17.5: the level moves to 17.8
      [18, 18.3, 16.9, 17.0],     // trades below 17.8: short at 17.8 (it opened above the level)
      [16.5, 16.8, 14, 14.5],
      [14, 14.2, 10.5, 10.9],     // through the target 12 x 0.9 = 10.8: covered there
    ]));
    const [s, ...rest] = findThreeB(bars);
    expect(rest).toHaveLength(0);
    expect(s.peak).toMatchObject({ price: 25, closeOk: true });
    expect(s.peak.runUp).toBeGreaterThanOrEqual(5);
    expect(s.firstLow).toMatchObject({ price: 12, dropPct: 52, daysFromPeak: 3 });
    expect(s.level).toBe(18.5);
    expect(s.trigger?.price).toBe(19);
    expect(s.entry).toEqual({ date: bars[bars.length - 3][0], price: 17.8 });
    // The bounce high: the highest high from the trigger day (19) to the day before the entry (18.9). Not the entry day's.
    expect([s.bounceHigh, s.stop, s.stopBasis]).toEqual([19, 19, "bounce high"]);
    expect(s.target).toBe(10.8);
    // 2% risk / a stop 6.7% away = 29.7% of the account.
    expect(s.sizePct).toBe(29.7);
    expect(s.exit).toMatchObject({ reason: "target", price: 10.8 });
    expect(s.returnPct).toBeCloseTo(39.3, 1);
    expect(s.accountPct).toBeCloseTo(11.7, 1);
    expect(s.status).toBe("closed");
    expect(s.filters).toMatchObject({ ok: true, why: [], flags: [] });
  });

  it("stops out at the bounce high, and a gap up fills at the open", () => {
    const s = findThreeB(make(story([[18, 18.2, 17.0, 17.2], [20, 21, 19.5, 20.5]])))[0];
    expect(s.entry?.price).toBe(17.5);
    expect(s.stop).toBe(19);
    expect(s.exit).toMatchObject({ reason: "stop", price: 20 }); // stop 19, opened at 20
    expect(s.returnPct).toBeCloseTo(-14.3, 1);
    // A high that only touches the stop fills at the stop.
    const touched = findThreeB(make(story([[18, 18.2, 17.0, 17.2], [17.4, 19, 17.2, 18.8]])))[0];
    expect(touched.exit).toMatchObject({ reason: "stop", price: 19 });
  });

  it("the stop is never closer than 5% above the entry", () => {
    const s = findThreeB(make(story([
      [18.8, 18.95, 18.5, 18.7],  // no break: the level moves to 18.5
      [18.6, 18.7, 18.0, 18.1],   // short at 18.5; the bounce high is 19, only 2.7% above
      [18.2, 19.2, 18, 19.1],     // above the bounce high, under the 5% stop: still short
    ])))[0];
    expect(s.entry?.price).toBe(18.5);
    expect([s.bounceHigh, s.stop, s.stopBasis]).toEqual([19, 19.43, "5% minimum"]);
    expect(s.sizePct).toBe(39.8); // the largest a short gets: about 40% of the account (19.43 is a cent over 5%)
    expect(s.status).toBe("short open");
    expect(stopFor(100, 103)).toEqual({ stop: 105, basis: "5% minimum" });
    expect(stopFor(100, 112.5)).toEqual({ stop: 112.5, basis: "bounce high" });
    expect([sizeFor(100, 105), sizeFor(100, 110), sizeFor(100, 120)]).toEqual([40, 20, 10]);
  });

  it("on the entry day, the high counts against the short only when it was filled at the open", () => {
    // Gapped below the level and filled at the open (17): the day's rally to 19.5 came after, through the stop at 19.
    const gap = findThreeB(make(story([[17, 19.5, 16.5, 19.2]])))[0];
    expect(gap.entry?.price).toBe(17);
    expect(gap.exit).toMatchObject({ reason: "stop", price: 19 });
    // Opened above the level and broke it later: the day's high is taken as made before the entry.
    const later = findThreeB(make(story([[18.6, 19.5, 17.0, 17.2]])))[0];
    expect(later.entry?.price).toBe(17.5);
    expect(later.status).toBe("short open");
  });

  it("covers at the close 60 trading days after the entry when neither stop nor target is hit", () => {
    const flat: Row[] = Array.from({ length: 60 }, () => [16, 16.5, 15.5, 16] as Row);
    const s = findThreeB(make(story([[18, 18.2, 17.0, 17.2], ...flat])))[0];
    expect(s.exit).toMatchObject({ reason: "time", price: 16 });
    expect(s.returnPct).toBeCloseTo(8.6, 1);
  });

  it("is cancelled by a trade above the peak or by 20 days without a break, and waits while nothing has happened yet", () => {
    expect(findThreeB(make(story([[19, 26, 18.8, 25.5]])))[0]).toMatchObject({ status: "cancelled", entry: null });
    const rising: Row[] = Array.from({ length: 21 }, (_, i) => [18 + i * 0.05, 18.4 + i * 0.05, 17.6 + i * 0.05, 18.2 + i * 0.05] as Row);
    expect(findThreeB(make(story(rising)))[0]).toMatchObject({ status: "cancelled", entry: null });
    expect(findThreeB(make(story([[18.4, 18.9, 17.8, 18.2]])))[0]).toMatchObject({ status: "waiting for entry", entryLevel: 17.8 });
  });

  it("the trigger comes after the first-low day: a day that makes a new low does not trigger", () => {
    const rows: Row[] = [...runUp(), [22, 22.5, 18, 18.5], [17, 17.5, 13, 13.5], [13.2, 19.2, 12, 18.9], [18.9, 19, 18, 18.5]];
    const s = findThreeB(make(rows))[0];
    expect(s.firstLow.price).toBe(12);
    expect(s.trigger?.date).toBe(make(rows).at(-1)![0]); // the day after, not the day of the new low
  });

  it("applies the filters: actual price, volume, how far and how fast the first low came; a wick peak is only flagged", () => {
    const bars = make(story([]));
    const raw = new Map(bars.map((b) => [b[0], { c: b[4] / 10, v: b[5] * 10 }])); // a 1-for-10 reverse split since: real price $1.86
    const s = findThreeB(bars, raw)[0];
    expect(s.filters.ok).toBe(false);
    expect(s.filters.why[0]).toMatch(/actual price \$1\.86 is under \$10/);
    const thin = make(story([])).map((b) => [b[0], b[1], b[2], b[3], b[4], 1000] as Bar);
    expect(findThreeB(thin)[0].filters.why.join(" ")).toMatch(/average daily volume \$0\.0M/);
    // Down 40% (the first break) but never 44%: found, and fails the depth filter.
    const shallow = findThreeB(make([...runUp(), [22, 22.5, 18, 18.5], [17, 17.5, 14.5, 15], [15, 20, 14.8, 19.5]]))[0];
    expect(shallow.firstLow).toMatchObject({ price: 14.5, dropPct: 42 });
    expect(shallow.filters).toMatchObject({ ok: false });
    expect(shallow.filters.why[0]).toMatch(/first low is 42% below the peak \(needs 44% or more\)/);
    // A slow fall: the first break 30 days after the peak (inside 90), so the first low is later than 18 days.
    const drift: Row[] = Array.from({ length: 29 }, (_, i) => { const p = 23 - i * 0.25; return [p, p + 0.4, p - 0.4, p] as Row; });
    const slow = findThreeB(make([...runUp(), ...drift, [15.5, 15.8, 12, 12.5], [12.6, 19, 12.4, 18.8]]))[0];
    expect(slow.firstLow).toMatchObject({ price: 12, daysFromPeak: 30 });
    expect(slow.filters.why[0]).toMatch(/first low came 30 trading days after the peak \(needs 18 or fewer\)/);
    // A wick peak (closed 28% under its high): flagged, still a 3b trade.
    const wick = findThreeB(make(story([], 220, [24, 25, 17.5, 18])))[0];
    expect(wick.peak.closeOk).toBe(false);
    expect(wick.filters).toMatchObject({ ok: true });
    expect(wick.filters.flags[0]).toMatch(/^wick peak/);
  });

  it("needs a 5x run-up and 120 days of history", () => {
    const rows: Row[] = [];
    for (let i = 0; i < 220; i++) rows.push([12, 12.4, 12, 12.2]);
    rows.push([20, 25, 19, 24.5], [20, 21, 13, 13.5], [14, 19, 13.5, 18.8]);
    expect(findThreeB(make(rows))).toEqual([]);
    // 130 days of history is enough; 80 is not.
    expect(findThreeB(make(story([], 110)))).toHaveLength(1);
    expect(findThreeB(make(story([], 60)))).toEqual([]);
  });
});
