import { describe, expect, it } from "vitest";
import { dotDetails, dotsDue, DOTS_DESK, type DotIdea } from "../lib/scout/dots";
import { duplicateOf } from "../lib/scout/dedupe";
import { PLAYER_LABEL, playerOf, studyReason } from "../lib/scout/scoreboard";

describe("Dots desk", () => {
  it("scans on weekdays from 9:05 AM ET, once a day", () => {
    expect(DOTS_DESK.at).toBe(9 * 60 + 5);
    expect(dotsDue({ date: "2026-12-03", minutes: 9 * 60 + 4 }, "2026-12-02")).toBe("later");
    expect(dotsDue({ date: "2026-12-03", minutes: 9 * 60 + 5 }, "2026-12-02")).toBe("due");
    expect(dotsDue({ date: "2026-12-03", minutes: 14 * 60 }, "2026-12-03")).toBe("done");
    expect(dotsDue({ date: "2026-12-05", minutes: 10 * 60 }, null)).toBe("weekend");
  });
  it("scores the desk's own cards on their own leaderboard line, and a Dots idea you sent as yours", () => {
    expect(playerOf("scout", "dots: Ohio crypto kiosk ban push")).toBe("scout_dots");
    expect(PLAYER_LABEL.scout_dots).toBe("Scout · Dots desk");
    expect(studyReason("scout_dots")).toBeNull();
    expect(playerOf("human", "dots: Ohio crypto kiosk ban push")).toBe("you");
  });
  it("does not research the same stock and side twice (the usual repeat check)", () => {
    const existing = [{ cardId: 700, createdAt: "2026-12-02T14:10:00Z", symbol: "DGX", direction: "long" as const, player: "scout_dots" as const }];
    expect(duplicateOf(existing, { origin: "scout", term: "dots: Measles surge drives titer tests", symbol: "DGX", direction: "long" })?.cardId).toBe(700);
    expect(duplicateOf(existing, { origin: "scout", term: "dots: Lab cuts", symbol: "DGX", direction: "short" })).toBeNull();
  });
  it("tells research the chain, why the market may not have it, and what to check", () => {
    const t = { title: "Drought pumps", one_line: "Long GRC.", chain: ["Reservoirs fall", "Emergency transfers", "Pump orders"], tickers: ["GRC"], direction: "long", why_not_obvious: "Local papers only.", evidence: [{ at: "2026-12-02T10:00:00Z", source: "KARK", headline: "Arkansas city gets emergency water transfer" }], confirm_with: "Drought Monitor", breaks_it: "A wet December", horizon_days: 90, confidence: 25 } as unknown as DotIdea;
    const d = dotDetails(t, "2026-12-03");
    expect(d).toContain("Second-order idea from the Dots desk (2026-12-03): Drought pumps. Long GRC.");
    expect(d).toContain("Chain: Reservoirs fall → Emergency transfers → Pump orders.");
    expect(d).toContain("2026-12-02 [KARK] Arkansas city gets emergency water transfer");
    expect(d).toContain("Do not promote on the story alone.");
  });
});
