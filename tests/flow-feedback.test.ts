import { describe, expect, it } from "vitest";
import { flowValidationHint } from "../src/client/flow-feedback";
import type { FlowNode } from "../src/core/flow";

const nodes: FlowNode[] = [
  { id: "buy-4c700c7a", type: "buy", assetIds: ["bonk"], budgetUsdc: "100" },
  { id: "condition-04923", type: "condition", operator: "lte", threshold: "" },
  { id: "and-04923", type: "and" },
];

describe("flow editing guidance", () => {
  it("explains a disconnected action without showing its internal identity", () => {
    expect(
      flowValidationHint("buy-4c700c7a needs exactly one input.", nodes),
    ).toBe("Connect one condition to this Buy block.");
  });

  it("distinguishes the Signal input from Boolean condition inputs", () => {
    expect(
      flowValidationHint("condition-04923 needs exactly one input.", nodes),
    ).toBe("Connect a Signal to this Price condition.");
    expect(
      flowValidationHint("and-04923 needs at least two boolean inputs.", nodes),
    ).toBe("Connect at least two conditions to this AND block.");
  });

  it("replaces internal IDs in value errors while preserving the actual reason", () => {
    expect(
      flowValidationHint("buy-4c700c7a needs a valid USDC budget.", nodes),
    ).toBe("Buy needs a valid USDC budget.");
    expect(
      flowValidationHint(
        "condition-04923 needs a positive price threshold.",
        nodes,
      ),
    ).toBe("Price condition needs a positive price threshold.");
  });

  it("preserves graph-wide validation and has no message for a valid graph", () => {
    expect(
      flowValidationHint("Rules cannot contain connection cycles.", nodes),
    ).toBe("Rules cannot contain connection cycles.");
    expect(flowValidationHint(undefined, nodes)).toBeUndefined();
  });
});
