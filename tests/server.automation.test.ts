import "dotenv/config";
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createReplayPrices, type Prices } from "../src/core";

process.env.DB_SCHEMA = `oskren_automation_test_${process.pid}`;
process.env.ALLOW_REPLAY_FIXTURES = "false";
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, readState } = await import("../src/server/session");
const { automationCommand, listAutomations, automationTick, contextFor } =
  await import("../src/server/automation");
const { publishMarketSnapshot } = await import("../src/server/market-snapshot");
const target = "jupiter-exchange-solana";
let now = Date.now();
function prices(at = now, value = "1"): Prices {
  const values = Object.fromEntries(
    Object.entries(createReplayPrices(at)).map(([id, quote]) => [
      id,
      { ...quote, source: "coingecko" as const },
    ]),
  );
  values[target].priceUsd = value;
  return values;
}
async function owner(cash = "100000000", tokens = "0") {
  const session = await getSession(
    new Request("http://localhost:3000/api/state"),
  );
  const state = await readState(session.id);
  state.portfolio!.balances["usd-coin"] = cash;
  state.portfolio!.balances[target] = tokens;
  await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
    session.id,
    JSON.stringify(state),
  ]);
  return session.id;
}
async function create(account: string, extra: Record<string, unknown> = {}) {
  const list = await automationCommand(account, {
    type: "create",
    executionMode: "paper",
    definition: {
      name: "Condition-controlled action",
      action: { type: "buy", assetId: target, amountAtomic: "10000000" },
      ...extra,
    },
  });
  return list.strategies[0];
}
async function arm(account: string, id: string) {
  const strategy = (await listAutomations(account)).strategies.find(
    (value) => value.id === id,
  )!;
  return automationCommand(account, {
    type: "arm",
    id,
    revision: strategy.revision,
  });
}
async function tick(at = now, price = "1") {
  await publishMarketSnapshot(prices(at, price));
  return automationTick(at);
}
const dca = {
  type: "dca",
  direction: "buy",
  assetId: target,
  installmentAtomic: "10000000",
  budgetAtomic: "30000000",
  intervalSeconds: 60,
};

