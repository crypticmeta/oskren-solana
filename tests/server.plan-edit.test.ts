import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExitRun, Plan } from "../src/core";
import type { FlowGraph } from "../src/core/flow";

process.env.DB_SCHEMA = `oskren_plan_edit_test_${process.pid}`;
process.env.ALLOW_REPLAY_FIXTURES = "true";
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, readState, lockedState } =
  await import("../src/server/session");
const { command, commandSchema } = await import("../src/server/commands");
const { evaluateSession } = await import("../src/server/engine");

function graph(threshold = "1"): FlowGraph {
  return {
    version: 1,
    nodes: [
      { id: "signal", type: "signal", assetId: "bitcoin" },
      { id: "condition", type: "condition", operator: "lte", threshold },
      { id: "buy", type: "buy", assetIds: ["bonk"], budgetUsdc: "10" },
      {
        id: "sell",
        type: "sell",
        assetIds: ["jupiter-exchange-solana"],
        sellBps: 5000,
      },
    ],
    edges: [
      { id: "a", source: "signal", target: "condition" },
      { id: "b", source: "condition", target: "buy" },
      { id: "c", source: "condition", target: "sell" },
    ],
  };
}
async function create(mode: "paper" | "wallet" = "paper") {
  const session = await getSession(
    new Request("http://localhost:3000/api/state"),
  );
  const state = await command(session.id, {
    type: "createFlowPlan",
    flow: graph(),
    executionMode: mode,
  });
  return { sessionId: session.id, planId: state.plans.at(-1)!.id };
}
const update = (planId: string, expectedRevision = 0, flow = graph("2")) => ({
  type: "updateFlowPlan",
  planId,
  expectedRevision,
  flow,
});
const begin = (planId: string, expectedRevision = 0) => ({
  type: "beginPlanEdit",
  planId,
  expectedRevision,
});
async function snapshot(sessionId: string) {
  const state = await readState(sessionId);
  return {
    plans: state.plans,
    portfolio: state.portfolio,
    runs: state.runs,
    activity: state.activity,
  };
}
async function rejectUnchanged(
  sessionId: string,
  input: unknown,
  message: string,
) {
  const before = await snapshot(sessionId);
  await expect(command(sessionId, input)).rejects.toThrow(message);
  expect(await snapshot(sessionId)).toEqual(before);
}

describe("saved plan command contracts", () => {
  it("requires a nonnegative integer revision and rejects mode changes", () => {
    const planId = randomUUID();
    for (const expectedRevision of [undefined, -1, 0.5]) {
      expect(
        commandSchema.safeParse({ ...update(planId), expectedRevision })
          .success,
      ).toBe(false);
      expect(
        commandSchema.safeParse({ ...begin(planId), expectedRevision }).success,
      ).toBe(false);
    }
    expect(
      commandSchema.safeParse({ ...update(planId), executionMode: "wallet" })
        .success,
    ).toBe(false);
    expect(
      commandSchema.safeParse({
        ...update(planId),
        flow: { ...graph(), edges: [] },
      }).success,
    ).toBe(false);
  });
});

