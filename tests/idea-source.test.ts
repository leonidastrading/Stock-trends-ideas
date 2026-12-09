import { describe, expect, it } from "vitest";
import { ideaSource } from "../lib/scout/importer";
import { buildUserPrompt } from "../lib/scout/prompt";

describe("an imported idea names its real source, not Vadim", () => {
  it("names the platform and the bot's file from a bot inbox file", () => {
    const t = ideaSource({ source: "bot", sources: ["MarketBeat"] }, "2026-12-09-1839-discord-dumbmoney-genera", { kind: "inbox", path: "inbox/2026-12-09-1839-discord-dumbmoney-general-chat-grok-discord.json" });
    expect(t).toContain('"2026-12-09-1839-discord-dumbmoney-general-chat-grok-discord"');
    expect(t).toContain("Platforms named: Discord, Grok.");
    expect(t).toContain("Its own sources: MarketBeat.");
    expect(ideaSource({ source: "bot" }, "reddit-wallstreetbets-yt-recap")).toContain("Reddit, YouTube");
  });
  it("tells research the words are the source's and keeps Vadim's own notes as his", () => {
    const base = { origin: "human" as const, term: "BULL", kindHint: null, tickersHint: ["BULL"], observation: "CEO bought 200,000 shares", today: "2026-12-09", results: [] };
    const bot = buildUserPrompt({ ...base, from: ideaSource({ source: "bot" }, "x", { path: "inbox/discord-dumbmoney.json" }) });
    expect(bot).toContain("Not Vadim's own observation");
    expect(bot).toContain("The idea as that source gave it (its words, not Vadim's)");
    expect(bot).not.toContain("Vadim noticed this himself");
    const own = buildUserPrompt(base);
    expect(own).toContain("Vadim noticed this himself");
    expect(own).toContain("Vadim's observation, in his words");
  });
});
