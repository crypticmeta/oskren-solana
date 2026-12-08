import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createReplayPrices,
  createDemoState,
  reserveAllocations,
} from "../src/core";
import type { FlowGraph } from "../src/core/flow";
import { allocateFlow } from "../src/server/flow-plan";

process.env.DB_SCHEMA = `oskren_flow_test_${process.pid}`;
process.env.ALLOW_REPLAY_FIXTURES = "false";
const rpc = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error("MOCK_RPC_BOUNDARY");
  }),
);
vi.mock("../src/server/wallet", async (original) => ({
  ...(await original<typeof import("../src/server/wallet")>()),
  solanaRpc: rpc,
}));
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, readState, lockedState } =
  await import("../src/server/session");
const { command, commandSchema } = await import("../src/server/commands");
const { evaluateSession, processQueuedJobs } =
  await import("../src/server/engine");
const { quoteLive } = await import("../src/server/live");
const { publishMarketSnapshot } = await import("../src/server/market-snapshot");

function graph(): FlowGraph {
  return {
    version: 1,
    nodes: [
      { id: "signal", type: "signal", assetId: "bitcoin" },
      {
        id: "condition",
        type: "condition",
        operator: "lte",
        threshold: "100000",
      },
      { id: "buy-first", type: "buy", assetIds: ["bonk"], budgetUsdc: "10" },
      { id: "buy-second", type: "buy", assetIds: ["bonk"], budgetUsdc: "20" },
    ],
    edges: [
      { id: "signal-condition", source: "signal", target: "condition" },
      { id: "condition-first", source: "condition", target: "buy-first" },
      { id: "condition-second", source: "condition", target: "buy-second" },
    ],
  };
}
function independentGraph(): FlowGraph {
  const flow = graph();
  flow.nodes.push(
    { id: "signal-bonk", type: "signal", assetId: "bonk" },
    {
      id: "condition-bonk",
      type: "condition",
      operator: "gte",
      threshold: "0.0001",
    },
  );
  flow.edges = flow.edges.filter((edge) => edge.target !== "buy-second");
  flow.edges.push(
    { id: "bonk-condition", source: "signal-bonk", target: "condition-bonk" },
    { id: "bonk-second", source: "condition-bonk", target: "buy-second" },
  );
  return flow;
}
async function tick(sessionId: string, observations = prices()) {
  await publishMarketSnapshot(observations);
  await evaluateSession(sessionId, observations);
}
const prices = () =>
  Object.fromEntries(
    Object.entries(createReplayPrices()).map(([id, observation]) => [
      id,
      { ...observation, source: "coingecko" as const },
    ]),
  );
async function create(flow = graph()) {
  const session = await getSession(
    new Request("http://localhost:3000/api/state"),
  );
  const state = await command(session.id, {
    type: "createFlowPlan",
    flow,
    executionMode: "paper",
  });
  return { sessionId: session.id, planId: state.plans.at(-1)!.id };
}

describe("flow execution boundaries", () => {
  it("rejects incomplete graphs at the command boundary", () => {
    const flow = graph();
    flow.edges = [];
    expect(
      commandSchema.safeParse({
        type: "createFlowPlan",
        flow,
        executionMode: "paper",
      }).success,
    ).toBe(false);
  });
  it("freezes repeated same-token actions separately and rejects aggregate overcommit", () => {
    const state = createDemoState("pure");
    const allocations = allocateFlow(graph(), state.portfolio!);
    expect(allocations.map((a) => [a.actionNodeId, a.saleAtomic])).toEqual([
      ["buy-first", "10000000"],
      ["buy-second", "20000000"],
    ]);
    expect(
      reserveAllocations(state.portfolio!, allocations).reserved["usd-coin"],
    ).toBe("30000000");
    state.portfolio!.balances["usd-coin"] = "25000000";
    expect(() =>
      reserveAllocations(
        state.portfolio!,
        allocateFlow(graph(), state.portfolio!),
      ),
    ).toThrow("Insufficient unreserved balance");
  });
});

