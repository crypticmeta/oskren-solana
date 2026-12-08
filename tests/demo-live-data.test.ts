import "dotenv/config";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  allocatePlan,
  createDemoState,
  createReplayPrices,
  createReplayState,
  evaluateCondition,
  reserveAllocations,
  type AppState,
  type ExitRun,
  type Plan,
} from "../src/core";

process.env.DB_SCHEMA = `exit_engine_demo_live_test_${process.pid}`;
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, readState, upgradeDemoMarket } =
  await import("../src/server/session");
const { replayFixturesEnabled } = await import("../src/server/replay-policy");
const { command } = await import("../src/server/commands");
const {
  evaluateSession: evaluateSessionRaw,
  processQueuedJobs,
  settleRun,
} = await import("../src/server/engine");

const { publishMarketSnapshot } = await import("../src/server/market-snapshot");
async function evaluateSession(
  sessionId: string,
  prices?: import("../src/core").Prices,
  error?: string,
) {
  if (prices || error) await publishMarketSnapshot(prices, error);
  return evaluateSessionRaw(sessionId, prices, error);
}

function livePrices(ageMs = 0) {
  const prices = createReplayPrices(Date.now() - ageMs);
  for (const observation of Object.values(prices))
    observation.source = "coingecko";
  prices.bitcoin.priceUsd = "80000";
  return prices;
}

function replayExit(): { state: AppState; plan: Plan; run: ExitRun } {
  const state = createReplayState("legacy-owner");
  const at = new Date().toISOString();
  const allocations = allocatePlan(state.baskets[0], state.portfolio!, 5000);
  state.portfolio = reserveAllocations(state.portfolio!, allocations);
  const plan: Plan = {
    id: "legacy-plan",
    name: "Legacy rule",
    basketId: "speculative",
    basketVersion: 1,
    signalId: "bitcoin",
    operator: "lte",
    threshold: "100000",
    sellBps: 5000,
    executionMode: "paper",
    status: "triggered",
    createdAt: at,
    updatedAt: at,
    allocations,
    runId: "legacy-run",
  };
  const run: ExitRun = {
    id: "legacy-run",
    planId: plan.id,
    executionMode: "paper",
    dataSource: "replay",
    status: "queued",
    createdAt: at,
    updatedAt: at,
    trigger: evaluateCondition(plan, state.prices.bitcoin),
    items: allocations.map((allocation, index) => ({
      id: `item-${index}`,
      assetId: allocation.assetId,
      quantityAtomic: allocation.saleAtomic,
      status: "queued",
      attempts: [],
    })),
  };
  state.plans.push(plan);
  state.runs.push(run);
  return { state, plan, run };
}

