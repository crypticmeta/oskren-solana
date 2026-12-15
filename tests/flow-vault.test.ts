import { describe, expect, it } from "vitest";
import { compileFlowVaultMembers } from "../src/core/flow-vault";
import { evaluateFlow, type FlowGraph } from "../src/core/flow";
import {
  automationPredicateSchema,
  automationAssetIds,
  evaluateAutomationPredicate,
} from "../src/core/automation";
import { ASSETS } from "../src/core/registry";
import type { PlanAllocation, Prices } from "../src/core/types";
const now = Date.UTC(2026, 11, 15);
function graph(logic: "and" | "or" = "or", invert = false): FlowGraph {
  return {
    version: 1,
    nodes: [
      { id: "s1", type: "signal", assetId: "solana" },
      { id: "s2", type: "signal", assetId: "bitcoin" },
      { id: "c1", type: "condition", operator: "gte", threshold: "50" },
      { id: "c2", type: "condition", operator: "lte", threshold: "100" },
      { id: "gate", type: logic },
      ...(invert ? [{ id: "invert", type: "not" as const }] : []),
      { id: "buy", type: "buy", assetIds: ["bonk"], budgetUsdc: "10" },
      { id: "sell", type: "sell", assetIds: ["dogwifcoin"], sellBps: 5000 },
    ],
    edges: [
      ["s1", "c1"],
      ["s2", "c2"],
      ["c1", "gate"],
      ["c2", "gate"],
      ...(invert ? [["gate", "invert"]] : []),
      [invert ? "invert" : "gate", "buy"],
      ["c1", "sell"],
    ].map(([source, target], i) => ({ id: `e${i}`, source, target })),
  };
}
const allocations: PlanAllocation[] = [
  {
    actionNodeId: "buy",
    assetId: "bonk",
    inputAssetId: "usd-coin",
    direction: "entry",
    allocatedAtomic: "10000000",
    saleAtomic: "10000000",
  },
  {
    actionNodeId: "sell",
    assetId: "dogwifcoin",
    inputAssetId: "dogwifcoin",
    direction: "exit",
    allocatedAtomic: "18014398509481986246",
    saleAtomic: "9007199254740993123",
  },
];
function prices(a: string | null, b: string | null, offset = 0): Prices {
  return Object.fromEntries(
    [
      ["solana", a],
      ["bitcoin", b],
    ].map(([assetId, priceUsd]) => [
      assetId,
      {
        assetId,
        priceUsd,
        source: "coingecko",
        observedAt: new Date(now + offset).toISOString(),
        fetchedAt: new Date(now + offset).toISOString(),
      },
    ]),
  ) as Prices;
}
describe("visual graph vault domain bridge", () => {
  it("collects independent signals and every target from a graph-backed definition", () => {
    const member = compileFlowVaultMembers(
      graph(),
      allocations,
      ASSETS,
      "Graph",
    )[0];
    expect(new Set(automationAssetIds(member.definition))).toEqual(
      new Set(["solana", "bitcoin", "bonk", "dogwifcoin"]),
    );
  });
  it.each(["and", "or"] as const)(
    "preserves %s branch truth and freshness for each frozen action",
    (logic) => {
      for (const inverted of [false, true]) {
        const flow = graph(logic, inverted),
          members = compileFlowVaultMembers(flow, allocations, ASSETS, "Graph");
        for (const observations of [
          prices("55", "90"),
          prices("40", "110"),
          prices("55", null),
          prices(null, "90"),
          prices("55", "90", -121000),
          prices("55", "90", 6000),
          {},
        ]) {
          const expected = evaluateFlow(flow, observations, now).actions;
          for (const member of members)
            expect(
              evaluateAutomationPredicate(member.definition.start!.condition, {
                prices: observations,
                nowMs: now,
              }),
            ).toBe(expected[member.actionNodeId].outcome);
        }
      }
    },
  );
  it("does not allow a true OR branch to hide an unknown upstream price at the action boundary", () => {
    const member = compileFlowVaultMembers(
      graph(),
      allocations,
      ASSETS,
      "Graph",
    )[0];
    expect(
      evaluateAutomationPredicate(member.definition.start!.condition, {
        prices: prices("55", null),
        nowMs: now,
      }),
    ).toBe("unknown");
  });
  it("keeps per-action amounts exact and directions independent", () => {
    const members = compileFlowVaultMembers(
      graph(),
      allocations,
      ASSETS,
      "Graph",
    );
    expect(members.map((m) => m.definition.action)).toEqual([
      { type: "buy", assetId: "bonk", amountAtomic: "10000000" },
      {
        type: "sell",
        assetId: "dogwifcoin",
        amountAtomic: "9007199254740993123",
      },
    ]);
    expect(
      members.every(
        (m) => !m.definition.repeat && m.definition.start!.mode === "level",
      ),
    ).toBe(true);
  });
  it.each(
    (
      [
        allocations.slice(0, 1),
        [...allocations, allocations[0]],
        [{ ...allocations[0], direction: "exit" }, allocations[1]],
        [{ ...allocations[0], inputAssetId: "bonk" }, allocations[1]],
        [{ ...allocations[0], assetId: "dogwifcoin" }, allocations[1]],
        [{ ...allocations[0], saleAtomic: "0" }, allocations[1]],
        [
          { ...allocations[0], saleAtomic: "18446744073709551616" },
          allocations[1],
        ],
      ] as PlanAllocation[][]
    ).map((snapshot) => ({ snapshot })),
  )(
    "rejects incomplete, duplicated or mismatched funding snapshots",
    ({ snapshot }) => {
      expect(() =>
        compileFlowVaultMembers(graph(), snapshot, ASSETS, "Graph"),
      ).toThrow();
    },
  );
  it("retains every funded target when a Buy uses multiple assets", () => {
    const flow = graph();
    const buy = flow.nodes.find((n) => n.id === "buy")!;
    if (buy.type !== "buy") throw new Error("Expected Buy");
    buy.assetIds = ["bonk", "dogwifcoin"];
    const frozen = [
      { ...allocations[0], saleAtomic: "5000000" },
      { ...allocations[0], assetId: "dogwifcoin", saleAtomic: "5000000" },
      allocations[1],
    ];
    const members = compileFlowVaultMembers(flow, frozen, ASSETS, "Graph");
    expect(members.map((m) => [m.actionNodeId, m.assetId])).toEqual([
      ["buy", "bonk"],
      ["buy", "dogwifcoin"],
      ["sell", "dogwifcoin"],
    ]);
  });
  it("rejects a frozen Buy amount that differs from its approved graph budget", () => {
    expect(() =>
      compileFlowVaultMembers(
        graph(),
        [{ ...allocations[0], saleAtomic: "9000000" }, allocations[1]],
        ASSETS,
        "Graph",
      ),
    ).toThrow("graph budget");
  });
  it("rejects non-classic trade targets and allocations exceeding the snapshot", () => {
    expect(() =>
      compileFlowVaultMembers(
        graph(),
        allocations,
        ASSETS.map((a) =>
          a.id === "bonk" ? { ...a, tokenProgram: "unsupported" } : a,
        ),
        "Graph",
      ),
    ).toThrow();
    expect(() =>
      compileFlowVaultMembers(
        graph(),
        [{ ...allocations[0], allocatedAtomic: "1" }, allocations[1]],
        ASSETS,
        "Graph",
      ),
    ).toThrow();
  });
  it("counts embedded graph nodes in the aggregate predicate bound", () => {
    const leaf = { type: "flow_action", flow: graph(), actionNodeId: "buy" };
    expect(
      automationPredicateSchema.safeParse({
        type: "and",
        conditions: Array.from({ length: 20 }, () => leaf),
      }).success,
    ).toBe(false);
  });
  it("rejects a missing selected action and oversized graphs before evaluation", () => {
    expect(
      automationPredicateSchema.safeParse({
        type: "flow_action",
        flow: graph(),
        actionNodeId: "s1",
      }).success,
    ).toBe(false);
    const flow = graph();
    flow.nodes.push(
      ...Array.from({ length: 101 }, (_, i) => ({
        id: `extra${i}`,
        type: "signal" as const,
        assetId: "solana",
      })),
    );
    expect(
      automationPredicateSchema.safeParse({
        type: "flow_action",
        flow,
        actionNodeId: "buy",
      }).success,
    ).toBe(false);
  });
});
