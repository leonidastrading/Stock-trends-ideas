import { describe, expect, it } from "vitest";
import { marketDayText } from "@/lib/scout/market-day";

const s = (date: string, close = "16:00") => ({ date, open: "09:30", close });
// Thursday Dec 3 to Wednesday Dec 9, 2026 (Dec 6 is a Sunday).
const week = [s("2026-12-03"), s("2026-12-04"), s("2026-12-07"), s("2026-12-08"), s("2026-12-09")];

describe("market day", () => {
  it("on a Sunday: closed for the weekend, last session Friday, next Monday, and weekend news not yet traded", () => {
    const t = marketDayText(new Date("2026-12-06T17:46:00Z"), week);
    expect(t).toContain("MARKET DAY: Sunday, Dec 6, 2026, 12:46 PM ET. The US stock market is closed (weekend).");
    expect(t).toContain("Last session: Friday, Dec 4");
    expect(t).toContain("Next session: Monday, Dec 7, opens 9:30 AM ET");
    expect(t).toMatch(/has had no session to move in/);
    // Every date ahead with its weekday (card #811 called Tue Dec 8 "Thursday").
    expect(t).toContain("Days ahead: Mon Dec 7, Tue Dec 8, Wed Dec 9, Thu Dec 10");
  });

  it("during the session: open, with no last or next session lines", () => {
    const t = marketDayText(new Date("2026-12-07T15:00:00Z"), week);
    expect(t).toMatch(/^MARKET DAY: Monday, Dec 7, 2026, 10:00 AM ET\. The US stock market is open now \(regular session until 4:00 PM ET\)\.\nDays ahead: [^\n]+$/);
  });

  it("before the open and after the close of a trading day", () => {
    expect(marketDayText(new Date("2026-12-07T12:00:00Z"), week)).toMatch(/not open yet today \(opens 9:30 AM ET\)[\s\S]*Last session: Friday, Dec 4[\s\S]*Next session: Monday, Dec 7/);
    expect(marketDayText(new Date("2026-12-07T22:00:00Z"), week)).toMatch(/closed for the day \(after hours\)[\s\S]*Last session: Monday, Dec 7[\s\S]*Next session: Tuesday, Dec 8/);
  });

  it("a weekday with no session is a market holiday", () => {
    expect(marketDayText(new Date("2026-12-25T15:00:00Z"), [s("2026-12-24", "13:00"), s("2026-12-28")])).toMatch(/closed \(market holiday\)[\s\S]*Last session: Thursday, Dec 24[\s\S]*Next session: Monday, Dec 28/);
  });
});
