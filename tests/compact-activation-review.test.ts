import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import { GraphVaultReview } from "../src/components/graph-vault-review";
import type { useGraphVault } from "../src/client/use-graph-vault";
import { createAutomationRuntime } from "../src/core/automation";
import { ASSETS } from "../src/core/registry";
function markup() {
  const flow = {
    version: 1 as const,
    nodes: [
      { id: "s", type: "signal" as const, assetId: "solana" },
      {
        id: "c",
        type: "condition" as const,
        operator: "gte" as const,
        threshold: "50",
      },
      { id: "b", type: "buy" as const, assetIds: ["bonk"], budgetUsdc: "10" },
    ],
    edges: [
      { id: "a", source: "s", target: "c" },
      { id: "b", source: "c", target: "b" },
    ],
  };
  const controller = {
    pending: false,
    error: "",
    retryingSubmission: false,
    closeReview: () => {},
    approve: async () => {},
    review: {
      group: {
        members: [
          {
            strategyId: "member",
            assetId: "bonk",
            definition: {
              action: {
                type: "buy",
                assetId: "bonk",
                amountAtomic: "10000000",
              },
              start: {
                condition: { type: "flow_action", flow, actionNodeId: "b" },
              },
            },
            runtime: createAutomationRuntime("member"),
          },
        ],
      },
      transactions: [
        {
          strategyId: "member",
          requestId: "request",
          vaultAddress: "11111111111111111111111111111111",
          summary: {
            asset: "BONK",
            inputAmountAtomic: "10000000",
            inputDecimals: 6,
            inputSymbol: "USDC",
            slippageBps: 50,
            executionBudgetLamports: "1000000",
          },
        },
      ],
    },
  } as unknown as ReturnType<typeof useGraphVault>;
  return renderToStaticMarkup(
    createElement(GraphVaultReview, { controller, assets: ASSETS }),
  );
}
describe("compact connected-wallet activation review", () => {
  it("shows each funding amount once with no redundant wallet selector", () => {
    const html = markup();
    expect(html.match(/10 USDC/g)).toHaveLength(1);
    expect(html.match(/0\.001 SOL/g)).toHaveLength(1);
    expect(html).not.toContain("<select");
    expect(html).toContain("Approve &amp; activate");
    expect(html).toContain("Activate plan");
  });
  it("keeps consequential permissions, custody and fees in one closed details disclosure", () => {
    const html = markup();
    expect(html.match(/<details/g)).toHaveLength(1);
    expect(html).not.toContain('open=""');
    expect(html).toContain("Oskren holds the execution reserve");
    expect(html).toContain("account rent");
    expect(html).toContain("no scheduled expiry");
    expect(html).toContain("0.5%");
    expect(html).toContain("Unused execution SOL is refundable");
  });
});
