import { describe, expect, it } from "vitest";
import { dealKey, isTakeoverCard } from "@/lib/scout/deal-filter";

describe("the Ideas page's Takeover filter", () => {
  it("finds cards whose headline is about a takeover, buyout or merger", () => {
    for (const t of [
      "AstraZeneca reportedly near $10.5 billion Rhythm buyout; Rhythm shares could rise",
      "Appeals court keeps Nexstar's Tegna takeover frozen; Nexstar could slip further",
      "Altria and Japan Tobacco may jointly bid for Imperial Brands; Altria could slip",
      "Sanofi accepts profit hit to buy Insmed; deal likely closes, lifting Insmed",
      "Northern Star rejects Gold Fields' $25 billion bid; Gold Fields' stock may give back gains",
      "Brand-licensing firm Authentic Brands lines up partners in pursuit of Mattel; possible buyout",
      "Targa reportedly in talks to buy Kinetik; buyer's shares may keep slipping",
      "Long Lumentum on a wide Marvell merger-arb spread",
      "Oatly's top shareholder makes a low bid; the board says reject it",
      "Rhythm takeover chatter: reported Lilly $150 bid vs $117 stock",
    ]) expect(isTakeoverCard(t), t).toBe(true);
  });
  it("leaves the rest out", () => {
    for (const t of [
      "Costco $30 special dividend: staples bid into Nov 24 record date",
      "Principal Financial's websites, apps and call centers go down at once",
      "Cleveland-Cliffs finance chief buys 100,000 shares as stock slides 20%",
      "Half of IonQ's sales growth comes from a bought chip factory, not quantum computing",
      "Medline's private equity owners keep selling stock; shares may lag",
      "YouTube host plans to buy Leidos and hold it; stock is beating a falling market",
      "Starbucks hires banks to sell its Japan business; may free cash",
    ]) expect(isTakeoverCard(t), t).toBe(false);
  });
  it("keeps the cards Vadim checked out of it, whatever their headline says", () => {
    expect(dealKey({ id: 873, title: "Mattel takeover talk may lift rival Hasbro's shares, though evidence is thin", direction: "long" })).toBe("other");
    expect(dealKey({ id: 1067, title: "AstraZeneca reportedly near $10.5 billion Rhythm buyout; Rhythm shares could rise", direction: "long" })).toBe("takeover");
  });
  it("takes longs only: no buyer shorts, no betting a rumor pop will fade", () => {
    expect(dealKey({ id: 343, title: "CrowdStrike agrees to buy Zscaler with its own stock; buyer's shares may lag", direction: "short" })).toBe("other");
    expect(dealKey({ id: 411, title: "Cognizant rises on reported talks to buy parts of S&P Global; may fade", direction: "short" })).toBe("other");
  });
});
