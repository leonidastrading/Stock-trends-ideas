import { describe, expect, it } from "vitest";
import { tidyCard } from "@/lib/scout/store";

describe("tidyCard", () => {
  it("drops the prompt's 'Long or short?' from the start of a thesis (cards #723, #887)", () => {
    expect(tidyCard({ thesis: "Long or short? Short METC: the stock lost 28%." }).thesis).toBe("Short METC: the stock lost 28%.");
    expect(tidyCard({ thesis: "Long NBIS: demand." }).thesis).toBe("Long NBIS: demand.");
  });
});
