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

    it("keeps Live work durable after browser revocation and restarts without executing historical simulations", async () => {
      const session = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      const paper = await automationCommand(session.id, {
        type: "create",
        executionMode: "paper",
        definition: {
          name: "Historical simulation",
          action: {
            type: "buy",
            assetId: "jupiter-exchange-solana",
            amountAtomic: "10000000",
          },
        },
      });
      const simulation = paper.strategies[0];
      await automationCommand(session.id, {
        type: "arm",
        id: simulation.id,
        revision: simulation.revision,
      });
      const live = await automationCommand(session.id, {
        type: "create",
        executionMode: "wallet",
        definition: {
          name: "Unfunded Live fixture",
          action: {
            type: "buy",
            assetId: "jupiter-exchange-solana",
            amountAtomic: "10000000",
          },
        },
      });
      const strategy = live.strategies.find(
        (s) => s.executionMode === "wallet",
      )!;
      // This fixture seeds a runtime directly; the real activation API requires funding.
      const { armAutomation } = await import("../src/core/automation");
      await pool.query(
        `UPDATE ${table("automation_strategies")} SET runtime=$2 WHERE id=$1`,
        [strategy.id, JSON.stringify(armAutomation(strategy.runtime))],
      );
      await revokeAllCredentials(session.id);
      await pool.query(
        `UPDATE ${table("sessions")} SET expires_at=now()-interval '1 year' WHERE id=$1`,
        [session.id],
      );
      startWorker();
      await until(
        () => listAutomations(session.id),
        (list) => list.intents.some((i) => i.strategy_id === strategy.id),
        "durable Live intent",
      );
      const firstHeartbeat = await until(
        heartbeat,
        (h) => Boolean(h?.last_evaluated_at),
        "worker cycle",
      );
      await stopWorker();
      startWorker();
      await waitForCompletedCycle(firstHeartbeat!.last_evaluated_at);
      const result = await listAutomations(session.id);
      expect(
        result.intents.filter((i) => i.strategy_id === simulation.id),
      ).toHaveLength(0);
      expect(
        result.intents.filter((i) => i.strategy_id === strategy.id),
      ).toHaveLength(1);
      const signed = await pool.query(
        `SELECT count(*)::int n FROM ${table("automation_execution_attempts")}`,
      );
      expect(signed.rows[0].n).toBe(0);
      expect(
        result.intents.every(
          (i) =>
            !["submitted", "confirmed", "outcome_unknown"].includes(i.status),
        ),
      ).toBe(true);
      expect((await readState(session.id)).walletAddress).toBeUndefined();
      expect(workerLog).toContain("owner-funded execution budgets");
      expect(workerLog).not.toContain("Worker iteration failed");
    }, 25000);
  },
);
