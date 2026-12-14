import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const schema = `oskren_worker_process_test_${process.pid}`;
process.env.DB_SCHEMA = schema;
process.env.ALLOW_REPLAY_FIXTURES = "true";
const { migrate, pool, table } = await import("../src/server/db");
const { getSession, readState, revokeAllCredentials } =
  await import("../src/server/session");
const { automationCommand, listAutomations } =
  await import("../src/server/automation");
const cwd = fileURLToPath(new URL("..", import.meta.url));
let worker: ChildProcess | null = null;
let workerLog = "";

async function stopWorker() {
  const child = worker;
  worker = null;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => child.kill("SIGKILL"), 3500);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
    child.kill("SIGTERM");
  });
}
function startWorker() {
  if (worker) throw new Error("Test worker is already running");
  worker = spawn(process.execPath, ["--import", "tsx", "src/worker/index.ts"], {
    cwd,
    env: {
      ...process.env,
      DB_SCHEMA: schema,
      NODE_ENV: "test",
      ALLOW_REPLAY_FIXTURES: "true",
      AUTOMATION_ENABLED: "false",
      AUTOMATION_VAULT_PROGRAM_ID: "",
      AUTOMATION_EXECUTOR_KEYPAIR_FILE: "",
      COINGECKO_API_KEY: "",
      HELIUS_API_KEY: "",
      SOLANA_RPC_URL: "http://127.0.0.1:1",
      COINGECKO_API_BASE_URL: "https://api.coingecko.com/api/v3",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const capture = (chunk: Buffer) => {
    workerLog = (workerLog + chunk.toString()).slice(-8000);
  };
  worker.stdout?.on("data", capture);
  worker.stderr?.on("data", capture);
}
async function until<T>(
  read: () => Promise<T>,
  ready: (value: T) => boolean,
  label: string,
): Promise<T> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (worker && (worker.exitCode !== null || worker.signalCode !== null))
      throw new Error(
        `Replay worker exited while waiting for ${label}: ${workerLog}`,
      );
    const value = await read();
    if (ready(value)) return value;
    await delay(100);
  }
  throw new Error(`Replay worker did not finish ${label}: ${workerLog}`);
}
async function heartbeat() {
  const result = await pool.query(
    `SELECT last_seen_at,last_evaluated_at,error FROM ${table("worker_status")} WHERE id=1`,
  );
  return result.rows[0] as
    | { last_seen_at: Date; last_evaluated_at: Date; error: string | null }
    | undefined;
}

async function waitForCompletedCycle(previous: Date) {
  const first = await until(
    heartbeat,
    (value) =>
      Boolean(value?.last_evaluated_at && value.last_evaluated_at > previous),
    "evaluation progress after restart",
  );
  // Liveness heartbeats can continue during an interrupted provider call.
  // Require two evaluation-progress updates to prove a full iteration ran.
  return until(
    heartbeat,
    (value) =>
      Boolean(
        value?.last_evaluated_at &&
        value.last_evaluated_at > first!.last_evaluated_at,
      ),
    "completed worker cycle",
  );
}

describe.skipIf(!process.env.DATABASE_URL)(
  "actual unattended worker process",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    afterAll(async () => {
      await stopWorker();
      await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
      await pool.end();
    });

    it("runs after browser revocation, resumes persisted schedules after restarts, and never repeats a settled installment or stopped strategy", async () => {
      const session = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      const initial = await readState(session.id);
      expect(initial.market.mode).toBe("replay");
      initial.portfolio!.balances["usd-coin"] = "100000000";
      initial.portfolio!.balances["jupiter-exchange-solana"] = "0";
      initial.portfolio!.paperUsdcAtomic = "0";
      initial.activity.push({
        id: "before-worker",
        at: new Date().toISOString(),
        type: "test",
        message: "Persistent account history",
      });
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        session.id,
        JSON.stringify(initial),
      ]);
      let created = await automationCommand(session.id, {
        type: "create",
        executionMode: "paper",
        definition: {
          name: "One unattended Demo purchase",
          action: {
            type: "buy",
            assetId: "jupiter-exchange-solana",
            amountAtomic: "10000000",
          },
        },
      });
      const once = created.strategies[0];
      created = await automationCommand(session.id, {
        type: "create",
        executionMode: "paper",
        definition: {
          name: "Persistent Demo DCA",
          action: {
            type: "dca",
            direction: "buy",
            assetId: "jupiter-exchange-solana",
            installmentAtomic: "10000000",
            budgetAtomic: "40000000",
            intervalSeconds: 60,
          },
        },
      });
      const dca = created.strategies.find(
        (strategy) => strategy.id !== once.id,
      )!;
      await automationCommand(session.id, {
        type: "arm",
        id: once.id,
        revision: once.revision,
      });
      await automationCommand(session.id, {
        type: "arm",
        id: dca.id,
        revision: dca.revision,
      });
      await revokeAllCredentials(session.id);
      await pool.query(
        `UPDATE ${table("sessions")} SET expires_at=now()-interval '1 year' WHERE id=$1`,
        [session.id],
      );
      expect(
        (
          await pool.query(
            `SELECT count(*)::int AS count FROM ${table("browser_credentials")} WHERE account_id=$1 AND revoked_at IS NULL`,
            [session.id],
          )
        ).rows[0].count,
      ).toBe(0);

      startWorker();
      const first = await until(
        () => listAutomations(session.id),
        (list) =>
          list.intents.filter((intent) => intent.status === "confirmed")
            .length === 2,
        "first one-shot and DCA fills",
      );
      expect(
        first.strategies.find((strategy) => strategy.id === once.id)!.runtime
          .status,
      ).toBe("completed");
      expect(
        first.strategies.find((strategy) => strategy.id === dca.id)!.runtime,
      ).toMatchObject({ installments: 1, spentAtomic: "10000000" });
      expect(
        first.intents.every(
          (intent) =>
            intent.result.simulated === true &&
            intent.result.source === "replay",
        ),
      ).toBe(true);
      const firstIds = first.intents.map((intent) => intent.id).sort();
      const firstHeartbeat = await until(
        heartbeat,
        (value) => Boolean(value?.last_seen_at),
        "worker heartbeat",
      );
      expect(firstHeartbeat!.error).toBeNull();
      await stopWorker();

      const restartProgress = (await heartbeat())!.last_evaluated_at;
      startWorker();
      await waitForCompletedCycle(restartProgress);
      const afterRestart = await listAutomations(session.id);
      expect(afterRestart.intents.map((intent) => intent.id).sort()).toEqual(
        firstIds,
      );
      expect(
        afterRestart.strategies.find((strategy) => strategy.id === dca.id)!
          .runtime.installments,
      ).toBe(1);

      // Advance the stored due timestamp instead of waiting for a 60-second slot.
      await pool.query(
        `UPDATE ${table("automation_strategies")} SET runtime=jsonb_set(runtime,'{nextDueAt}',to_jsonb((now()-interval '1 second')::text)) WHERE id=$1`,
        [dca.id],
      );
      const second = await until(
        () => listAutomations(session.id),
        (list) =>
          list.strategies.find((strategy) => strategy.id === dca.id)!.runtime
            .installments === 2,
        "next persisted DCA slot",
      );
      expect(second.intents).toHaveLength(3);
      expect(new Set(second.intents.map((intent) => intent.id)).size).toBe(3);
      expect(
        second.strategies.find((strategy) => strategy.id === dca.id)!.runtime
          .spentAtomic,
      ).toBe("20000000");
      expect(
        second.strategies.find((strategy) => strategy.id === once.id)!.runtime
          .spentAtomic,
      ).toBe("10000000");
      await stopWorker();

      const currentDca = (await listAutomations(session.id)).strategies.find(
        (strategy) => strategy.id === dca.id,
      )!;
      await automationCommand(session.id, {
        type: "stop",
        id: dca.id,
        revision: currentDca.revision,
      });
      await pool.query(
        `UPDATE ${table("automation_strategies")} SET runtime=jsonb_set(runtime,'{nextDueAt}',to_jsonb((now()-interval '1 hour')::text)) WHERE id=$1`,
        [dca.id],
      );
      const stoppedHeartbeat = await heartbeat();
      startWorker();
      await waitForCompletedCycle(stoppedHeartbeat!.last_evaluated_at);
      const stopped = await listAutomations(session.id);
      expect(stopped.intents).toHaveLength(3);
      expect(
        stopped.strategies.find((strategy) => strategy.id === dca.id)!.runtime,
      ).toMatchObject({
        status: "stopped",
        installments: 2,
        spentAtomic: "20000000",
      });
      const state = await readState(session.id);
      expect(state.portfolio!.balances["usd-coin"]).toBe("70000000");
      expect(state.activity.some((event) => event.id === "before-worker")).toBe(
        true,
      );
      expect(state.walletAddress).toBeUndefined();
      expect(
        stopped.intents.every((intent) => intent.result.simulated === true),
      ).toBe(true);
      expect(
        (
          await pool.query(
            `SELECT count(*)::int AS count FROM ${table("automation_vault_requests")}`,
          )
        ).rows[0].count,
      ).toBe(0);
      expect(workerLog).toContain("Strategy worker starting");
      expect(workerLog).not.toContain("Worker iteration failed");
      expect(workerLog).not.toContain("CoinGecko refresh failed");
      expect(workerLog).not.toContain("Automation evaluation failed");
    }, 35_000);
  },
);
