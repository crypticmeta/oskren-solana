import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createReplayState, type Plan, type ExitRun } from "../src/core";
import { PlansView, ActivityView } from "../src/components/plan-views";
import { LiveExecution } from "../src/components/live-execution";

function fixture() {
  const state = createReplayState("view-fixture");
  const now = new Date().toISOString();
  state.baskets.push({
    id: "same-token",
    name: "BONK",
    version: 1,
    assetIds: ["bonk"],
    createdAt: now,
  });
  const plan: Plan = {
    id: "combined-plan",
    name: "Combined",
    direction: "both",
    basketId: "same-token",
    basketVersion: 1,
    entryBasketId: "same-token",
    entryBasketVersion: 1,
    budgetUsdc: "1",
    signalId: "bitcoin",
    operator: "lte",
    threshold: "100000",
    sellBps: 5000,
    status: "triggered",
    createdAt: now,
    updatedAt: now,
    allocations: [
      {
        direction: "exit",
        assetId: "bonk",
        allocatedAtomic: "200000000",
        saleAtomic: "100000000",
      },
      {
        direction: "entry",
        assetId: "bonk",
        inputAssetId: "usd-coin",
        allocatedAtomic: "1000000",
        saleAtomic: "1000000",
      },
    ],
  };
  const run: ExitRun = {
    id: "combined-run",
    planId: plan.id,
    direction: "both",
    status: "awaiting_approval",
    createdAt: now,
    updatedAt: now,
    trigger: {
      outcome: "true",
      reason: "One matching condition",
      evaluatedAt: now,
    },
    items: [
      {
        id: "sell",
        direction: "exit",
        assetId: "bonk",
        quantityAtomic: "100000000",
        status: "simulated",
        proceedsUsdcAtomic: "2000000",
        attempts: [],
      },
      {
        id: "buy",
        direction: "entry",
        assetId: "bonk",
        inputAssetId: "usd-coin",
        quantityAtomic: "1000000",
        status: "simulated",
        receivedAtomic: "50000000",
        attempts: [],
      },
    ],
  };
  state.plans = [plan];
  state.runs = [run];
  return { state, run };
}
const command = async () => true;
const refresh = async () => {};
describe("combined plan direction presentation", () => {
  it("shows both frozen inputs separately for the same token", () => {
    const { state } = fixture();
    const html = renderToStaticMarkup(
      createElement(PlansView, {
        state,
        command,
        busy: false,
        activate: () => {},
        edit: () => {},
      }),
    );
    expect(html).toContain("Buy BONK with 1 USDC");
    expect(html).toContain("Sell 50% of BONK");
    expect(html).toContain("1,000");
    expect(html).toContain("USDC to buy BONK");
    expect(html).not.toContain("your buy basket");
    expect(html.match(/class="panel plan-panel"/g)).toHaveLength(1);
  });
  it("labels each Demo result with its own input and output units", () => {
    const { state } = fixture();
    const html = renderToStaticMarkup(
      createElement(ActivityView, { state, command, busy: false, refresh }),
    );
    expect(html).toContain("Input amount");
    expect(html).toContain("1,000 BONK");
    expect(html).toContain("1 USDC");
    expect(html).toContain("500 BONK");
    expect(html).toContain("2 USDC");
  });
  it("presents separate Live approvals with the correct USDC side of each pair", () => {
    const { state, run } = fixture();
    run.executionMode = "wallet";
    run.items.forEach((item) => {
      item.status = "awaiting_approval";
    });
    const html = renderToStaticMarkup(
      createElement(LiveExecution, { state, run, refresh }),
    );
    expect(html).toContain("1,000 BONK → USDC");
    expect(html).toContain("1 USDC → BONK");
    expect(html.match(/Review swap/g)).toHaveLength(2);
    expect(html).toContain("trade-action-entry");
    expect(html).toContain("trade-action-exit");
  });
  it.each(["entry", "exit", "both"] as const)(
    "does not claim failed %s inputs were spent or sold",
    (direction) => {
      const { state, run } = fixture();
      run.direction = direction;
      run.status = "failed";
      for (const item of run.items) {
        item.status = "failed";
        item.error = "Fresh token prices unavailable";
        delete item.receivedAtomic;
        delete item.proceedsUsdcAtomic;
      }
      const html = renderToStaticMarkup(
        createElement(ActivityView, { state, command, busy: false, refresh }),
      );
      expect(html).toContain("Input amount");
      expect(html).toContain("Fresh token prices unavailable");
      expect(html).not.toContain("USDC spent");
      expect(html).not.toContain("Quantity sold");
      expect(html).not.toContain(">Spent<");
      expect(html).not.toContain(">Sold<");
    },
  );
});

describe("focused operational hierarchy", () => {
  it("keeps lifecycle controls before sharing and preserves frozen allocations", () => {
    const { state } = fixture();
    state.plans[0].status = "draft";
    const html = renderToStaticMarkup(
      createElement(PlansView, {
        state,
        command,
        busy: false,
        activate: () => {},
        edit: () => {},
      }),
    );
    expect(html).toContain("<h1>Plans</h1>");
    expect(html).not.toContain("WHEN");
    expect(html).not.toContain("plan-instruction");
    expect(html).toContain("Amounts fixed at activation");
    expect(html.indexOf("Activate demo plan")).toBeLessThan(
      html.indexOf("Share"),
    );
  });
  it("keeps complete events optional and the Demo limitation singular across runs", () => {
    const { state, run } = fixture();
    state.runs.push({ ...run, id: "another" });
    state.activity = [
      {
        id: "event",
        at: new Date().toISOString(),
        type: "plan.created",
        planId: state.plans[0].id,
        message: "A recorded decision",
      },
    ] as typeof state.activity;
    const html = renderToStaticMarkup(
      createElement(ActivityView, { state, command, busy: false, refresh }),
    );
    expect(
      html.match(/exclude fees, slippage and network costs/g),
    ).toHaveLength(1);
    expect(html).toContain('<details class="event-section activity-timeline">');
    expect(html).toContain("A recorded decision");
    expect(html).toContain("Prices and trade attempts");
  });
  it("keeps unscoped account events out of mode-specific trading history", () => {
    const { state } = fixture();
    state.activity = [
      {
        id: "global",
        at: new Date().toISOString(),
        type: "wallet.verified",
        message: "Global wallet verification",
      },
    ];
    const html = renderToStaticMarkup(
      createElement(ActivityView, { state, command, busy: false, refresh }),
    );
    expect(html).not.toContain("Global wallet verification");
  });
  it("omits approval instructions for fully confirmed history without hiding results", () => {
    const { state, run } = fixture();
    run.executionMode = "wallet";
    run.items.forEach((item) => {
      item.status = "confirmed";
      item.confirmedOutputAtomic = "1000000";
    });
    const html = renderToStaticMarkup(
      createElement(LiveExecution, { state, run, refresh }),
    );
    expect(html).not.toContain("Keep SOL");
    expect(html).not.toContain("Review swap");
    expect(html).toContain("Confirmed");
    expect(html).toContain("Received");
  });
  it("keeps checking an unknown chain outcome separate from approval", () => {
    const { state, run } = fixture();
    run.executionMode = "wallet";
    run.items = [{ ...run.items[0], status: "outcome_unknown" }];
    const html = renderToStaticMarkup(
      createElement(LiveExecution, { state, run, refresh }),
    );
    expect(html).toContain("Check chain outcome");
    expect(html).not.toContain("Review swap");
    expect(html).toContain("Keep SOL");
  });
});