beforeEach(() => {
  vi.stubEnv("ALLOW_REPLAY_FIXTURES", "false");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error(
        "These tests must not request real prices or submit a swap.",
      );
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(async () => {
  await pool.end();
});

describe("Demo live-data defaults and legacy recovery", () => {
  it("starts with live data pending while retaining a clearly separate sample portfolio", () => {
    const state = createDemoState("owner");
    expect(state.market).toEqual({ mode: "live", updatedAt: null });
    expect(state.prices).toEqual({});
    expect(state.walletAddress).toBeUndefined();
    expect(state.portfolio?.source).toBe("replay");
    expect(BigInt(state.portfolio!.balances.bonk)).toBeGreaterThan(0n);
    expect(state.plans).toEqual([]);
  });

  it("keeps replay an explicit nonproduction fixture", () => {
    vi.stubEnv("ALLOW_REPLAY_FIXTURES", "true");
    expect(replayFixturesEnabled()).toBe(true);
    vi.stubEnv("NODE_ENV", "production");
    expect(replayFixturesEnabled()).toBe(false);
    const fixture = createReplayState("test");
    expect(fixture.market.mode).toBe("replay");
    expect(
      Object.values(fixture.prices).every((value) => value.source === "replay"),
    ).toBe(true);
  });

  it("preserves completed paper fills and reservations while retiring unfinished replay work", () => {
    const { state, plan, run } = replayExit();
    state.prices.bonk.priceUsd = null;
    settleRun(state, run);
    expect(run.status).toBe("partial");
    state.walletAddress = "read-only-wallet-identity";
    const portfolio = structuredClone(state.portfolio);
    const completed = structuredClone(
      run.items.filter((item) => item.status === "simulated"),
    );
    const trigger = structuredClone(run.trigger);
    const attempts = run.items.find((item) => item.assetId === "bonk")!.attempts
      .length;
    expect(upgradeDemoMarket(state)).toBe(true);
    expect(state.portfolio).toEqual(portfolio);
    expect(state.walletAddress).toBe("read-only-wallet-identity");
    expect(run.items.filter((item) => item.status === "simulated")).toEqual(
      completed,
    );
    expect(run.trigger).toEqual(trigger);
    expect(run.dataSource).toBe("replay");
    expect(plan.status).toBe("partial");
    expect(run.items.find((item) => item.assetId === "bonk")).toMatchObject({
      status: "failed",
      error:
        "This practice exit used sample prices. Create a new rule to use live prices.",
    });
    expect(
      run.items.find((item) => item.assetId === "bonk")!.attempts,
    ).toHaveLength(attempts);
    expect(state.prices).toEqual({});
    expect(state.market.mode).toBe("live");
    expect(upgradeDemoMarket(state)).toBe(false);
    expect(
      state.activity.filter((value) => value.type === "market.live-upgrade"),
    ).toHaveLength(1);
  });

  it("does not rewrite completed or unrecorded historical price provenance", () => {
    const { state, run } = replayExit();
    settleRun(state, run);
    delete run.dataSource;
    const history = structuredClone(run);
    upgradeDemoMarket(state);
    expect(run).toEqual(history);
  });

  it.each(["replay", undefined] as const)(
    "cannot settle an old %s-price exit using later live prices",
    (source) => {
      const { state, run } = replayExit();
      run.dataSource = source;
      state.market = { mode: "live", updatedAt: null };
      state.prices = livePrices();
      const portfolio = structuredClone(state.portfolio);
      settleRun(state, run);
      expect(run.status).toBe("failed");
      expect(state.portfolio).toEqual(portfolio);
      expect(run.items.every((item) => item.status === "failed")).toBe(true);
    },
  );
});

describe.skipIf(!process.env.DATABASE_URL)(
  "Demo live-data PostgreSQL boundaries",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
    });
    async function createPlan(sessionId: string) {
      const state = await command(sessionId, {
        type: "createPlan",
        basketId: "speculative",
        signalId: "bitcoin",
        operator: "lte",
        threshold: "90000",
        sellBps: 5000,
        executionMode: "paper",
      });
      const planId = state.plans.at(-1)!.id;
      await command(sessionId, { type: "activate", planId });
      return planId;
    }

    it("creates live-data sessions and settles Demo exits with CoinGecko observations without a swap", async () => {
      const session = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      expect((await readState(session.id)).market.mode).toBe("live");
      const initial = (await readState(session.id)).portfolio!;
      await createPlan(session.id);
      await evaluateSession(session.id);
      let state = await readState(session.id);
      expect(state.plans[0].lastEvaluation?.outcome).toBe("unknown");
      expect(state.runs).toHaveLength(0);
      await evaluateSession(session.id, livePrices());
      await processQueuedJobs();
      state = await readState(session.id);
      expect(state.runs[0]).toMatchObject({
        executionMode: "paper",
        dataSource: "live",
        status: "simulated",
      });
      expect(
        state.runs[0].items.every(
          (item) => item.status === "simulated" && !item.transactionSignature,
        ),
      ).toBe(true);
      expect(BigInt(state.portfolio!.paperUsdcAtomic)).toBeGreaterThan(0n);
      expect(state.portfolio!.balances.bonk).toBe(
        (BigInt(initial.balances.bonk) / 2n).toString(),
      );
      expect(fetch).not.toHaveBeenCalled();
      state = await command(session.id, { type: "reset" });
      expect(state.market.mode).toBe("live");
      expect(state.prices.bitcoin.source).toBe("coingecko");
    });

    it("waits for fresh prices and blocks triggers during a provider failure", async () => {
      const session = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      await createPlan(session.id);
      await evaluateSession(session.id, livePrices(121_000));
      expect(
        (await readState(session.id)).plans[0].lastEvaluation?.outcome,
      ).toBe("unknown");
      await evaluateSession(
        session.id,
        undefined,
        "Market prices are unavailable.",
      );
      const state = await readState(session.id);
      expect(state.runs).toHaveLength(0);
      expect(state.plans[0].status).toBe("active");
      expect(state.plans[0].lastEvaluation?.outcome).toBe("unknown");
      expect(state.market.error).toContain("temporarily unavailable");
    });

    it("rejects replay observations passed to a live-data evaluation", async () => {
      const session = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      await createPlan(session.id);
      const replay = createReplayPrices();
      replay.bitcoin.priceUsd = "80000";
      await evaluateSession(session.id, replay);
      const state = await readState(session.id);
      expect(state.prices).toEqual({});
      expect(state.market.error).toBeTruthy();
      expect(state.runs).toHaveLength(0);
    });

    it("upgrades an existing cookie session once without replacing identity or balances", async () => {
      const session = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      const legacy = createReplayState(session.id);
      legacy.portfolio!.balances.bonk = "12345";
      legacy.portfolio!.paperUsdcAtomic = "456";
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        session.id,
        JSON.stringify(legacy),
      ]);
      const request = new Request("http://localhost:3000/api/state", {
        headers: { cookie: session.setCookie!.split(";")[0] },
      });
      const sessions = await Promise.all([
        getSession(request),
        getSession(request),
        getSession(request),
      ]);
      expect(
        sessions.every((value) => value.id === session.id && !value.setCookie),
      ).toBe(true);
      const state = await readState(session.id);
      expect(state.market.mode).toBe("live");
      expect(state.portfolio).toEqual(legacy.portfolio);
      expect(
        state.activity.filter((value) => value.type === "market.live-upgrade"),
      ).toHaveLength(1);
    });
  },
);
