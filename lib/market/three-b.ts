/**
 * The 3b short, rules v3 (28 Nov 2026), on daily highs and lows (pure; runs in the browser on the chart's bars too).
 * M is the peak and L1 is the first low.
 *
 * 1. Setup
 *    - Run-up: the day's high is the highest of the last 252 trading days and at least 5x the lowest low of those
 *      days. The name needs at least 120 days of history.
 *    - Peak (M): that high. It moves up with every higher high.
 *    - First break: within 90 trading days of the peak, a day's low at or below 60% of M (down 40% or more).
 *    - First low (L1): the lowest low since the break. It moves down with every lower low until the trade triggers.
 *    - Cancel: a trade above M before the entry.
 * 2. Filters: L1 at or below 56% of M (down 44% or more); L1 within 18 trading days of the peak day; actual price at
 *    least $10 and 20-day average dollar volume over $5M (both on the trigger day). Common stocks, ETFs (leveraged
 *    too) and ADRs all count. A wick peak is flagged, not removed (so is a SPAC, which this code cannot tell).
 * 3. Trigger: the first day after the L1 day whose high reaches L1 + 50% x (M - L1).
 * 4. Entry: from the day after the trigger, short when price trades below the trigger day's low (filled at that
 *    level, or at the open on a gap down). A day that does not break it moves the level to its own low. Cancelled
 *    after 20 trading days without a break, or by a trade above M.
 * 5. Exits: buy-stop at the bounce high (the highest high from the trigger day to the day before the entry), never
 *    closer than 5% above the entry price; buy-limit at 90% of L1; otherwise cover at the close 60 trading days after
 *    the entry.
 * 6. Size: risk 2% of the account a trade: position = 2% / stop distance (so never over 40% of the account).
 *
 * What daily bars cannot say, and how it is read here: on the entry day the high counts as made before the entry
 * unless the short was filled at the open (then the whole day comes after it); the entry day's low comes after the
 * entry, so a target reached that day counts; a later day that touches both stop and target counts as the stop.
 * A setup that fails a filter is still followed and shown, marked as failing: it is not a 3b trade.
 */

export const THREE_B = {
  lookback: 252, minHistory: 120, runUp: 5,
  breakDays: 90, breakPct: 40,
  firstLowPct: 44, firstLowDays: 18, minPrice: 10, minDollarVolume: 5e6, advDays: 20,
  /** A peak day that closed more than this far below its high is a wick peak (flagged only). */
  peakCloseWithin: 0.2,
  retrace: 0.5, entryDays: 20,
  minStopPct: 5, targetBelowLow: 0.1, holdDays: 60,
  riskPct: 2,
};

/** [date, open, high, low, close, volume], oldest first. */
export type Bar = [string, number, number, number, number, number];
export interface Point { date: string; price: number }

export interface ThreeB {
  peak: Point & { runUp: number; closeOk: boolean };
  firstLow: Point & { dropPct: number; daysFromPeak: number };
  level: number;
  trigger: Point | null;
  /** The level a break must go below (the latest one while waiting for the entry). */
  entryLevel: number | null;
  entry: Point | null;
  /** The highest high from the trigger day to the day before the entry. */
  bounceHigh: number | null;
  stop: number | null;
  /** Which rule set the stop: the bounce high, or the 5% minimum above the entry. */
  stopBasis: "bounce high" | "5% minimum" | null;
  target: number;
  /** The short as a share of the account: 2% risk / the stop distance. */
  sizePct: number | null;
  exit: (Point & { reason: "stop" | "target" | "time" }) | null;
  /** The result on the short itself, and on the account at that size. */
  returnPct: number | null;
  accountPct: number | null;
  status: "waiting for trigger" | "waiting for entry" | "short open" | "closed" | "cancelled";
  note: string;
  filters: { price: number | null; dollarVolume: number | null; ok: boolean; why: string[]; flags: string[] };
  /** The last bar date the setup was followed to (where its lines end). */
  until: string;
}

const round = (x: number) => Math.round(x * 100) / 100;
const round1 = (x: number) => Math.round(x * 10) / 10;

