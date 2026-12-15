import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createReplayState, type ExitRun, type Plan } from "../src/core";
import { PlansView } from "../src/components/plan-views";

function renderPlan(
  changes: Partial<Plan>,
  runStatus?: ExitRun["status"],
  busy = false,
  executionMode: "paper" | "wallet" = changes.executionMode || "paper",
) {
  const state = createReplayState("plan-edit-presentation");
  const at = "2026-12-09T00:00:00.000Z";
  const plan: Plan = {
    id: "saved-plan",
    name: "Saved plan",
    signalId: "bitcoin",
    operator: "lte",
    threshold: "90000",
    basketId: state.baskets[0].id,
    basketVersion: state.baskets[0].version,
    sellBps: 5000,
    status: "draft",
    createdAt: at,
    updatedAt: at,
    allocations: [],
    ...changes,
  };
  state.plans = [plan];
  state.runs = runStatus
    ? [
        {
          id: "historical-run",
          planId: plan.id,
          status: runStatus,
          createdAt: at,
          updatedAt: at,
          trigger: {
            outcome: "true",
            reason: "Saved condition",
            evaluatedAt: at,
          },
          items: [],
        },
      ]
    : [];
  return renderToStaticMarkup(
    createElement(PlansView, {
      state,
      executionMode,
      command: async () => true,
      busy,
      activate: () => {},
      edit: () => {},
    }),
  );
}

function editButton(html: string) {
  return html.match(
    /<button\b[^>]*>(?:(?!<button\b)[\s\S])*?\bEdit<\/button>/,
  )?.[0];
}

describe("saved plan edit affordances", () => {
  it.each(["draft", "active", "paused"] as const)(
    "offers in-place Edit for an untouched %s plan",
    (status) => {
      const html = renderPlan({ status });
      expect(editButton(html)).toBeDefined();
      expect(html).not.toContain("Edit copy");
      expect(html).not.toContain("/rules?copy=");
    },
  );

  it.each([
    "triggered",
    "partial",
    "failed",
    "completed",
    "cancelled",
  ] as const)("offers only Edit copy for a %s plan", (status) => {
    const html = renderPlan({ status });
    expect(editButton(html)).toBeUndefined();
    expect(html).toContain('href="/rules?copy=saved-plan"');
    expect(html).toContain("Edit copy</a>");
  });

  it.each([
    "simulated",
    "confirmed",
    "failed",
    "cancelled",
    "awaiting_approval",
  ] as const)("keeps active plans with a %s branch copy-only", (runStatus) => {
    const html = renderPlan({ status: "active" }, runStatus);
    expect(editButton(html)).toBeUndefined();
    expect(html).toContain('href="/rules?copy=saved-plan"');
    expect(html).toContain("Edit copy</a>");
  });

  it.each([
    { runId: "historical-run" },
    { actionRunIds: { action: "historical-run" } },
  ])("keeps a plan with an execution link copy-only", (links) => {
    const html = renderPlan({ status: "active", ...links });
    expect(editButton(html)).toBeUndefined();
    expect(html).toContain("Edit copy</a>");
  });

  it("disables in-place Edit during a pending workspace command", () => {
    expect(
      editButton(renderPlan({ status: "draft" }, undefined, true)),
    ).toContain('disabled=""');
  });

  it("labels legacy plans as Demo and wallet plans as Live", () => {
    expect(renderPlan({ executionMode: undefined })).toContain(
      "Demo · simulated trades",
    );
    expect(renderPlan({ executionMode: "wallet" })).toContain(
      "Live · wallet approval",
    );
  });
  it("does not mix records from the other selected mode", () => {
    expect(
      renderPlan({ executionMode: "wallet" }, undefined, false, "paper"),
    ).not.toContain("Live · wallet approval");
    expect(
      renderPlan({ executionMode: undefined }, undefined, false, "wallet"),
    ).not.toContain("Demo · simulated trades");
    expect(
      renderPlan({ executionMode: "wallet" }, undefined, false, "paper"),
    ).not.toContain("All modes");
  });
});
