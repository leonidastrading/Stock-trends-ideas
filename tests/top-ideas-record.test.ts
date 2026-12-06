import { describe, expect, it } from "vitest";
import { listings, score, summarise } from "@/lib/scout/top-ideas-record";

const idea = (o: object) => ({ title: "Bitcoin falls", tickers: ["MSTR", "COIN"], direction: "short" as const, summary: "", source: "Dumb Money, WallStreetBets", date: "2026-12-05", importance: 4, breaking: false, card_id: 0, ...o });

describe("track record of the Inbox summary's top ideas", () => {
  it("counts an idea once, from the first summary that listed it", () => {
    const { listings: ls, noDirection } = listings([
      { createdAt: "2026-12-05T21:44:00Z", ideas: [idea({ breaking: true, source: "Meet Kevin", card_id: 528 }), idea({ tickers: ["QQQ"], direction: "none" })] },
      { createdAt: "2026-12-04T14:00:00Z", ideas: [idea({})] },
    ]);
    expect(noDirection).toBe(1);
    expect(ls).toHaveLength(1);
    expect(ls[0]).toMatchObject({ ticker: "MSTR", direction: "short", firstDay: "2026-12-04", times: 2, breaking: true, cardId: 528 });
    expect(ls[0].sources.sort()).toEqual(["Dumb Money", "Meet Kevin", "WallStreetBets"]);
  });

  it("starts a new call when the same stock and side come back much later", () => {
    const { listings: ls } = listings([
      { createdAt: "2026-11-10T14:00:00Z", ideas: [idea({})] },
      { createdAt: "2026-12-04T14:00:00Z", ideas: [idea({})] },
    ]);
    expect(ls.map((l) => l.firstDay)).toEqual(["2026-11-10", "2026-12-04"]);
  });

  it("measures from the next day's open, in the idea's direction, against SPY", () => {
    const bars = [{ date: "2026-12-04", o: 90, c: 80 }, { date: "2026-12-07", o: 80, c: 72 }, { date: "2026-12-08", o: 72, c: 64 }];
    const spy = [{ date: "2026-12-04", o: 500, c: 500 }, { date: "2026-12-07", o: 500, c: 495 }, { date: "2026-12-08", o: 495, c: 490 }];
    const s = score({ direction: "short", firstDay: "2026-12-04" }, bars, spy)!;
    // The fall on the day it was listed (90 to 80) is not counted: the entry is the next open, 80.
    expect(s.entryDate).toBe("2026-12-07");
    expect(s.ret).toBeCloseTo(0.2, 6);
    expect(s.vs).toBeCloseTo(0.2 - 0.02, 6);
    expect(s.retH).toBeNull();
    expect(score({ direction: "short", firstDay: "2026-12-08" }, bars, spy)).toBeNull();
  });

  it("summarises a group", () => {
    const mk = (vs: number) => ({ entryDate: "", entry: 1, lastDate: "", last: 1, sessions: 1, ret: vs, vs, retH: null, vsH: null });
    expect(summarise([mk(0.1), mk(-0.02), null])).toMatchObject({ n: 2, beat: 0.5, nH: 0 });
    expect(summarise([]).avgVs).toBeNull();
  });
});