describe.skipIf(!process.env.DATABASE_URL)(
  "transactional saved plan editing",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    afterAll(async () => {
      await pool.query(
        `DROP SCHEMA ${table("sessions").split(".")[0]} CASCADE`,
      );
      await pool.end();
    });

    it("replays autosave creation and updates without duplicate drafts or revision bumps", async () => {
      const session = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      const draftId = randomUUID();
      const request = {
        type: "createFlowPlan",
        draftId,
        flow: graph(),
        executionMode: "paper",
      };
      await command(session.id, request);
      const before = await snapshot(session.id);
      await command(session.id, request);
      expect(await snapshot(session.id)).toEqual(before);
      await command(session.id, update(draftId));
      const updated = await snapshot(session.id);
      await command(session.id, update(draftId));
      expect(await snapshot(session.id)).toEqual(updated);
      await rejectUnchanged(
        session.id,
        { ...request, flow: graph("3") },
        "This draft changed",
      );
      await rejectUnchanged(
        session.id,
        update(draftId, 0, graph("3")),
        "changed",
      );
    });

    it.each(["paper", "wallet"] as const)(
      "updates the same %s draft without changing its identity or mode",
      async (mode) => {
        const { sessionId, planId } = await create(mode);
        const before = (await readState(sessionId)).plans[0];
        const state = await command(sessionId, update(planId));
        expect(state.plans).toHaveLength(1);
        expect(state.plans[0]).toMatchObject({
          id: planId,
          createdAt: before.createdAt,
          executionMode: mode,
          revision: 1,
          status: "draft",
          threshold: "2",
          direction: "both",
          budgetUsdc: "10",
          allocations: [],
        });
        expect(state.plans[0].name).not.toBe(before.name);
        expect(state.plans[0].flow).toEqual(graph("2"));
        expect(state.portfolio!.reserved).toEqual({});
        expect(state.runs).toEqual([]);
      },
    );

    it("migrates a legacy draft and clears obsolete buy and monitoring fields", async () => {
      const { sessionId, planId } = await create();
      await lockedState(sessionId, async (state) => {
        const plan = state.plans[0];
        delete plan.revision;
        delete plan.flow;
        plan.entryBasketId = "old-basket";
        plan.entryBasketVersion = 3;
        plan.activatedAt = "old";
        plan.lastEvaluation = {
          outcome: "false",
          reason: "old",
          evaluatedAt: "old",
        };
        plan.actionEvaluations = { old: plan.lastEvaluation };
        plan.actionRunIds = {};
      });
      const flow = graph();
      flow.nodes = flow.nodes.filter((node) => node.id !== "buy");
      flow.edges = flow.edges.filter((edge) => edge.target !== "buy");
      const state = await command(sessionId, update(planId, 0, flow));
      const plan = state.plans[0];
      expect(plan).toMatchObject({
        id: planId,
        revision: 1,
        direction: "exit",
        basketId: `flow:${planId}`,
      });
      for (const field of [
        "entryBasketId",
        "entryBasketVersion",
        "budgetUsdc",
        "activatedAt",
        "lastEvaluation",
        "actionEvaluations",
        "actionRunIds",
      ])
        expect(plan).not.toHaveProperty(field);
    });

    it("enforces session ownership and compare-and-swap, including simultaneous saves", async () => {
      const owner = await create();
      const other = await create();
      const before = await snapshot(owner.sessionId);
      await expect(
        command(other.sessionId, update(owner.planId)),
      ).rejects.toMatchObject({ status: 404 });
      expect(await snapshot(owner.sessionId)).toEqual(before);
      const results = await Promise.allSettled([
        command(owner.sessionId, update(owner.planId, 0, graph("2"))),
        command(owner.sessionId, update(owner.planId, 0, graph("3"))),
      ]);
      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect((await readState(owner.sessionId)).plans[0].revision).toBe(1);
      await rejectUnchanged(
        owner.sessionId,
        update(owner.planId, 0, graph("4")),
        "changed in another tab",
      );
    });

    it("keeps a pristine draft unchanged when opening its editor", async () => {
      const { sessionId, planId } = await create();
      const before = await snapshot(sessionId);
      await command(sessionId, begin(planId));
      expect(await snapshot(sessionId)).toEqual(before);
    });

    it("rolls back invalid graphs and untrusted token references", async () => {
      const { sessionId, planId } = await create();
      await rejectUnchanged(
        sessionId,
        update(planId, 0, { ...graph(), edges: [] }),
        "",
      );
      const flow = graph();
      const buy = flow.nodes.find((node) => node.type === "buy")!;
      if (buy.type === "buy") buy.assetIds = ["untrusted-token"];
      await rejectUnchanged(
        sessionId,
        update(planId, 0, flow),
        "supported trade targets",
      );
    });

    it.each(["active", "paused"] as const)(
      "atomically stops an untouched %s plan and releases every input",
      async (status) => {
        const { sessionId, planId } = await create();
        await command(sessionId, { type: "activate", planId });
        if (status === "paused")
          await command(sessionId, { type: "pause", planId });
        const before = await readState(sessionId);
        expect(BigInt(before.portfolio!.reserved["usd-coin"])).toBeGreaterThan(
          0n,
        );
        expect(
          BigInt(before.portfolio!.reserved["jupiter-exchange-solana"]),
        ).toBeGreaterThan(0n);
        await rejectUnchanged(sessionId, update(planId), "Stop monitoring");
        const state = await command(sessionId, begin(planId));
        expect(state.plans[0]).toMatchObject({
          id: planId,
          createdAt: before.plans[0].createdAt,
          status: "draft",
          revision: 1,
          allocations: [],
        });
        expect(state.plans[0]).not.toHaveProperty("activatedAt");
        expect(state.portfolio!.balances).toEqual(before.portfolio!.balances);
        expect(
          Object.values(state.portfolio!.reserved).every(
            (value) => value === "0",
          ),
        ).toBe(true);
        await rejectUnchanged(
          sessionId,
          update(planId),
          "changed in another tab",
        );
        const saved = await command(sessionId, update(planId, 1));
        expect(saved.plans[0]).toMatchObject({ revision: 2, status: "draft" });
        expect(saved.runs).toEqual([]);
      },
    );

    it.each(["missing portfolio", "reservation underflow"])(
      "preserves reservations and status on %s",
      async (failure) => {
        const { sessionId, planId } = await create();
        await command(sessionId, { type: "activate", planId });
        await lockedState(sessionId, async (state) => {
          if (failure === "missing portfolio") state.portfolio = null;
          else state.portfolio!.reserved["usd-coin"] = "0";
        });
        await rejectUnchanged(
          sessionId,
          begin(planId),
          failure === "missing portfolio"
            ? "portfolio is unavailable"
            : "Cannot release more",
        );
      },
    );

    it.each([
      "triggered",
      "completed",
      "partial",
      "failed",
      "cancelled",
    ] as Plan["status"][])("refuses to reopen %s plans", async (status) => {
      const { sessionId, planId } = await create();
      await lockedState(sessionId, async (state) => {
        state.plans[0].status = status;
      });
      await rejectUnchanged(
        sessionId,
        begin(planId),
        "Only a draft or untriggered",
      );
      await rejectUnchanged(sessionId, update(planId), "Stop monitoring");
    });

    it.each([
      "queued",
      "processing",
      "simulated",
      "partial",
      "failed",
      "cancelled",
      "awaiting_approval",
      "submitted",
      "outcome_unknown",
      "confirmed",
    ] as ExitRun["status"][])(
      "preserves all state when a monitoring plan has a %s run",
      async (status) => {
        const { sessionId, planId } = await create();
        await command(sessionId, { type: "activate", planId });
        await lockedState(sessionId, async (state) => {
          const at = new Date().toISOString();
          state.runs.push({
            id: randomUUID(),
            planId,
            status,
            executionMode: "wallet",
            createdAt: at,
            updatedAt: at,
            trigger: { outcome: "true", reason: "fixture", evaluatedAt: at },
            items: [],
          });
        });
        await rejectUnchanged(
          sessionId,
          begin(planId),
          "already started trading",
        );
        await rejectUnchanged(
          sessionId,
          update(planId),
          "already started trading",
        );
      },
    );

    it.each(["runId", "actionRunIds"] as const)(
      "rejects an orphaned %s execution link",
      async (field) => {
        const { sessionId, planId } = await create();
        await lockedState(sessionId, async (state) => {
          if (field === "runId") state.plans[0].runId = randomUUID();
          else state.plans[0].actionRunIds = { buy: randomUUID() };
        });
        await rejectUnchanged(
          sessionId,
          begin(planId),
          "already started trading",
        );
        await rejectUnchanged(
          sessionId,
          update(planId),
          "already started trading",
        );
      },
    );

    it.each([true, false])(
      "serializes editing against a worker trigger (worker first: %s)",
      async (workerFirst) => {
        const { sessionId, planId } = await create();
        await command(sessionId, update(planId, 0, graph("100000")));
        await command(sessionId, {
          type: "activate",
          planId,
          expectedRevision: 1,
        });
        const operations = workerFirst
          ? [evaluateSession(sessionId), command(sessionId, begin(planId, 1))]
          : [command(sessionId, begin(planId, 1)), evaluateSession(sessionId)];
        await Promise.allSettled(operations);
        const state = await readState(sessionId);
        if (state.runs.length) {
          expect(state.plans[0].revision).toBe(1);
          expect(state.plans[0].status).not.toBe("draft");
          expect(BigInt(state.portfolio!.reserved["usd-coin"])).toBeGreaterThan(
            0n,
          );
          await rejectUnchanged(
            sessionId,
            begin(planId, 1),
            "already started trading",
          );
        } else {
          expect(state.plans[0]).toMatchObject({
            status: "draft",
            revision: 2,
            allocations: [],
          });
          expect(
            Object.values(state.portfolio!.reserved).every(
              (value) => value === "0",
            ),
          ).toBe(true);
        }
      },
    );

    it("requires reviewing the current revision before activating edited settings", async () => {
      const { sessionId, planId } = await create();
      await command(sessionId, update(planId));
      await rejectUnchanged(
        sessionId,
        { type: "activate", planId, expectedRevision: 0 },
        "changed in another tab",
      );
      await rejectUnchanged(
        sessionId,
        { type: "activate", planId },
        "review its updated settings",
      );
      const state = await command(sessionId, {
        type: "activate",
        planId,
        expectedRevision: 1,
      });
      expect(state.plans[0]).toMatchObject({ status: "active", revision: 1 });
      expect(state.portfolio!.reserved["usd-coin"]).toBe("10000000");
    });
  },
);