/** Pure: the stop for a short entered at `entry`: the bounce high, but never closer than the minimum above the entry. */
export function stopFor(entry: number, bounceHigh: number, cfg = THREE_B): { stop: number; basis: "bounce high" | "5% minimum" } {
  const floor = entry * (1 + cfg.minStopPct / 100);
  // The minimum is rounded up to the cent, so the stop is never a hair inside 5%.
  return bounceHigh >= floor ? { stop: round(bounceHigh), basis: "bounce high" } : { stop: Math.ceil(floor * 100 - 1e-6) / 100, basis: "5% minimum" };
}

/** Pure: the short as a % of the account for a stop that far above the entry (2% risk / stop distance). */
export const sizeFor = (entry: number, stop: number, cfg = THREE_B) => round1((cfg.riskPct / ((stop / entry - 1) * 100)) * 100);

/**
 * Pure: every 3b setup in the bars, oldest first. `raw` gives the actual (unadjusted) close and volume per date, for
 * the price and dollar-volume filters; without it the bars' own prices are used.
 */
export function findThreeB(bars: Bar[], raw?: Map<string, { c: number; v: number }>, cfg = THREE_B): ThreeB[] {
  const out: ThreeB[] = [];
  const n = bars.length;
  const O = (i: number) => bars[i][1], H = (i: number) => bars[i][2], L = (i: number) => bars[i][3], C = (i: number) => bars[i][4];
  const lowest = (a: number, b: number) => { let m = Infinity; for (let k = Math.max(0, a); k <= b; k++) m = Math.min(m, L(k)); return m; };
  const highest = (a: number, b: number) => { let m = -Infinity; for (let k = Math.max(0, a); k <= b; k++) m = Math.max(m, H(k)); return m; };
  const isRunUpHigh = (i: number) => i >= cfg.minHistory && H(i) >= highest(i - cfg.lookback + 1, i) && H(i) >= cfg.runUp * lowest(i - cfg.lookback + 1, i);

  let i = 0;
  while (i < n) {
    if (!isRunUpHigh(i)) { i++; continue; }
    // The peak, moving up with higher highs, until the first break (a low 40% below it) within 90 trading days.
    let p = i, brk = -1;
    for (let j = i + 1; j < n && j - p <= cfg.breakDays; j++) {
      if (H(j) > H(p)) { p = j; continue; }
      if (L(j) <= H(p) * (1 - cfg.breakPct / 100)) { brk = j; break; }
    }
    if (brk < 0) { i = p + 1; continue; }
    const M = H(p);
    const levelFor = (lo: number) => L(lo) + cfg.retrace * (M - L(lo));
    // The first low, moving down with lower lows; the trigger is the first later day whose high reaches the 50% level.
    let lo = brk, trig = -1, cancel = "", k = brk + 1;
    for (; k < n; k++) {
      if (H(k) > M) { cancel = `traded above the peak on ${bars[k][0]}`; break; }
      if (L(k) < L(lo)) { lo = k; continue; } // a new first low: this is the L1 day, the trigger comes after it
      if (H(k) >= levelFor(lo)) { trig = k; break; }
    }
    const L1 = L(lo), level = levelFor(lo);
    const closeOk = C(p) >= M * (1 - cfg.peakCloseWithin);
    const dropPct = round1((1 - L1 / M) * 100);
    const base = {
      peak: { date: bars[p][0], price: round(M), runUp: round1(M / lowest(p - cfg.lookback + 1, p)), closeOk },
      firstLow: { date: bars[lo][0], price: round(L1), dropPct, daysFromPeak: lo - p },
      level: round(level), target: round(L1 * (1 - cfg.targetBelowLow)),
    };
    const filters = (at: number): ThreeB["filters"] => {
      const rc = raw?.get(bars[at][0])?.c ?? C(at);
      let dv = 0, days = 0;
      for (let q = Math.max(0, at - cfg.advDays + 1); q <= at; q++) { const r = raw?.get(bars[q][0]); dv += (r?.c ?? C(q)) * (r?.v ?? bars[q][5]); days++; }
      const adv = days ? dv / days : null;
      const why = [
        L1 > M * (1 - cfg.firstLowPct / 100) ? `the first low is ${dropPct}% below the peak (needs ${cfg.firstLowPct}% or more)` : "",
        lo - p > cfg.firstLowDays ? `the first low came ${lo - p} trading days after the peak (needs ${cfg.firstLowDays} or fewer)` : "",
        rc < cfg.minPrice ? `actual price $${rc.toFixed(2)} is under $${cfg.minPrice}` : "",
        adv !== null && adv <= cfg.minDollarVolume ? `average daily volume $${(adv / 1e6).toFixed(1)}M is not over $${cfg.minDollarVolume / 1e6}M` : "",
      ].filter(Boolean);
      const flags = [!closeOk ? `wick peak: the peak day closed more than ${cfg.peakCloseWithin * 100}% below its high` : ""].filter(Boolean);
      return { price: round(rc), dollarVolume: adv !== null ? Math.round(adv) : null, ok: why.length === 0, why, flags };
    };
    const none = { entryLevel: null, entry: null, bounceHigh: null, stop: null, stopBasis: null, sizePct: null, exit: null, returnPct: null, accountPct: null };

    if (trig < 0) {
      const at = Math.min(k, n - 1);
      out.push({ ...base, ...none, trigger: null, status: cancel ? "cancelled" : "waiting for trigger", note: cancel ? `Cancelled before the trigger: ${cancel}.` : `Waiting for the bounce to reach $${base.level.toFixed(2)}.`, filters: filters(lo), until: bars[at][0] });
      i = cancel ? k : n;
      continue;
    }

    // Entry: a trade below the level, starting from the trigger day's low; a day that does not break it moves the level to its own low.
    let lvl = L(trig), ent = -1, entPrice = 0, m = trig + 1;
    cancel = "";
    for (; m < n && m - trig <= cfg.entryDays; m++) {
      if (H(m) > M) { cancel = `traded above the peak on ${bars[m][0]}`; break; }
      if (L(m) < lvl) { ent = m; entPrice = Math.min(O(m), lvl); break; }
      lvl = L(m);
    }
    const f = filters(trig);
    const trigger = { date: bars[trig][0], price: round(H(trig)) };
    if (ent < 0) {
      const expired = !cancel && m - trig > cfg.entryDays;
      const at = Math.min(m, n - 1);
      out.push({ ...base, ...none, trigger, entryLevel: round(lvl),
        status: cancel || expired ? "cancelled" : "waiting for entry",
        note: cancel ? `Cancelled before the entry: ${cancel}.` : expired ? `Cancelled: no break in ${cfg.entryDays} trading days after the trigger.` : `Short on a trade below $${round(lvl).toFixed(2)} (the latest day's low).`,
        filters: f, until: bars[at][0] });
      i = cancel || expired ? m : n;
      continue;
    }

    // Exits, first hit: the stop, the target, or the close 60 trading days after the entry.
    const bounceHigh = highest(trig, ent - 1);
    const { stop, basis } = stopFor(entPrice, bounceHigh, cfg);
    const target = base.target;
    const filledAtOpen = O(ent) <= lvl;
    let exit: ThreeB["exit"] = null;
    // The entry day: its high comes after the entry only when the short was filled at the open; its low always does.
    if (filledAtOpen && H(ent) >= stop) exit = { date: bars[ent][0], price: stop, reason: "stop" };
    else if (L(ent) <= target) exit = { date: bars[ent][0], price: target, reason: "target" };
    for (let e = ent + 1; !exit && e < n; e++) {
      if (H(e) >= stop) exit = { date: bars[e][0], price: round(Math.max(O(e), stop)), reason: "stop" };
      else if (L(e) <= target) exit = { date: bars[e][0], price: round(Math.min(O(e), target)), reason: "target" };
      else if (e - ent >= cfg.holdDays) exit = { date: bars[e][0], price: round(C(e)), reason: "time" };
    }
    const entry = { date: bars[ent][0], price: round(entPrice) };
    const last = exit ? bars.findIndex((b) => b[0] === exit!.date) : n - 1;
    const sizePct = sizeFor(entPrice, stop, cfg);
    const returnPct = round1((1 - (exit ? exit.price : C(n - 1)) / entPrice) * 100);
    out.push({ ...base, trigger, entryLevel: round(lvl), entry, bounceHigh: round(bounceHigh), stop, stopBasis: basis, sizePct, exit, returnPct,
      accountPct: round1((returnPct * sizePct) / 100),
      status: exit ? "closed" : "short open",
      note: exit ? `Covered on ${exit.date} at $${exit.price.toFixed(2)} (${exit.reason}).` : `Short open since ${entry.date}; ${n - 1 - ent} of ${cfg.holdDays} trading days used.`,
      filters: f, until: bars[last][0] });
    i = exit ? last + 1 : n;
  }
  return out;
}
