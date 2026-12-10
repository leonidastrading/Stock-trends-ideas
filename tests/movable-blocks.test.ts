import { describe, expect, it } from "vitest";
import { moveTo, orderOf } from "@/components/MovableBlocks";

describe("Home 2: blocks that can be moved", () => {
  it("keeps a saved order, drops blocks that are gone and adds new ones at the end", () => {
    expect(orderOf(["c", "a", "gone", "a"], ["a", "b", "c"])).toEqual(["c", "a", "b"]);
    expect(orderOf([], ["a", "b"])).toEqual(["a", "b"]);
  });

  it("moves a block to where another one is, up or down", () => {
    expect(moveTo(["a", "b", "c", "d"], "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(moveTo(["a", "b", "c", "d"], "d", "a")).toEqual(["d", "a", "b", "c"]);
    expect(moveTo(["a", "b"], "a", "a")).toEqual(["a", "b"]);
    expect(moveTo(["a", "b"], "x", "a")).toEqual(["a", "b"]);
  });
});
