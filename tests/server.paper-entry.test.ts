import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createReplayPrices } from "../src/core";

process.env.DB_SCHEMA = `exit_engine_paper_entry_test_${process.pid}`;
process.env.ALLOW_REPLAY_FIXTURES = "false";
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, readState, lockedState } =
  await import("../src/server/session");
const { command } = await import("../src/server/commands");
const { evaluateSession: evaluateSessionRaw, processQueuedJobs } =
  await import("../src/server/engine");
const livePrices = () =>
  Object.fromEntries(
    Object.entries(createReplayPrices()).map(([id, p]) => [
      id,
      { ...p, source: "coingecko" as const },
    ]),
  );
const { publishMarketSnapshot } = await import("../src/server/market-snapshot");
async function evaluateSession(
  sessionId: string,
  prices?: import("../src/core").Prices,
  error?: string,
) {
  if (prices || error) await publishMarketSnapshot(prices, error);
  return evaluateSessionRaw(sessionId, prices, error);
}

async function create(basketId = "speculative", budgetUsdc = "30") {
  const s = await getSession(new Request("http://localhost:3000/api/state"));
  const state = await command(s.id, {
    type: "createPlan",
    basketId,
    signalId: "bitcoin",
    operator: "lte",
    threshold: "100000",
    sellBps: 5000,
    direction: "entry",
    budgetUsdc,
  });
  return { id: s.id, planId: state.plans.at(-1)!.id };
}
describe.skipIf(!process.env.DATABASE_URL)("paper Entry execution", () => {
  beforeAll(() => migrate());
  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${table("sessions").split(".")[0]} CASCADE`);
    await pool.end();
  });
  it("freezes Buy and Sell under one trigger, including the same token on both sides", async () => {
    const session = await getSession(
      new Request("http://localhost:3000/api/state"),
    );
    let state = await command(session.id, {
      type: "createPlan",
      basketId: "token:bonk",
      entryBasketId: "token:bonk",
      direction: "both",
      budgetUsdc: "10",
      signalId: "bitcoin",
      operator: "lte",
      threshold: "100000",
      sellBps: 5000,
    });
    const planId = state.plans[0].id;
    const held = BigInt(state.portfolio!.balances.bonk);
    state = await command(session.id, { type: "activate", planId });
    expect(state.plans).toHaveLength(1);
    expect(state.plans[0].allocations.map((a) => a.direction)).toEqual([
      "exit",
      "entry",
    ]);
    expect(state.portfolio!.reserved.bonk).toBe((held / 2n).toString());
    expect(state.portfolio!.reserved["usd-coin"]).toBe("10000000");
    await Promise.all([
      evaluateSession(session.id, livePrices()),
      evaluateSession(session.id, livePrices()),
    ]);
    state = await readState(session.id);
    expect(state.runs).toHaveLength(1);
    expect(new Set(state.runs[0].items.map((i) => i.id)).size).toBe(2);
    await Promise.all([processQueuedJobs(), processQueuedJobs()]);
    state = await readState(session.id);
    expect(state.runs[0].status).toBe("simulated");
    expect(state.runs[0].items.map((i) => i.direction)).toEqual([
      "exit",
      "entry",
    ]);
    expect(state.runs[0].items.every((i) => i.attempts.length === 1)).toBe(
      true,
    );
    expect(state.portfolio!.balances.bonk).toBe(
      (
        held -
        held / 2n +
        BigInt(state.runs[0].items[1].receivedAtomic!)
      ).toString(),
    );
    expect(state.portfolio!.balances["usd-coin"]).toBe("990000000");
    expect(state.portfolio!.reserved.bonk).toBe("0");
    expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
  });
  it("retries only a failed Buy after the Sell completed and does not reevaluate the combined trigger", async () => {
    const session = await getSession(
      new Request("http://localhost:3000/api/state"),
    );
    let state = await command(session.id, {
      type: "createPlan",
      basketId: "token:jupiter-exchange-solana",
      entryBasketId: "token:bonk",
      direction: "both",
      budgetUsdc: "10",
      signalId: "bitcoin",
      operator: "lte",
      threshold: "100000",
      sellBps: 5000,
    });
    const planId = state.plans[0].id;
    await command(session.id, { type: "activate", planId });
    const missing = livePrices();
    delete missing.bonk;
    await evaluateSession(session.id, missing);
    await processQueuedJobs();
    state = await readState(session.id);
    expect(state.runs[0].status).toBe("partial");
    expect(state.runs[0].items.map((i) => i.status)).toEqual([
      "simulated",
      "failed",
    ]);
    const sellProceeds = state.portfolio!.paperUsdcAtomic;
    const sellBalance = state.portfolio!.balances["jupiter-exchange-solana"];
    const originalTrigger = state.runs[0].trigger;
    const recovered = livePrices();
    recovered.bitcoin.priceUsd = "200000";
    await evaluateSession(session.id, recovered);
    await command(session.id, { type: "retry", runId: state.runs[0].id });
    await processQueuedJobs();
    state = await readState(session.id);
    expect(state.runs).toHaveLength(1);
    expect(state.runs[0].trigger).toEqual(originalTrigger);
    expect(state.runs[0].items.map((i) => i.attempts.length)).toEqual([1, 2]);
    expect(state.runs[0].status).toBe("simulated");
    expect(state.portfolio!.paperUsdcAtomic).toBe(sellProceeds);
    expect(state.portfolio!.balances["jupiter-exchange-solana"]).toBe(
      sellBalance,
    );
    expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
  });
  it("rejects an unfunded combined Buy before reserving Sell and releases only unfinished directions", async () => {
    const session = await getSession(
      new Request("http://localhost:3000/api/state"),
    );
    let state = await command(session.id, {
      type: "createPlan",
      basketId: "token:bonk",
      entryBasketId: "token:bonk",
      direction: "both",
      budgetUsdc: "1001",
      signalId: "bitcoin",
      operator: "lte",
      threshold: "100000",
      sellBps: 5000,
    });
    const planId = state.plans[0].id;
    const original = JSON.stringify(state.portfolio);
    await expect(
      command(session.id, { type: "activate", planId }),
    ).rejects.toMatchObject({ status: 409 });
    expect(JSON.stringify((await readState(session.id)).portfolio)).toBe(
      original,
    );
    await lockedState(session.id, async (value) => {
      value.plans[0].budgetUsdc = "10";
    });
    await command(session.id, { type: "activate", planId });
    await evaluateSession(session.id, livePrices());
    // Simulate one successful Sell and a failed Buy for the same token.
    await lockedState(session.id, async (value) => {
      const sell = value.runs[0].items[0];
      sell.status = "simulated";
      // An older worker can omit direction tags; cancellation still matches frozen input assets.
      delete sell.direction;
      delete value.runs[0].items[1].direction;
      value.portfolio!.reserved.bonk = "0";
      value.runs[0].items[1].status = "failed";
      value.runs[0].status = "partial";
      value.plans[0].status = "partial";
    });
    state = await command(session.id, { type: "cancel", planId });
    expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
    expect(state.runs[0].items.map((i) => i.status)).toEqual([
      "simulated",
      "cancelled",
    ]);
  });
  it("reserves equal input USDC and credits purchased tokens once across concurrent workers", async () => {
    const s = await create();
    const before = (await readState(s.id)).portfolio!;
    await command(s.id, { type: "activate", planId: s.planId });
    let state = await readState(s.id);
    expect(state.portfolio!.reserved["usd-coin"]).toBe("30000000");
    expect(state.plans[0].allocations.map((a) => a.saleAtomic)).toEqual([
      "10000000",
      "10000000",
      "10000000",
    ]);
    await evaluateSession(s.id, livePrices());
    await Promise.all([processQueuedJobs(), processQueuedJobs()]);
    state = await readState(s.id);
    expect(state.runs[0].direction).toBe("entry");
    expect(state.runs[0].status).toBe("simulated");
    expect(state.portfolio!.balances["usd-coin"]).toBe("970000000");
    expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
    for (const item of state.runs[0].items) {
      expect(item.inputAssetId).toBe("usd-coin");
      expect(item.attempts).toHaveLength(1);
      expect(BigInt(state.portfolio!.balances[item.assetId])).toBe(
        BigInt(before.balances[item.assetId]) + BigInt(item.receivedAtomic!),
      );
      expect(item.attempts[0].spentUsdcAtomic).toBe("10000000");
    }
    const snapshot = JSON.stringify(state.portfolio);
    await processQueuedJobs();
    expect(JSON.stringify((await readState(s.id)).portfolio)).toBe(snapshot);
  });
  it("retains failed input reservation, retries only unfinished items, and cancels only remaining USDC", async () => {
    const s = await create();
    await command(s.id, { type: "activate", planId: s.planId });
    const prices = livePrices();
    delete prices.bonk;
    await evaluateSession(s.id, prices);
    await processQueuedJobs();
    let state = await readState(s.id);
    expect(state.runs[0].status).toBe("partial");
    expect(state.portfolio!.reserved["usd-coin"]).toBe("10000000");
    const successful = state.runs[0].items
      .filter((i) => i.status === "simulated")
      .map((i) => i.receivedAtomic);
    await evaluateSession(s.id, livePrices());
    await command(s.id, { type: "retry", runId: state.runs[0].id });
    await processQueuedJobs();
    state = await readState(s.id);
    expect(state.runs[0].status).toBe("simulated");
    expect(
      state.runs[0].items
        .filter((i) => i.attempts.length === 1)
        .map((i) => i.receivedAtomic),
    ).toEqual(successful);
    expect(
      state.runs[0].items.find((i) => i.assetId === "bonk")!.attempts,
    ).toHaveLength(2);
    const cancelled = await create();
    await command(cancelled.id, { type: "activate", planId: cancelled.planId });
    await evaluateSession(cancelled.id, prices);
    await processQueuedJobs();
    const spent = (await readState(cancelled.id)).portfolio!.balances[
      "usd-coin"
    ];
    state = await command(cancelled.id, {
      type: "cancel",
      planId: cancelled.planId,
    });
    expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
    expect(state.portfolio!.balances["usd-coin"]).toBe(spent);
  });
  it("merges simulated exit proceeds once and refuses an over-budget activation without changing funds", async () => {
    const s = await create("token:bonk", "1001");
    await expect(
      command(s.id, { type: "activate", planId: s.planId }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await readState(s.id)).portfolio!.paperModified).toBeUndefined();
    await lockedState(s.id, async (state) => {
      state.portfolio!.paperUsdcAtomic = "2000000";
    });
    let state = await command(s.id, { type: "activate", planId: s.planId });
    expect(state.portfolio!.balances["usd-coin"]).toBe("1002000000");
    expect(state.portfolio!.paperUsdcAtomic).toBe("0");
    expect(state.portfolio!.reserved["usd-coin"]).toBe("1001000000");
    expect(state.plans[0].basketId).not.toBe("token:bonk");
    expect(
      state.baskets.find((b) => b.id === state.plans[0].basketId)!.assetIds,
    ).toEqual(["bonk"]);
  });
  it("fails closed without live purchase prices and never debits wallet-approved runs in the paper worker", async () => {
    const s = await create("token:bonk", "10");
    await command(s.id, { type: "activate", planId: s.planId });
    const prices = livePrices();
    delete prices["usd-coin"];
    await evaluateSession(s.id, prices);
    await processQueuedJobs();
    let state = await readState(s.id);
    expect(state.runs[0].status).toBe("failed");
    expect(state.portfolio!.balances["usd-coin"]).toBe("1000000000");
    expect(state.portfolio!.reserved["usd-coin"]).toBe("10000000");
    expect(state.runs[0].items[0].receivedAtomic).toBeUndefined();
    const wallet = await create("token:bonk", "10");
    await command(wallet.id, { type: "activate", planId: wallet.planId });
    await evaluateSession(wallet.id, livePrices());
    await lockedState(wallet.id, async (state) => {
      state.plans[0].executionMode = "wallet";
      state.runs[0].executionMode = "wallet";
    });
    const before = JSON.stringify((await readState(wallet.id)).portfolio);
    await processQueuedJobs();
    state = await readState(wallet.id);
    expect(state.runs[0].status).toBe("awaiting_approval");
    expect(state.runs[0].items[0].attempts).toHaveLength(0);
    expect(JSON.stringify(state.portfolio)).toBe(before);
  });
  it("reset keeps target baskets and completed purchases as history while restoring practice USDC", async () => {
    const s = await create("token:bonk", "10");
    await command(s.id, { type: "activate", planId: s.planId });
    await evaluateSession(s.id, livePrices());
    await processQueuedJobs();
    const before = await readState(s.id);
    const state = await command(s.id, { type: "reset" });
    expect(state.baskets).toEqual(before.baskets);
    expect(state.runs).toEqual(before.runs);
    expect(state.plans).toEqual(before.plans);
    expect(state.portfolio!.balances["usd-coin"]).toBe("1000000000");
    expect(state.portfolio!.paperUsdcAtomic).toBe("0");
    expect(state.portfolio!.reserved).toEqual({});
    expect(state.market.mode).toBe("live");
    expect(state.walletImport).toBeUndefined();
    const next = await command(s.id, {
      type: "createPlan",
      basketId: "token:bonk",
      signalId: "bitcoin",
      operator: "lte",
      threshold: "100000",
      sellBps: 5000,
      direction: "entry",
      budgetUsdc: "10",
    });
    expect(next.baskets).toHaveLength(before.baskets.length);
  });

  it("rejects missing Entry budget and ineligible single-token targets; Exit single-token remains available", async () => {
    const s = await getSession(new Request("http://localhost:3000/api/state"));
    const base = {
      type: "createPlan",
      basketId: "token:bonk",
      signalId: "bitcoin",
      operator: "lte",
      threshold: "100000",
      sellBps: 5000,
    };
    await expect(
      command(s.id, { ...base, direction: "entry" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      command(s.id, { ...base, basketId: "token:solana" }),
    ).rejects.toMatchObject({ status: 400 });
    let state = await command(s.id, base);
    const plan = state.plans.at(-1)!;
    state = await command(s.id, { type: "activate", planId: plan.id });
    expect(state.plans.at(-1)!.allocations.map((a) => a.assetId)).toEqual([
      "bonk",
    ]);
  });
});
