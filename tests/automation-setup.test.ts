import { describe, expect, it } from "vitest";
import { ASSETS } from "../src/core/registry";
import {
  automationSetupDefinition,
  automationConditionIssue,
  automationSetupIssue,
  automationSetupName,
  automationSetupStep,
  automationStartSummary,
  automationTriggerSummary,
  automationLifecycleSummary,
  automationScheduleSummary,
  createAutomationFormDraft,
} from "../src/components/automation-panel";
const state = { assets: [...ASSETS] };
function draft() {
  return { ...createAutomationFormDraft(state), assetId: "bonk", amount: "10" };
}
describe("automation setup progression", () => {
  it("derives an optional name without rewriting the user's draft or allocation", () => {
    const value = draft();
    expect(automationSetupName(value, state)).toBe("Buy BONK");
    const definition = automationSetupDefinition(value, state);
    expect(definition.name).toBe("Buy BONK");
    expect(definition.action).toMatchObject({
      type: "buy",
      amountAtomic: "10000000",
    });
    expect(value.name).toBe("");
    expect(automationSetupName({ ...value, name: "  My trade  " }, state)).toBe(
      "My trade",
    );
    expect(
      automationSetupName({ ...value, kind: "dca", direction: "sell" }, state),
    ).toBe("DCA Sell BONK");
  });
  it("validates Trade independently of unfinished hidden Trigger controls", () => {
    const value = draft();
    value.groups.start.enabled = true;
    value.groups.start.conditions[0].threshold = "";
    value.maxFeeSol = "";
    expect(automationSetupIssue(value, state, 0)).toBeNull();
    expect(automationSetupIssue(value, state, 1)).not.toBeNull();
    expect(
      automationSetupIssue({ ...draft(), amount: "" }, state, 0),
    ).toContain("Trade amount");
  });
  it("explains zero and excessive trade amounts with distinct recovery actions", () => {
    expect(automationSetupIssue({ ...draft(), amount: "0" }, state, 0)).toBe(
      "Trade amount: Enter an amount greater than zero.",
    );
    expect(
      automationSetupIssue(
        { ...draft(), amount: "18446744073709551616" },
        state,
        0,
      ),
    ).toContain("Enter a smaller amount");
  });
  it("blocks invalid DCA budgets and intervals at Trade rather than a hidden step", () => {
    const value = { ...draft(), kind: "dca" as const, budget: "" };
    expect(automationSetupIssue(value, state, 0)).toContain("Total budget");
    expect(
      automationSetupIssue(
        { ...value, budget: "20", intervalMinutes: "0" },
        state,
        0,
      ),
    ).toContain("Interval");
    expect(
      automationSetupIssue(
        { ...value, budget: "20", intervalMinutes: "60" },
        state,
        0,
      ),
    ).toBeNull();
    expect(
      automationSetupIssue(
        { ...value, budget: "2", intervalMinutes: "60" },
        state,
        0,
      ),
    ).not.toBeNull();
  });
  it("identifies the precise invalid condition row before overall definition validation", () => {
    const value = draft();
    value.groups.start.enabled = true;
    value.groups.start.conditions[0].threshold = "10";
    value.groups.start.conditions.push({
      ...value.groups.start.conditions[0],
      threshold: "0",
    });
    expect(automationConditionIssue(value)).toMatchObject({
      slot: "start",
      index: 1,
      field: "threshold",
      message: "Start condition 2: Enter a price greater than zero.",
    });
    expect(automationSetupIssue(value, state, 1)).toBe(
      "Start condition 2: Enter a price greater than zero.",
    );
    value.groups.start.conditions[1].threshold = "20";
    value.groups.pause.enabled = true;
    value.groups.pause.conditions[0].threshold = "";
    expect(automationConditionIssue(value)).toMatchObject({
      slot: "pause",
      index: 0,
      field: "threshold",
    });
  });
  it("provides an actionable DCA budget comparison without schema paths", () => {
    expect(
      automationSetupIssue(
        { ...draft(), kind: "dca", budget: "2", intervalMinutes: "1" },
        state,
        0,
      ),
    ).toBe("Total budget must cover at least one trade.");
  });
  it("reviews DCA trade caps and repeated cycle caps together", () => {
    const value = {
      ...draft(),
      kind: "dca" as const,
      budget: "20",
      intervalMinutes: "1",
      maxInstallments: "2",
      repeat: true,
      maxCycles: "3",
      cooldownMinutes: "10",
    };
    const text = automationScheduleSummary(
      automationSetupDefinition(value, state),
    );
    expect(text).toContain("Up to 2 trades per cycle");
    expect(text).toContain("Up to 3 cycles");
    expect(text).toContain("10 min between cycles");
  });
  it("identifies graph-derived conditions without implying a simple price threshold", () => {
    expect(
      automationTriggerSummary(
        {
          type: "flow_action",
          actionNodeId: "buy",
          flow: { version: 1, nodes: [], edges: [] },
        },
        state,
      ),
    ).toContain("visual editor");
  });
  it("accepts only valid numeric saved progress", () => {
    expect([undefined, null, "2", -1, 3, NaN].map(automationSetupStep)).toEqual(
      [0, 0, 0, 0, 0, 0],
    );
    expect([0, 1, 2].map(automationSetupStep)).toEqual([0, 1, 2]);
  });
  it("keeps strict comparisons, grouping and exact user-set thresholds in Review", () => {
    expect(
      automationTriggerSummary(
        { type: "price", assetId: "bonk", operator: "gt", threshold: "10.004" },
        state,
      ),
    ).toBe("BONK above $10.004");
    expect(
      automationTriggerSummary(
        {
          type: "price",
          assetId: "bonk",
          operator: "lt",
          threshold: "0.000000000000000001",
        },
        state,
      ),
    ).toBe("BONK below $0.000000000000000001");
    const text = automationTriggerSummary(
      {
        type: "and",
        conditions: [
          { type: "price", assetId: "bonk", operator: "gte", threshold: "10" },
          {
            type: "or",
            conditions: [
              {
                type: "price",
                assetId: "bonk",
                operator: "lt",
                threshold: "20",
              },
              {
                type: "price",
                assetId: "bonk",
                operator: "gt",
                threshold: "30",
              },
            ],
          },
        ],
      },
      state,
    );
    expect(text).toBe(
      "(BONK at or above $10.00 and (BONK below $20.00 or BONK above $30.00))",
    );
  });
  it("discloses selected crossing, sustained and lifecycle conditions", () => {
    const value = draft();
    value.groups.start.enabled = true;
    value.groups.start.conditions[0].threshold = "10.004";
    value.startMode = "rising";
    value.sustainSeconds = "30";
    value.groups.stop.enabled = true;
    value.groups.stop.conditions[0].threshold = "100";
    const definition = automationSetupDefinition(value, state);
    expect(automationStartSummary(definition, state)).toContain(
      "false changes to true",
    );
    expect(automationStartSummary(definition, state)).toContain(
      "Must hold for 30 seconds",
    );
    expect(automationLifecycleSummary(definition, state)[0]).toContain(
      "Stop future trades",
    );
  });
});
