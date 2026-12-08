import { describe, expect, it } from "vitest";
import { findOpenFlowPosition } from "../src/client/flow-layout";

describe("new flow block placement", () => {
  it("keeps a free chosen position without moving existing blocks", () => {
    const nodes = [{ position: { x: 0, y: 60 } }];
    const before = structuredClone(nodes);
    expect(findOpenFlowPosition(nodes, { x: 292, y: 60 })).toEqual({
      x: 292,
      y: 60,
    });
    expect(nodes).toEqual(before);
  });

  it("keeps a Buy added after Signal from covering its existing Condition", () => {
    const nodes = [
      { position: { x: 0, y: 60 } },
      { position: { x: 292, y: 60 } },
      { position: { x: 584, y: 60 } },
    ];
    expect(findOpenFlowPosition(nodes, { x: 292, y: 60 })).toEqual({
      x: 292,
      y: 232,
    });
  });

  it("finds a free row when mobile additions or palette drops cover existing blocks", () => {
    const nodes = [
      { position: { x: 0, y: 0 } },
      { position: { x: 0, y: 172 } },
      { position: { x: 0, y: 344 } },
    ];
    expect(findOpenFlowPosition(nodes, { x: 0, y: 172 })).toEqual({
      x: 0,
      y: 516,
    });
  });

  it("avoids partial overlaps and preserves connector clearance", () => {
    const nodes = [{ position: { x: 40, y: 40 } }];
    expect(findOpenFlowPosition(nodes, { x: 250, y: 100 })).toEqual({
      x: 250,
      y: 272,
    });
    expect(findOpenFlowPosition(nodes, { x: 296, y: 40 })).toEqual({
      x: 296,
      y: 40,
    });
  });

  it("uses the canvas fallback position for legacy nodes without saved coordinates", () => {
    expect(findOpenFlowPosition([{}], { x: 0, y: 0 })).toEqual({
      x: 0,
      y: 172,
    });
  });

  it("keeps positions within graph limits when space below is exhausted", () => {
    expect(
      findOpenFlowPosition([{ position: { x: 0, y: 100_000 } }], {
        x: 0,
        y: 100_000,
      }),
    ).toEqual({ x: 0, y: 99_828 });
    expect(findOpenFlowPosition([], { x: -200_000, y: -200_000 })).toEqual({
      x: -100_000,
      y: -100_000,
    });
    expect(findOpenFlowPosition([], { x: Infinity, y: 0 })).toBeNull();
  });

  it("uses actual dimensions for tall or wide existing cards", () => {
    expect(
      findOpenFlowPosition(
        [{ position: { x: 0, y: 0 }, width: 220, height: 350 }],
        { x: 0, y: 0 },
      ),
    ).toEqual({ x: 0, y: 516 });
    expect(
      findOpenFlowPosition(
        [{ position: { x: 0, y: 0 }, width: 400, height: 144 }],
        { x: 292, y: 0 },
      ),
    ).toEqual({ x: 292, y: 172 });
  });
});