describe.skipIf(!process.env.DATABASE_URL)("persisted graph execution", () => {
  beforeAll(async () => {
    await migrate();
    await publishMarketSnapshot(prices());
  });
  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${table("sessions").split(".")[0]} CASCADE`);
    await pool.end();
  });
  it("stores authoritative graph and rolls back aggregate allocation failures", async () => {
    const flow = graph();
    flow.nodes
      .filter((node) => node.type === "buy")
      .forEach((node) => {
        if (node.type === "buy") node.budgetUsdc = "600";
      });
    const { sessionId, planId } = await create(flow);
    await expect(
      command(sessionId, { type: "activate", planId }),
    ).rejects.toThrow("Insufficient unreserved balance");
    const state = await readState(sessionId);
    expect(state.plans[0].flow).toEqual(flow);
    expect(state.plans[0].status).toBe("draft");
    expect(state.portfolio!.reserved).toEqual({});
  });
  it("cancels every untriggered reservation", async () => {
    const { sessionId, planId } = await create();
    await command(sessionId, { type: "activate", planId });
    const state = await command(sessionId, { type: "cancel", planId });
    expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
    expect(state.plans[0].status).toBe("cancelled");
  });
  it("triggers connected branches on different ticks exactly once and completes only after every action", async () => {
    const { sessionId, planId } = await create(independentGraph());
    await command(sessionId, { type: "activate", planId });
    await tick(sessionId);
    await Promise.all([
      evaluateSession(sessionId, prices()),
      evaluateSession(sessionId, prices()),
    ]);
    await processQueuedJobs();
    let state = await readState(sessionId);
    expect(state.runs.map((run) => run.actionNodeId)).toEqual(["buy-first"]);
    expect(state.plans[0].status).toBe("active");
    expect(state.portfolio!.reserved["usd-coin"]).toBe("20000000");
    const next = prices();
    next.bitcoin.priceUsd = "200000";
    next.bonk.priceUsd = "0.0002";
    await tick(sessionId, next);
    await Promise.all([processQueuedJobs(), processQueuedJobs()]);
    await tick(sessionId, next);
    state = await readState(sessionId);
    expect(state.runs).toHaveLength(2);
    expect(new Set(state.runs.map((run) => run.actionNodeId))).toEqual(
      new Set(["buy-first", "buy-second"]),
    );
    expect(state.plans[0].status).toBe("completed");
    expect(state.portfolio!.balances["usd-coin"]).toBe("970000000");
    expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
    expect(
      state.runs.every((run) =>
        run.items.every((item) => item.attempts.length === 1),
      ),
    ).toBe(true);
  });
  it("preserves a pause while a previously triggered branch settles, and resumes only untouched actions", async () => {
    const { sessionId, planId } = await create(independentGraph());
    await command(sessionId, { type: "activate", planId });
    await tick(sessionId);
    await command(sessionId, { type: "pause", planId });
    await processQueuedJobs();
    let state = await readState(sessionId);
    expect(state.plans[0].status).toBe("paused");
    const next = prices();
    next.bonk.priceUsd = "0.0002";
    await tick(sessionId, next);
    state = await readState(sessionId);
    expect(state.runs).toHaveLength(1);
    await command(sessionId, { type: "resume", planId });
    await tick(sessionId, next);
    await processQueuedJobs();
    state = await readState(sessionId);
    expect(state.runs).toHaveLength(2);
    expect(state.plans[0].status).toBe("completed");
  });
  it("cancels only untouched reservations after a same-token branch completed", async () => {
    const { sessionId, planId } = await create(independentGraph());
    await command(sessionId, { type: "activate", planId });
    await tick(sessionId);
    await processQueuedJobs();
    let state = await command(sessionId, { type: "cancel", planId });
    expect(state.plans[0].status).toBe("cancelled");
    expect(state.runs[0].status).toBe("simulated");
    expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
    const next = prices();
    next.bonk.priceUsd = "0.0002";
    await tick(sessionId, next);
    await processQueuedJobs();
    state = await readState(sessionId);
    expect(state.runs).toHaveLength(1);
    expect(state.portfolio!.balances["usd-coin"]).toBe("990000000");
  });
  it("retries only failed items without duplicating successful same-token actions or reevaluating their triggers", async () => {
    const flow = graph();
    const first = flow.nodes.find((node) => node.id === "buy-first")!;
    if (first.type === "buy") first.assetIds = ["jupiter-exchange-solana"];
    const { sessionId, planId } = await create(flow);
    await command(sessionId, { type: "activate", planId });
    const missing = prices();
    delete missing.bonk;
    await tick(sessionId, missing);
    await processQueuedJobs();
    let state = await readState(sessionId);
    expect(state.plans[0].status).toBe("partial");
    const failed = state.runs.find((run) => run.status === "failed")!;
    const done = state.runs.find((run) => run.status === "simulated")!;
    const trigger = failed.trigger;
    const recovered = prices();
    recovered.bitcoin.priceUsd = "200000";
    await tick(sessionId, recovered);
    await command(sessionId, { type: "retry", runId: failed.id });
    await processQueuedJobs();
    state = await readState(sessionId);
    expect(state.plans[0].status).toBe("completed");
    expect(state.runs).toHaveLength(2);
    expect(
      state.runs.find((run) => run.id === done.id)!.items[0].attempts,
    ).toHaveLength(1);
    expect(state.runs.find((run) => run.id === failed.id)!.trigger).toEqual(
      trigger,
    );
    expect(
      state.runs.find((run) => run.id === failed.id)!.items[0].attempts,
    ).toHaveLength(2);
    expect(state.portfolio!.balances["usd-coin"]).toBe("970000000");
  });
  it("enforces AND/OR/NOT ancestry and stops an OR action when another ancestor is stale", async () => {
    const flow: FlowGraph = {
      version: 1,
      nodes: [
        { id: "btc", type: "signal", assetId: "bitcoin" },
        {
          id: "btc-c",
          type: "condition",
          operator: "lte",
          threshold: "100000",
        },
        { id: "sol", type: "signal", assetId: "solana" },
        { id: "sol-c", type: "condition", operator: "gte", threshold: "200" },
        { id: "not-sol", type: "not" },
        { id: "and", type: "and" },
        { id: "or", type: "or" },
        { id: "buy-and", type: "buy", assetIds: ["bonk"], budgetUsdc: "10" },
        { id: "buy-or", type: "buy", assetIds: ["bonk"], budgetUsdc: "20" },
      ],
      edges: [
        { id: "a", source: "btc", target: "btc-c" },
        { id: "b", source: "sol", target: "sol-c" },
        { id: "c", source: "sol-c", target: "not-sol" },
        { id: "d", source: "btc-c", target: "and" },
        { id: "e", source: "not-sol", target: "and" },
        { id: "f", source: "and", target: "buy-and" },
        { id: "g", source: "btc-c", target: "or" },
        { id: "h", source: "sol-c", target: "or" },
        { id: "i", source: "or", target: "buy-or" },
      ],
    };
    const { sessionId, planId } = await create(flow);
    await command(sessionId, { type: "activate", planId });
    const stale = prices();
    stale.solana.observedAt = new Date(Date.now() - 300000).toISOString();
    await tick(sessionId, stale);
    let state = await readState(sessionId);
    expect(state.runs).toHaveLength(0);
    expect(
      Object.values(state.plans[0].actionEvaluations!).every(
        (result) => result.outcome === "unknown",
      ),
    ).toBe(true);
    await tick(sessionId);
    await processQueuedJobs();
    state = await readState(sessionId);
    expect(state.runs).toHaveLength(2);
    expect(state.plans[0].status).toBe("completed");
  });
  it("does not fund Buy reservations from prospective Sell proceeds", async () => {
    const flow = graph();
    flow.nodes = flow.nodes.filter((node) => node.id !== "buy-second");
    flow.edges = flow.edges.filter((edge) => edge.target !== "buy-second");
    const buy = flow.nodes.find((node) => node.type === "buy")!;
    if (buy.type === "buy") buy.budgetUsdc = "1010";
    flow.nodes.push({
      id: "sell",
      type: "sell",
      assetIds: ["dogwifcoin"],
      sellBps: 10000,
    });
    flow.edges.push({
      id: "sell-condition",
      source: "condition",
      target: "sell",
    });
    const { sessionId, planId } = await create(flow);
    await expect(
      command(sessionId, { type: "activate", planId }),
    ).rejects.toThrow("Insufficient unreserved USDC balance");
    const state = await readState(sessionId);
    expect(state.portfolio!.reserved).toEqual({});
    expect(state.plans[0].status).toBe("draft");
  });
  it("holds all reservations and refuses cancel/reset when one graph transaction is uncertain", async () => {
    const { sessionId, planId } = await create(independentGraph());
    await command(sessionId, { type: "activate", planId });
    await tick(sessionId);
    await lockedState(sessionId, async (state) => {
      state.runs[0].executionMode = "wallet";
      state.runs[0].status = "outcome_unknown";
      state.runs[0].items[0].status = "outcome_unknown";
    });
    await expect(
      command(sessionId, { type: "cancel", planId }),
    ).rejects.toThrow("Reconcile submitted transactions");
    await expect(command(sessionId, { type: "reset" })).rejects.toThrow(
      "Reconcile submitted transactions",
    );
    const state = await readState(sessionId);
    expect(state.portfolio!.reserved["usd-coin"]).toBe("30000000");
  });
  it("retains one unfinished portfolio slot until all flow actions finish", async () => {
    const { sessionId, planId } = await create(independentGraph());
    await command(sessionId, { type: "activate", planId });
    await tick(sessionId);
    await processQueuedJobs();
    let state = await command(sessionId, {
      type: "createFlowPlan",
      flow: graph(),
      executionMode: "paper",
    });
    const another = state.plans.at(-1)!.id;
    await expect(
      command(sessionId, { type: "activate", planId: another }),
    ).rejects.toThrow("other unsettled plan");
    state = await readState(sessionId);
    expect(state.plans[0].status).toBe("active");
    expect(state.plans[1].status).toBe("draft");
  });
  it("uses the exact action allocation for a repeated token live quote", async () => {
    const { sessionId, planId } = await create();
    await command(sessionId, { type: "activate", planId });
    const runId = randomUUID(),
      itemId = randomUUID();
    await lockedState(sessionId, async (state) => {
      const plan = state.plans[0];
      state.walletAddress = "SYNTHETIC-VERIFIED-UI-TEST-ADDRESS";
      state.portfolio!.source = "wallet";
      state.portfolio!.walletAddress = state.walletAddress;
      state.portfolio!.paperModified = false;
      plan.executionMode = "wallet";
      state.runs.push({
        id: runId,
        planId,
        executionMode: "wallet",
        walletAddress: state.walletAddress,
        direction: "entry",
        status: "awaiting_approval",
        trigger: {
          outcome: "true",
          reason: "fixture",
          evaluatedAt: new Date().toISOString(),
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        items: [
          {
            id: itemId,
            assetId: "bonk",
            direction: "entry",
            actionNodeId: "buy-second",
            inputAssetId: "usd-coin",
            quantityAtomic: "20000000",
            status: "awaiting_approval",
            attempts: [],
          },
        ],
      });
    });
    rpc.mockClear();
    await expect(quoteLive(sessionId, { runId, itemId })).rejects.toThrow(
      "MOCK_RPC_BOUNDARY",
    );
    expect(rpc).toHaveBeenCalledOnce();
    await lockedState(sessionId, async (state) => {
      state.runs[0].items[0].quantityAtomic = "10000000";
    });
    rpc.mockClear();
    await expect(quoteLive(sessionId, { runId, itemId })).rejects.toThrow(
      "frozen allocation",
    );
    expect(rpc).not.toHaveBeenCalled();
  });
});
