import { describe, expect, it } from "vitest";
import { channelOf } from "../lib/scout/inbox-report";

describe("an inbox bot's channel", () => {
  it("counts one channel's file names together", () => {
    for (const b of ["youtube-thestockmarket-capex-cycle-is-over-12-8-muse", "youtube-thestockmarket-grok", "youtube-thestockmarket-youtube", "youtube-thestockmarket-MUSE", "youtube-tradingfraternity"]) expect(channelOf(b)).toBe("YouTube · thestockmarket");
    for (const b of ["discord-dumb-money-grok-discord", "discord-dumbmoney-12", "discord-dumbmoney-general-chat-grok-discord", "discord-dumbmoney-PRE-earnings-play"]) expect(channelOf(b)).toBe("Discord · dumbmoney");
    expect(channelOf("discord-wallstreetbets-stocks-n-options-grok-discord")).toBe("Discord · wsb");
    expect(channelOf("discord-wsb-17")).toBe("Discord · wsb");
    expect(channelOf("discord-martin-shkreli-discord-grok-discord")).toBe("Discord · shkreli");
    expect(channelOf("discord-meetkevin-alpha-report-2026-11-05")).toBe("Discord · meetkevin");
    expect(channelOf("reddit-wallstreetbets-yen-carry-trade-unwind-grok-stonks")).toBe("Reddit · wallstreetbets");
    expect(channelOf("youtube-realeismanplaybook-why-techs-biggest-companies-are-facing-muse")).toBe("YouTube · eismanplaybook");
    for (const b of ["youtube-enforcer", "youtube-enforcer-2", "youtube-enforcer-grok", "youtube-enforcer-youtube", "youtube-enforcer-ukraine-declares-military-operation-crimea-chaos-mideast-grok"]) expect(channelOf(b)).toBe("YouTube · enforcer");
    expect(channelOf("discord-7")).toBe("Discord · channel not named");
    expect(channelOf("youtube")).toBe("YouTube · channel not named");
    expect(channelOf("stonks-2")).toBe("stonks");
  });
});
