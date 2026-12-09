import { describe, expect, it } from "vitest";
import { isValidElement } from "react";
import { inline } from "@/app/chat/render";

const hrefs = (nodes: unknown[]) => nodes.flatMap((n) => (isValidElement(n) && typeof (n.props as { href?: string }).href === "string" ? [(n.props as { href: string }).href] : []));

describe("chat links", () => {
  it("links 'investigation #39' to the investigation and 'card #767' to the card", () => {
    const links = hrefs(inline("a follow-up on investigation #39; see card #767", new Set()));
    expect(links).toContain("/investigate#inv-39");
    expect(links).toContain("/cards/767");
    expect(links).not.toContain("/cards/39");
  });
});