describe.skipIf(!process.env.DATABASE_URL)(
  "durable automation execution boundaries",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
      await pool.end();
    });
    beforeEach(async () => {
      now = Date.now();
      await pool.query(
        `TRUNCATE ${table("automation_events")},${table("automation_intents")},${table("automation_strategies")},${table("automation_price_history")} RESTART IDENTITY CASCADE`,
      );
      await publishMarketSnapshot(prices());
    });

    it("replays draft autosaves without duplicates and rejects identifier collisions across owners", async () => {
      const account = await owner(),
        stranger = await owner(),
        id = randomUUID();
      const definition = {
        name: "Autosave",
        action: { type: "buy", assetId: target, amountAtomic: "10000000" },
      };
      const request = {
        type: "create",
        id,
        definition,
        executionMode: "paper",
      };
      await automationCommand(account, request);
      const before = await listAutomations(account);
      await automationCommand(account, request);
      expect(await listAutomations(account)).toEqual(before);
      await expect(automationCommand(stranger, request)).rejects.toMatchObject({
        status: 409,
      });
      expect((await listAutomations(stranger)).strategies).toHaveLength(0);
      const update = {
        type: "update",
        id,
        revision: 0,
        definition: { ...definition, name: "Edited" },
      };
      await automationCommand(account, update);
      const after = await listAutomations(account);
      await automationCommand(account, update);
      expect(await listAutomations(account)).toEqual(after);
      await expect(
        automationCommand(account, { ...update, definition }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it.each(["pause", "stop", "exit"] as const)(
      "holds queued Demo work while %s control observations are unavailable and recovers automatically",
      async (control) => {
        const account = await owner();
        const strategy = await create(account, {
          action: dca,
          [control]: {
            condition: {
              type: "price",
              assetId: "bitcoin",
              operator: "lte",
              threshold: "1",
            },
          },
        });
        await arm(account, strategy.id);
        await tick();
        const dueAt = now + 60000;
        const missingTrade = prices(dueAt);
        delete missingTrade[target];
        await publishMarketSnapshot(missingTrade);
        await automationTick(dueAt);
        expect((await listAutomations(account)).intents[0].status).toBe(
          "queued",
        );
        const missingControl = prices(dueAt + 1000);
        delete missingControl.bitcoin;
        await publishMarketSnapshot(missingControl);
        await automationTick(dueAt + 1000);
        const blocked = await listAutomations(account);
        expect(blocked.intents[0].status).toBe("queued");
        expect(blocked.strategies[0].runtime.blockedReason).toContain(
          `fresh ${control}`,
        );
        expect(blocked.strategies[0].runtime.spentAtomic).toBe("10000000");
        await tick(dueAt + 2000);
        const recovered = await listAutomations(account);
        expect(recovered.intents[0].status).toBe("confirmed");
        expect(recovered.strategies[0].runtime.spentAtomic).toBe("20000000");
      },
    );

    it("runs singular buy and sell actions once without selecting DCA", async () => {
      const account = await owner();
      const buy = await create(account);
      await arm(account, buy.id);
      await Promise.all([tick(), automationTick(now)]);
      await tick();
      let list = await listAutomations(account);
      expect(
        list.strategies.find((value) => value.id === buy.id)!.runtime.status,
      ).toBe("completed");
      expect(list.intents).toHaveLength(1);
      expect((await readState(account)).portfolio!.balances[target]).toBe(
        "10000000",
      );
      const sell = await create(account, {
        action: { type: "sell", assetId: target, amountAtomic: "2000000" },
      });
      await arm(account, sell.id);
      await tick();
      await tick();
      list = await listAutomations(account);
      expect(list.intents).toHaveLength(2);
      const state = await readState(account);
      expect(state.portfolio!.balances[target]).toBe("8000000");
      expect(state.portfolio!.balances["usd-coin"]).toBe("92000000");
      expect(
        list.intents.every((value) => value.result.simulated === true),
      ).toBe(true);
    });

    it("schedules DCA durably, skips missed slots and prevents duplicate worker installments", async () => {
      const account = await owner();
      const strategy = await create(account, { action: dca });
      await arm(account, strategy.id);
      await tick();
      await tick(now + 300000);
      await Promise.all([
        automationTick(now + 300000),
        automationTick(now + 300000),
      ]);
      let list = await listAutomations(account);
      expect(list.intents).toHaveLength(2);
      expect(list.strategies[0].runtime.spentAtomic).toBe("20000000");
      await tick(now + 360000);
      await automationTick(now + 360000);
      list = await listAutomations(account);
      expect(list.intents).toHaveLength(3);
      expect(list.strategies[0].runtime).toMatchObject({
        status: "completed",
        spentAtomic: "30000000",
      });
      expect((await readState(account)).portfolio!.balances["usd-coin"]).toBe(
        "70000000",
      );
    });

    it("waits through missing trade prices and resumes queued work automatically", async () => {
      const account = await owner();
      const strategy = await create(account);
      await arm(account, strategy.id);
      await publishMarketSnapshot(undefined, "provider unavailable");
      await automationTick(now);
      let list = await listAutomations(account);
      expect(list.intents[0].status).toBe("queued");
      expect(list.strategies[0].runtime.blockedReason).toContain(
        "missing or stale",
      );
      expect(list.strategies[0].runtime.status).toBe("running");
      await tick(now + 1000);
      list = await listAutomations(account);
      expect(list.intents).toHaveLength(1);
      expect(list.intents[0].status).toBe("confirmed");
      expect(list.strategies[0].runtime.status).toBe("completed");
    });

    it("cancels queued unsent work when a stop condition fires", async () => {
      const account = await owner();
      const strategy = await create(account, {
        stop: {
          condition: {
            type: "price",
            assetId: target,
            operator: "gte",
            threshold: "2",
          },
        },
      });
      await arm(account, strategy.id);
      const missingFundingPrice = prices();
      delete missingFundingPrice["usd-coin"];
      await publishMarketSnapshot(missingFundingPrice);
      await automationTick(now);
      await tick(now + 1000, "2");
      const list = await listAutomations(account);
      expect(list.intents[0].status).toBe("cancelled");
      expect(list.strategies[0].runtime).toMatchObject({
        status: "stopped",
        pendingIntent: null,
        spentAtomic: "0",
      });
      expect((await readState(account)).portfolio!.balances["usd-coin"]).toBe(
        "100000000",
      );
    });

    it("pauses queued work on conditions and resumes the same latched one-shot action", async () => {
      const account = await owner();
      const strategy = await create(account, {
        pause: {
          condition: {
            type: "price",
            assetId: target,
            operator: "gte",
            threshold: "2",
          },
        },
        resume: {
          condition: {
            type: "price",
            assetId: target,
            operator: "lte",
            threshold: "1",
          },
        },
      });
      await arm(account, strategy.id);
      const missingFundingPrice = prices();
      delete missingFundingPrice["usd-coin"];
      await publishMarketSnapshot(missingFundingPrice);
      await automationTick(now);
      await tick(now + 1000, "2");
      let list = await listAutomations(account);
      expect(list.intents[0].status).toBe("cancelled");
      expect(list.strategies[0].runtime.status).toBe("paused");
      await tick(now + 2000, "1");
      list = await listAutomations(account);
      expect(list.strategies[0].runtime.status).toBe("completed");
      expect(
        list.intents.filter((value) => value.status === "confirmed"),
      ).toHaveLength(1);
    });

    it("exits only strategy-acquired holdings independently of the installment condition", async () => {
      const account = await owner("100000000", "5000000");
      const strategy = await create(account, {
        action: dca,
        runWhile: {
          type: "price",
          assetId: target,
          operator: "lte",
          threshold: "1",
        },
        exit: {
          condition: {
            type: "price",
            assetId: target,
            operator: "gte",
            threshold: "2",
          },
        },
      });
      await arm(account, strategy.id);
      await tick();
      await tick(now + 60000, "2");
      const list = await listAutomations(account);
      expect(list.strategies[0].runtime).toMatchObject({
        status: "stopped",
        positionAtomic: "0",
      });
      expect(
        list.intents.find((value) => value.payload.reason === "exit")!.payload
          .inputAtomic,
      ).toBe("10000000");
      expect((await readState(account)).portfolio!.balances[target]).toBe(
        "5000000",
      );
      expect((await readState(account)).portfolio!.balances["usd-coin"]).toBe(
        "110000000",
      );
    });

    it("computes scoped strategy P&L from confirmed acquisitions and uses it to stop", async () => {
      const account = await owner("100000000", "900000000");
      const strategy = await create(account, {
        action: dca,
        stop: {
          condition: {
            type: "metric",
            metric: "strategyPnlPct",
            operator: "gte",
            threshold: "50",
          },
        },
      });
      await arm(account, strategy.id);
      await tick();
      await tick(now + 60000, "2");
      const list = await listAutomations(account);
      expect(list.strategies[0].runtime).toMatchObject({
        status: "stopped",
        spentAtomic: "10000000",
      });
      expect(list.intents).toHaveLength(1);
      const context = await contextFor(
        await readState(account),
        now + 60000,
        pool,
        list.strategies[0],
      );
      expect(context.metrics!.strategyPnlPct).toMatchObject({
        value: "100.000000000000",
        source: "ledger",
      });
    });

    it("persists actual price-change baselines across evaluations and waits for warmup", async () => {
      const account = await owner();
      const strategy = await create(account, {
        start: {
          condition: {
            type: "price_change",
            assetId: target,
            operator: "gte",
            threshold: "10",
            windowSeconds: 60,
          },
        },
      });
      await arm(account, strategy.id);
      await tick();
      expect((await listAutomations(account)).intents).toHaveLength(0);
      await tick(now + 60000, "1.2");
      const list = await listAutomations(account);
      expect(list.intents).toHaveLength(1);
      expect(list.strategies[0].runtime.status).toBe("completed");
      const baseline = await pool.query(
        `SELECT observation FROM ${table("automation_price_history")} WHERE asset_id=$1 AND observed_at=$2`,
        [target, new Date(now).toISOString()],
      );
      expect(baseline.rows[0].observation.priceUsd).toBe("1");
    });

    it("rejects unsupported liquidity and cost-basis-free sell P&L instead of fabricating metrics", async () => {
      const account = await owner();
      await expect(
        create(account, {
          start: {
            condition: {
              type: "metric",
              metric: "liquidityUsd",
              assetId: target,
              operator: "gte",
              threshold: "100",
            },
          },
        }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        create(account, {
          action: { type: "sell", assetId: target, amountAtomic: "1" },
          stop: {
            condition: {
              type: "metric",
              metric: "strategyPnlPct",
              operator: "lte",
              threshold: "-10",
            },
          },
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect((await listAutomations(account)).strategies).toHaveLength(0);
    });

    it("serializes competing strategies against shared unreserved cash", async () => {
      const account = await owner();
      const first = await create(account, {
        action: { type: "buy", assetId: target, amountAtomic: "60000000" },
      });
      const second = await create(account, {
        action: { type: "buy", assetId: target, amountAtomic: "60000000" },
      });
      await arm(account, first.id);
      await arm(account, second.id);
      await Promise.all([tick(), automationTick(now)]);
      const list = await listAutomations(account);
      expect(
        list.intents.filter((value) => value.status === "confirmed"),
      ).toHaveLength(1);
      expect(
        list.intents.filter((value) => value.status === "failed"),
      ).toHaveLength(1);
      expect((await readState(account)).portfolio!.balances["usd-coin"]).toBe(
        "40000000",
      );
    });

    it("enforces ownership and optimistic revisions on management actions", async () => {
      const account = await owner();
      const stranger = await owner();
      const strategy = await create(account);
      await expect(
        automationCommand(stranger, {
          type: "arm",
          id: strategy.id,
          revision: 0,
        }),
      ).rejects.toMatchObject({ status: 404 });
      await arm(account, strategy.id);
      await expect(
        automationCommand(account, {
          type: "stop",
          id: strategy.id,
          revision: 0,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect((await listAutomations(stranger)).strategies).toHaveLength(0);
    });

    it("records one strategy's evaluation failure without starving another account", async () => {
      const brokenOwner = await owner();
      const healthyOwner = await owner();
      const broken = await create(brokenOwner);
      const healthy = await create(healthyOwner);
      await arm(brokenOwner, broken.id);
      await arm(healthyOwner, healthy.id);
      await pool.query(
        `UPDATE ${table("automation_strategies")} SET runtime=jsonb_set(runtime,'{spentAtomic}','"corrupt"'::jsonb) WHERE id=$1`,
        [broken.id],
      );
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const result = await tick();
        expect(result.failed).toBe(1);
        expect(
          (await listAutomations(healthyOwner)).strategies[0].runtime.status,
        ).toBe("completed");
        expect(
          (await listAutomations(brokenOwner)).strategies[0].runtime
            .blockedReason,
        ).toContain("Automatic recovery will retry");
        expect(errors).toHaveBeenCalled();
      } finally {
        errors.mockRestore();
      }
    });
    it("does not spend a limited evaluation batch rotating through inactive history", async () => {
      const account = await owner();
      for (let index = 0; index < 5; index++) {
        const strategy = await create(account);
        await pool.query(
          `UPDATE ${table("automation_strategies")} SET runtime=jsonb_set(runtime,'{status}','"completed"'::jsonb),updated_at=now()-interval '1 day' WHERE id=$1`,
          [strategy.id],
        );
      }
      const active = await create(account);
      await arm(account, active.id);
      await automationTick(now, 1);
      const list = await listAutomations(account);
      expect(
        list.strategies.find((value) => value.id === active.id)!.runtime.status,
      ).toBe("completed");
      expect(list.intents).toHaveLength(1);
    });
  },
);
