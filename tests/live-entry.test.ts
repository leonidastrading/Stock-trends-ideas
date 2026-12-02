import { describe, expect, it } from "vitest";
import { liveEntry, sessionOpen } from "@/lib/scout/live-entry";

const cal = [{ date: "2026-11-23", open: "09:30", close: "16:00" }, { date: "2026-11-27", open: "09:30", close: "13:00" }];

describe("entry at the time of the card", () => {
  it("knows when the regular session is open (holidays and half days from the calendar)", () => {
    expect(sessionOpen(cal, "2026-11-23", 9 * 60 + 29)).toBe(false);
    expect(sessionOpen(cal, "2026-11-23", 9 * 60 + 30)).toBe(true);
    expect(sessionOpen(cal, "2026-11-23", 16 * 60)).toBe(false);
    expect(sessionOpen(cal, "2026-11-27", 13 * 60 + 5)).toBe(false); // half day after Thanksgiving
    expect(sessionOpen(cal, "2026-11-26", 11 * 60)).toBe(false); // Thanksgiving: no session
  });

  it("takes the live prices while open, nothing when closed or when the price is stale", async () => {
    const now = new Date("2026-11-23T16:00:00Z"); // 11:00 AM ET Monday
    const at = new Date(now.getTime() - 60_000).toISOString();
    const data = { getCalendar: async () => cal, getSnapshots: async () => ({ ABC: { price: 12.5, at }, SPY: { price: 600, at }, XLK: { price: 250, at: "2026-11-20T21:00:00Z" } }) } as never;
    expect(await liveEntry(data, ["ABC", "SPY", "XLK"], now)).toEqual({ ABC: 12.5, SPY: 600 });
    expect(await liveEntry(data, ["ABC", "SPY"], new Date("2026-11-23T22:00:00Z"))).toBeNull(); // 5 PM ET: next open
    expect(await liveEntry(data, ["XLK", "SPY"], now)).toBeNull(); // stale price for the stock itself
  });
});

import { entryTimeOf, liveEntryDetail, liveEntryFields } from "@/lib/scout/live-entry";
import { etToIso } from "@/lib/time";

describe("live entry detail: the quote beside the price, and why not", () => {
  const now = new Date("2026-11-23T16:00:00Z"); // 11:00 AM ET Monday
  const at = new Date(now.getTime() - 42_000).toISOString();
  const snaps = { ABC: { price: 12.5, at, bid: 12.48, ask: 12.52, mid: 12.5 }, SPY: { price: 600, at }, XLK: { price: 250, at: "2026-11-20T21:00:00Z" } };

  it("uses the last trade (not the midpoint) and records the bid, the ask and the trade's age", async () => {
    const r = await liveEntryDetail({ getCalendar: async () => cal, getSnapshots: async () => snaps } as never, ["ABC", "SPY"], now);
    expect(r).toMatchObject({ ok: true, prices: { ABC: 12.5, SPY: 600 }, quote: { price: 12.5, bid: 12.48, ask: 12.52, ageSeconds: 42, basis: "last trade" } });
    if (r.ok) expect(liveEntryFields(r)).toEqual({ entryAt: now.toISOString(), entryBasis: "live: last trade", entryBid: 12.48, entryAsk: 12.52, entryTradeAgeS: 42, entryQuoteSource: "IEX" });
  });
  it("says why for each of the four ways it returns nothing, and tells a closed market apart", async () => {
    const ok = { getCalendar: async () => cal, getSnapshots: async () => snaps };
    expect(await liveEntryDetail({ ...ok, getCalendar: async () => { throw new Error("503"); } } as never, ["ABC"], now)).toMatchObject({ ok: false, closed: false, reason: "calendar request failed: 503" });
    expect(await liveEntryDetail({ ...ok, getSnapshots: async () => { throw new Error("429 too many requests"); } } as never, ["ABC"], now)).toMatchObject({ ok: false, closed: false, reason: "price request failed: 429 too many requests" });
    expect(await liveEntryDetail(ok as never, ["XLK"], now)).toMatchObject({ ok: false, closed: false, reason: expect.stringContaining("last trade for XLK is") });
    expect(await liveEntryDetail({ ...ok, getCalendar: async () => cal.map(() => { throw new Error("odd"); }) } as never, ["ABC"], now)).toMatchObject({ ok: false, closed: false, reason: "calendar request failed: odd" });
    expect(await liveEntryDetail({ getCalendar: async () => cal, getSnapshots: async () => { return null as never; } } as never, ["ABC"], now)).toMatchObject({ ok: false, reason: "no price returned for ABC" });
    expect(await liveEntryDetail(ok as never, ["ABC"], new Date("2026-11-27T18:30:00Z"))).toMatchObject({ ok: false, closed: true, reason: "market closed at 13:30 ET (session 09:30 to 13:00)" });
  });
});

describe("true entry time", () => {
  it("uses the recorded moment, else the card's minute for a same-day entry in the session, else the open", () => {
    expect(entryTimeOf({ entryDate: "2026-12-01", entryAt: "2026-12-01T15:41:07.000Z", entryBasis: "live: last trade" })).toMatchObject({ basis: "live: last trade", label: "2026-12-01 10:41 ET" });
    // CTSO-like: written 25 Nov 10:41 ET, entered at the 27 Nov open (the live entry missed).
    expect(entryTimeOf({ entryDate: "2026-11-27", cardAt: "2026-11-25T15:41:00.000Z" })).toMatchObject({ basis: "open", label: "2026-11-27 09:30 ET" });
    expect(entryTimeOf({ entryDate: "2026-11-30", cardAt: "2026-11-30T17:12:00.000Z" })).toMatchObject({ basis: "live (the card's minute)", label: "2026-11-30 12:12 ET" });
    expect(entryTimeOf({ entryDate: "2026-11-30", cardAt: "2026-11-30T12:00:00.000Z" })).toMatchObject({ basis: "open", label: "2026-11-30 09:30 ET" }); // written 7 AM: that day's open
    expect(entryTimeOf({ entryDate: null })).toBeNull();
    expect(etToIso("2026-11-30", "09:30")).toBe("2026-11-30T14:30:00.000Z");
    expect(etToIso("2026-07-01", "09:30")).toBe("2026-07-01T13:30:00.000Z");
  });
});
