import { describe, expect, it } from "vitest";
import { platformInName, platformOf } from "@/lib/scout/source-icon";

describe("the platform icon on an inbox document's row", () => {
  it("reads the platform from the file name", () => {
    expect(platformInName("inbox/2026-12-06-0401-youtube-meetkevin-we-need-to-talk-about-tesla-muse.json")).toBe("youtube");
    expect(platformInName("2026-11-29-discord-dumbmoney-2")).toBe("discord");
    expect(platformInName("2026-12-02-reddit-wallstreetbets-grok")).toBe("reddit");
    expect(platformInName("2026-12-01-x-unusual-whales-grok")).toBe("x");
    expect(platformInName("2026-12-04-enforcer-MUSE")).toBeNull();
  });
  it("falls back to the stored source type, then to other or pasted", () => {
    expect(platformOf("inbox/2026-12-04-enforcer-MUSE.json", "github", "youtube")).toBe("youtube");
    expect(platformOf("inbox/2026-12-04-notes.json", "github", null)).toBe("other");
    expect(platformOf("pasted 2026-12-05", "pasted or posted", null)).toBe("pasted");
  });
});
