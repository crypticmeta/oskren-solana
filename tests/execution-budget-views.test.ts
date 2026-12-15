import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ExecutionReserveLine,
  executionBudgetRequestNotice,
  executionBudgetNetworkFeeLabel,
} from "../src/components/execution-budget";
describe("execution reserve disclosure", () => {
  it("discloses exact SOL, service custody and failed-attempt costs before approval", () => {
    const html = renderToStaticMarkup(
      createElement(ExecutionReserveLine, { lamports: "1000000" }),
    );
    expect(html).toContain("0.001");
    expect(html).toContain("Refundable execution reserve");
    expect(html).toContain("Oskren holds this SOL separately");
    expect(html).toContain("on-chain failed attempts");
    expect(html).toContain("Execution pauses");
  });
  it("does not claim a reserve transfer for graph members that allocate zero", () => {
    expect(
      renderToStaticMarkup(
        createElement(ExecutionReserveLine, { lamports: "0" }),
      ),
    ).toBe("");
  });
});

it("distinguishes a queued refund from an on-chain submission or confirmation", () => {
  const queued = executionBudgetRequestNotice({
    operation: "refund",
    status: "authorized",
  });
  expect(queued).toContain("Preparing transaction");
  expect(queued).not.toContain("confirmed");
  expect(queued).not.toContain("Submitted");
  expect(
    executionBudgetRequestNotice({
      operation: "refund",
      status: "outcome_unknown",
    }),
  ).toContain("Pending SOL remains reserved");
  expect(
    executionBudgetRequestNotice({ operation: "refund", status: "confirmed" }),
  ).toBe("Refund confirmed.");
});

it("uses wallet fee disclosure for owner top-ups and exact fee quotes for refunds", () => {
  expect(executionBudgetNetworkFeeLabel("topup", "0")).toBe(
    "Shown in your wallet",
  );
  expect(executionBudgetNetworkFeeLabel("refund", "5000")).toBe("0.000005 SOL");
});
