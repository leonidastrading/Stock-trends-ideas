import { describe, expect, it } from "vitest";
import { notStock, untokenize } from "../lib/scout/st-trending";

describe("a tokenized stock on Stocktwits", () => {
  const i = { rank: 2, symbol: "NVDA.X", name: "NVIDIA Tokenized Stock (Robinhood)", exchange: "CRYPTO", sector: null, watchers: 245, summary: null, price: 180, headlines: [] };
  it("is shown as the US stock it tracks", () => {
    const u = untokenize(i);
    expect(u.symbol).toBe("NVDA");
    expect(u.name).toBe("NVIDIA (trending on Stocktwits as the tokenized NVDA.X)");
    expect(notStock(u)).toBe(false);
  });
  it("leaves real crypto alone", () => {
    expect(untokenize({ ...i, symbol: "BTC.X", name: "Bitcoin" }).symbol).toBe("BTC.X");
  });
});
