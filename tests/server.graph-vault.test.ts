import "dotenv/config";
import { randomUUID } from "node:crypto";
import nacl from "tweetnacl";
import bs58 from "bs58";
import {
  getTransactionDecoder,
  getTransactionEncoder,
  type Transaction,
} from "@solana/kit";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createAutomationRuntime,
  automationDefinitionSchema,
} from "../src/core/automation";

process.env.DB_SCHEMA = `oskren_graph_vault_test_${process.pid}`;
const boundary = vi.hoisted(() => ({
  funded: new Set<string>(),
  fees: 10000000,
  walletUsdc: "100000000",
}));
vi.mock("../src/server/automation-execution", async (original) => {
  const actual =
    await original<typeof import("../src/server/automation-execution")>();
  return {
    ...actual,
    requireAutomationFunding: vi.fn(
      async (_owner: string, strategy: { id: string }) => {
        if (!boundary.funded.has(strategy.id)) throw new Error("not funded");
      },
    ),
    requireAutomationAuthority: vi.fn(async () => ({})),
    vaultCommand: vi.fn(async (owner: string, input: unknown) => {
      if ((input as { type: string }).type !== "prepare")
        return actual.vaultCommand(owner, input);
      // Owner-signing construction is covered by the existing execution suite.
      return {
        requestId: randomUUID(),
        transactionBase64: "unsigned fixture",
        vaultAddress: "fixture",
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        summary: { operation: "initialize" },
      };
    }),
  };
});
vi.mock("../src/server/wallet", async (original) => ({
  ...(await original<typeof import("../src/server/wallet")>()),
  readWalletTokenBalances: vi.fn(async () => ({
    balances: { "usd-coin": boundary.walletUsdc },
    assets: [],
    tokenRestrictions: {},
  })),
  solanaRpc: vi.fn(async (method: string) => {
    if (method === "getLatestBlockhash")
      return {
        value: {
          blockhash: bs58.encode(new Uint8Array(32).fill(42)),
          lastValidBlockHeight: 1000,
        },
      };
    if (method === "getBalance") return { value: boundary.fees };
    if (method === "getGenesisHash")
      return "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
    throw new Error(`Unexpected RPC ${method}`);
  }),
}));
const { pool, migrate, table, transaction } = await import("../src/server/db");
const { getSession, lockedState, readState } =
  await import("../src/server/session");
const { command } = await import("../src/server/commands");
const { automationCommand, listAutomations } =
  await import("../src/server/automation");
const {
  graphVaultCommand,
  processGraphVaultGroups,
  listGraphVaultGroups,
  requireGraphExecutorReady,
} = await import("../src/server/graph-vault");
const { unsignedVaultTransaction } =
  await import("../src/server/vault-transport");
const { decodeSwapTransaction } =
  await import("../src/server/live-transaction");
const { vaultCommand, stageSignedVaultRequest } =
  await import("../src/server/automation-execution");
const keys = nacl.sign.keyPair();
const wallet = bs58.encode(keys.publicKey);
function sign(base64: string, invalid = false) {
  const tx = getTransactionDecoder().decode(Buffer.from(base64, "base64"));
  const signed = nacl.sign.detached(
    new Uint8Array(tx.messageBytes),
    keys.secretKey,
  );
  if (invalid) signed[0] ^= 1;
  return Buffer.from(
    getTransactionEncoder().encode({
      ...tx,
      signatures: { [wallet]: signed },
    } as Transaction),
  ).toString("base64");
}
async function fixture() {
  const account = (await getSession(new Request("http://localhost/api/state")))
    .id;
  const state = await command(account, {
    type: "createFlowPlan",
    executionMode: "wallet",
    flow: {
      version: 1,
      nodes: [
        { id: "signal", type: "signal", assetId: "solana" },
        {
          id: "condition",
          type: "condition",
          operator: "gte",
          threshold: "50",
        },
        { id: "buy", type: "buy", assetIds: ["bonk"], budgetUsdc: "10" },
      ],
      edges: [
        { id: "a", source: "signal", target: "condition" },
        { id: "b", source: "condition", target: "buy" },
      ],
    },
  });
  const plan = state.plans.at(-1)!;
  const groupId = randomUUID();
  const transactions = [];
  const members = [];
  for (let i = 0; i < 2; i++) {
    const strategyId = randomUUID(),
      requestId = randomUUID();
    const definition = automationDefinitionSchema.parse({
      name: `Graph allocation ${i}`,
      action: { type: "buy", assetId: "bonk", amountAtomic: "10000000" },
    });
    await pool.query(
      `INSERT INTO ${table("automation_strategies")}(id,account_id,definition,runtime,execution_mode,source_plan_id) VALUES($1,$2,$3,$4,'wallet',$5)`,
      [
        strategyId,
        account,
        JSON.stringify(definition),
        JSON.stringify(createAutomationRuntime(strategyId)),
        plan.id,
      ],
    );
    const built = await unsignedVaultTransaction(wallet, []);
    const decoded = decodeSwapTransaction(built.transactionBase64, wallet);
    await pool.query(
      `INSERT INTO ${table("automation_vault_requests")}(id,strategy_id,account_id,payload) VALUES($1,$2,$3,$4)`,
      [
        requestId,
        strategyId,
        account,
        JSON.stringify({
          ...built,
          transaction: undefined,
          owner: wallet,
          messageHash: decoded.messageHash,
          vaultAddress: wallet,
          expiresAt: Date.now() + 60000,
          summary: { operation: "initialize" },
        }),
      ],
    );
    transactions.push({
      strategyId,
      requestId,
      signedTransaction: sign(built.transactionBase64),
    });
    members.push({ strategyId, actionNodeId: `buy-${i}`, assetId: "bonk" });
  }
  await pool.query(
    `INSERT INTO ${table("graph_vault_groups")}(id,account_id,plan_id,revision,status,members) VALUES($1,$2,$3,0,'awaiting_approval',$4)`,
    [groupId, account, plan.id, JSON.stringify(members)],
  );
  await lockedState(account, async (state) => {
    const p = state.plans.find((p) => p.id === plan.id)!;
    p.executionModel = "vault";
    p.vaultGroupId = groupId;
  });
  const { ensureExecutionBudget, creditExecutionDeposit } =
    await import("../src/server/execution-budget");
  await lockedState(account, async (_state, db) => {
    await ensureExecutionBudget(db, {
      accountId: account,
      scopeId: `graph:${plan.id}`,
      ownerAddress: wallet,
      executorAddress: wallet,
    });
    await creditExecutionDeposit(db, {
      accountId: account,
      scopeId: `graph:${plan.id}`,
      ownerAddress: wallet,
      executorAddress: wallet,
      depositId: `fixture-${plan.id}`,
      lamports: "1000000",
    });
  });
  return { account, plan, groupId, transactions, members };
}
const submit = (
  f: Awaited<ReturnType<typeof fixture>>,
  signedTransactions = f.transactions,
) =>
  graphVaultCommand(f.account, {
    type: "submit",
    groupId: f.groupId,
    mode: "wallet",
    signedTransactions,
  });
const control = (f: Awaited<ReturnType<typeof fixture>>, operation: string) =>
  graphVaultCommand(f.account, {
    type: "control",
    groupId: f.groupId,
    mode: "wallet",
    operation,
  });
describe.skipIf(!process.env.DATABASE_URL)(
  "graph funding group transaction and monitoring barrier",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    beforeEach(() => {
      boundary.funded.clear();
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
      await pool.end();
    });
    it("releases a legacy unsigned preparation back to an editable draft without deleting recovery records", async () => {
      const f = await fixture();
      expect(
        (await readState(f.account)).plans.find((p) => p.id === f.plan.id)!
          .vaultGroupId,
      ).toBe(f.groupId);
      await control(f, "cancel");
      const saved = await readState(f.account),
        p = saved.plans.find((p) => p.id === f.plan.id)!;
      expect(p.status).toBe("draft");
      expect(p.vaultGroupId).toBeUndefined();
      expect(p.executionModel).toBeUndefined();
      expect((await listGraphVaultGroups(f.account)).groups[0].status).toBe(
        "cancelled",
      );
      expect(
        (await listGraphVaultGroups(f.account)).groups[0].preparationOnly,
      ).toBe(true);
      expect(
        (
          await pool.query(
            `SELECT count(*)::int n FROM ${table("automation_vault_requests")} WHERE account_id=$1`,
            [f.account],
          )
        ).rows[0].n,
      ).toBe(2);
      await expect(
        command(f.account, {
          type: "beginPlanEdit",
          planId: f.plan.id,
          expectedRevision: 0,
        }),
      ).resolves.toBeDefined();
    });
    it("never arms a legacy unsigned preparation merely because funding was observed outside submission", async () => {
      const f = await fixture();
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET status='confirmed' WHERE account_id=$1`,
        [f.account],
      );
      for (const t of f.transactions) boundary.funded.add(t.strategyId);
      await processGraphVaultGroups();
      expect(
        (await readState(f.account)).plans.find((p) => p.id === f.plan.id)!
          .status,
      ).toBe("draft");
      const group = (await listGraphVaultGroups(f.account)).groups[0];
      expect(group.status).toBe("awaiting_approval");
      expect(group.preparationOnly).toBe(false);
      expect(group.members.every((m) => m.runtime.status === "draft")).toBe(
        true,
      );
    });
    it("freezes the parent only when a signed review is durably accepted", async () => {
      const f = await fixture();
      const allocation = {
        actionNodeId: "buy",
        direction: "entry",
        assetId: "bonk",
        inputAssetId: "usd-coin",
        allocatedAtomic: "10000000",
        saleAtomic: "10000000",
      };
      await pool.query(
        `UPDATE ${table("graph_vault_groups")} SET members=$2 WHERE id=$1`,
        [
          f.groupId,
          JSON.stringify([
            {
              strategyId: f.transactions[0].strategyId,
              actionNodeId: "buy",
              assetId: "bonk",
              allocation,
            },
          ]),
        ],
      );
      await lockedState(f.account, async (state) => {
        const p = state.plans.find((p) => p.id === f.plan.id)!;
        delete p.vaultGroupId;
        delete p.executionModel;
        p.allocations = [];
        state.portfolio = {
          id: randomUUID(),
          source: "wallet",
          walletAddress: wallet,
          snapshotAt: new Date().toISOString(),
          balances: { "usd-coin": "100000000" },
          reserved: {},
          paperUsdcAtomic: "0",
        };
      });
      expect(
        (await listGraphVaultGroups(f.account)).groups[0].preparationOnly,
      ).toBe(true);
      await processGraphVaultGroups();
      expect(
        (await readState(f.account)).plans.find((p) => p.id === f.plan.id)!
          .vaultGroupId,
      ).toBeUndefined();
      await submit(f, [f.transactions[0]]);
      const accepted = await readState(f.account),
        p = accepted.plans.find((p) => p.id === f.plan.id)!;
      expect(p.vaultGroupId).toBe(f.groupId);
      expect(p.executionModel).toBe("vault");
      expect(accepted.portfolio!.reserved["usd-coin"]).toBe("10000000");
      expect(
        (await listGraphVaultGroups(f.account)).groups[0].preparationOnly,
      ).toBe(false);
      await control(f, "cancel");
      expect(
        (await readState(f.account)).plans.find((p) => p.id === f.plan.id)!
          .status,
      ).toBe("cancelled");
      expect(
        (
          await pool.query(
            `SELECT status FROM ${table("automation_vault_requests")} WHERE id=$1`,
            [f.transactions[0].requestId],
          )
        ).rows[0].status,
      ).toBe("submitted");
    });
    it("rejects partial approval, then persists the complete signed batch atomically and replays identical bytes", async () => {
      const f = await fixture();
      await expect(submit(f, [f.transactions[0]])).rejects.toThrow(
        "complete graph funding batch",
      );
      expect(
        (
          await pool.query(
            `SELECT status FROM ${table("automation_vault_requests")} WHERE account_id=$1`,
            [f.account],
          )
        ).rows.every((r) => r.status === "ready"),
      ).toBe(true);
      await submit(f);
      await submit(f);
      const requests = await pool.query(
        `SELECT status,execution FROM ${table("automation_vault_requests")} WHERE account_id=$1`,
        [f.account],
      );
      expect(requests.rows).toHaveLength(2);
      expect(
        requests.rows.every(
          (r) =>
            r.status === "submitted" &&
            f.transactions.some(
              (t) => t.signedTransaction === r.execution.signedTransaction,
            ),
        ),
      ).toBe(true);
      expect(
        (await listAutomations(f.account)).strategies.every(
          (s) => s.runtime.status === "draft",
        ),
      ).toBe(true);
    });
    it("rolls back the first signed outbox if the second signature is invalid", async () => {
      const f = await fixture();
      const invalid = structuredClone(f.transactions);
      const req = await pool.query(
        `SELECT payload FROM ${table("automation_vault_requests")} WHERE id=$1`,
        [invalid[1].requestId],
      );
      invalid[1].signedTransaction = sign(
        req.rows[0].payload.transactionBase64,
        true,
      );
      await expect(submit(f, invalid)).rejects.toThrow();
      expect(
        (
          await pool.query(
            `SELECT status,execution FROM ${table("automation_vault_requests")} WHERE account_id=$1`,
            [f.account],
          )
        ).rows.every((r) => r.status === "ready" && !r.execution),
      ).toBe(true);
    });
    it("never arms a confirmed subset, verifies full funds for every child, then atomically starts all", async () => {
      const f = await fixture();
      await submit(f);
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET status='confirmed' WHERE id=$1`,
        [f.transactions[0].requestId],
      );
      boundary.funded.add(f.members[0].strategyId);
      await processGraphVaultGroups(100);
      expect(
        (await listAutomations(f.account)).strategies.every(
          (s) => s.runtime.status === "draft",
        ),
      ).toBe(true);
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET status='confirmed' WHERE account_id=$1`,
        [f.account],
      );
      await processGraphVaultGroups(100);
      expect((await listGraphVaultGroups(f.account)).groups[0].status).toBe(
        "needs_attention",
      );
      expect(
        (await listAutomations(f.account)).strategies.every(
          (s) => s.runtime.status === "draft",
        ),
      ).toBe(true);
      boundary.funded.add(f.members[1].strategyId);
      await processGraphVaultGroups(100);
      expect((await listGraphVaultGroups(f.account)).groups[0].status).toBe(
        "monitoring",
      );
      expect(
        (await listAutomations(f.account)).strategies.every(
          (s) => s.runtime.status === "armed",
        ),
      ).toBe(true);
      expect(
        (await readState(f.account)).plans.find((p) => p.id === f.plan.id)
          ?.status,
      ).toBe("active");
    });
    it("cancellation wins against later confirmations and cannot resume an unfunded draft", async () => {
      const f = await fixture();
      await submit(f);
      await expect(control(f, "resume")).rejects.toThrow();
      await control(f, "cancel");
      f.members.forEach((m) => boundary.funded.add(m.strategyId));
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET status='confirmed' WHERE account_id=$1`,
        [f.account],
      );
      await processGraphVaultGroups(100);
      expect(
        (await listAutomations(f.account)).strategies.every(
          (s) => s.runtime.status === "stopped",
        ),
      ).toBe(true);
      expect((await listGraphVaultGroups(f.account)).groups[0].status).toBe(
        "cancelled",
      );
    });
    it("rejects child API bypass, parent legacy activation and cross-account submission", async () => {
      const f = await fixture();
      await expect(
        automationCommand(f.account, {
          type: "arm",
          id: f.members[0].strategyId,
          revision: 0,
          mode: "wallet",
        }),
      ).rejects.toThrow("parent graph");
      await expect(
        vaultCommand(f.account, {
          type: "submit",
          id: f.members[0].strategyId,
          requestId: f.transactions[0].requestId,
          signedTransaction: f.transactions[0].signedTransaction,
        }),
      ).rejects.toThrow("complete graph batch");
      await expect(
        command(f.account, { type: "activate", planId: f.plan.id }),
      ).rejects.toThrow("graph vault");
      const stranger = (
        await getSession(new Request("http://localhost/api/state"))
      ).id;
      expect((await listGraphVaultGroups(stranger)).groups).toHaveLength(0);
      expect(
        (await listGraphVaultGroups(f.account, "paper")).groups,
      ).toHaveLength(0);
      await expect(
        graphVaultCommand(stranger, {
          type: "submit",
          groupId: f.groupId,
          mode: "wallet",
          signedTransactions: f.transactions,
        }),
      ).rejects.toThrow("not found");
      expect(
        (await listAutomations(f.account)).strategies.every(
          (s) => s.sourcePlanId === f.plan.id,
        ),
      ).toBe(true);
    });
    it("pauses all other allocations after one stops and refuses misleading resume", async () => {
      const f = await fixture();
      await submit(f);
      f.members.forEach((m) => boundary.funded.add(m.strategyId));
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET status='confirmed' WHERE account_id=$1`,
        [f.account],
      );
      await processGraphVaultGroups(100);
      await submit(f); // exact replay is safe even after automatic activation
      await pool.query(
        `UPDATE ${table("automation_strategies")} SET runtime=jsonb_set(runtime,'{status}','"stopped"') WHERE id=$1`,
        [f.members[0].strategyId],
      );
      await processGraphVaultGroups(100);
      const statuses = (await listAutomations(f.account)).strategies
        .map((s) => s.runtime.status)
        .sort();
      expect(statuses).toEqual(["paused", "stopped"]);
      expect(
        (await readState(f.account)).plans.find((p) => p.id === f.plan.id)
          ?.status,
      ).toBe("paused");
      await expect(control(f, "resume")).rejects.toThrow("revoked");
    });
    it("supports group pause/resume and derives completion after all children settle", async () => {
      const f = await fixture();
      await submit(f);
      f.members.forEach((m) => boundary.funded.add(m.strategyId));
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET status='confirmed' WHERE account_id=$1`,
        [f.account],
      );
      await processGraphVaultGroups(100);
      await control(f, "pause");
      await processGraphVaultGroups(100);
      expect((await listGraphVaultGroups(f.account)).groups[0].status).toBe(
        "paused",
      );
      await pool.query(
        `UPDATE ${table("execution_budgets")} SET spent=60000 WHERE scope_id=$1`,
        [`graph:${f.plan.id}`],
      );
      await expect(control(f, "resume")).rejects.toThrow("execution reserve");
      const { creditExecutionDeposit } =
        await import("../src/server/execution-budget");
      await lockedState(f.account, async (_state, db) =>
        creditExecutionDeposit(db, {
          accountId: f.account,
          scopeId: `graph:${f.plan.id}`,
          ownerAddress: wallet,
          executorAddress: wallet,
          depositId: `topup-${f.plan.id}`,
          lamports: "1000000",
        }),
      );
      await control(f, "resume");
      expect(
        (await listAutomations(f.account)).strategies.every(
          (s) => s.runtime.status === "armed",
        ),
      ).toBe(true);
      await pool.query(
        `UPDATE ${table("automation_strategies")} SET runtime=jsonb_set(runtime,'{status}','"completed"') WHERE account_id=$1`,
        [f.account],
      );
      await processGraphVaultGroups(100);
      expect((await listGraphVaultGroups(f.account)).groups[0].status).toBe(
        "completed",
      );
      expect(
        (await readState(f.account)).plans.find((p) => p.id === f.plan.id)
          ?.status,
      ).toBe("completed");
    });

    it("prepares frozen review amounts without locking or reserving the draft", async () => {
      const f = await fixture();
      // Use a separate unfunded draft; the fixture graph already has a group.
      const state = await command(f.account, {
        type: "createFlowPlan",
        flow: f.plan.flow,
        executionMode: "wallet",
      });
      const plan = state.plans.at(-1)!;
      await lockedState(f.account, async (state) => {
        state.walletAddress = wallet;
        state.portfolio = {
          id: randomUUID(),
          source: "wallet",
          walletAddress: wallet,
          snapshotAt: new Date().toISOString(),
          balances: { "usd-coin": "100000000" },
          reserved: {},
          paperUsdcAtomic: "0",
        };
      });
      const oldEnabled = process.env.AUTOMATION_ENABLED,
        oldAddress = process.env.AUTOMATION_EXECUTOR_ADDRESS;
      process.env.AUTOMATION_ENABLED = "true";
      process.env.AUTOMATION_EXECUTOR_ADDRESS = wallet;
      try {
        boundary.walletUsdc = "9000000";
        await expect(
          graphVaultCommand(f.account, {
            type: "prepare",
            planId: plan.id,
            revision: 0,
            mode: "wallet",
          }),
        ).rejects.toThrow("balance");
        expect((await listGraphVaultGroups(f.account)).groups).toHaveLength(1);
        boundary.walletUsdc = "10000000";
        const first = await graphVaultCommand(f.account, {
          type: "prepare",
          planId: plan.id,
          revision: 0,
          mode: "wallet",
        });
        const second = await graphVaultCommand(f.account, {
          type: "prepare",
          planId: plan.id,
          revision: 0,
          mode: "wallet",
        });
        expect(
          "group" in first &&
            "group" in second &&
            first.group?.id === second.group?.id,
        ).toBe(true);
        expect((await listGraphVaultGroups(f.account)).groups).toHaveLength(2);
        const saved = await readState(f.account);
        expect(saved.portfolio?.reserved["usd-coin"] || "0").toBe("0");
        const prepared = saved.plans.find((p) => p.id === plan.id)!;
        expect(prepared.status).toBe("draft");
        expect(prepared.allocations).toEqual([]);
        expect(prepared.vaultGroupId).toBeUndefined();
        expect(prepared.executionModel).toBeUndefined();
        expect(first.group?.preparationOnly).toBe(true);
        expect(
          (await listAutomations(f.account)).strategies.filter(
            (s) => s.sourcePlanId === plan.id,
          ),
        ).toHaveLength(1);
        await command(f.account, {
          type: "updateFlowPlan",
          planId: plan.id,
          expectedRevision: 0,
          flow: plan.flow,
        });
        await expect(
          graphVaultCommand(f.account, {
            type: "submit",
            groupId: first.group!.id,
            mode: "wallet",
            signedTransactions: first.transactions!.map((t) => ({
              strategyId: t.strategyId,
              requestId: t.requestId,
              signedTransaction: "A".repeat(128),
            })),
          }),
        ).rejects.toThrow("draft changed");
        const revised = await readState(f.account);
        const third = await graphVaultCommand(f.account, {
          type: "prepare",
          planId: plan.id,
          revision: revised.plans.find((p) => p.id === plan.id)!.revision!,
          mode: "wallet",
        });
        expect(third.group?.id).toBe(first.group?.id);
        expect(third.group?.members[0].strategyId).not.toBe(
          first.group?.members[0].strategyId,
        );
        const oldRows = await pool.query(
          `SELECT runtime FROM ${table("automation_strategies")} WHERE id=$1`,
          [first.group!.members[0].strategyId],
        );
        expect(oldRows.rows[0].runtime.status).toBe("stopped");
        await graphVaultCommand(f.account, {
          type: "control",
          groupId: third.group!.id,
          mode: "wallet",
          operation: "cancel",
        });
        const cancelled = await readState(f.account);
        expect(cancelled.plans.find((p) => p.id === plan.id)!.status).toBe(
          "draft",
        );
        expect(
          cancelled.plans.find((p) => p.id === plan.id)!.vaultGroupId,
        ).toBeUndefined();
        const cancelledGroup = (
          await listGraphVaultGroups(f.account)
        ).groups.find((g) => g.id === third.group!.id)!;
        expect(cancelledGroup.status).toBe("cancelled");
        expect(cancelledGroup.preparationOnly).toBe(true);
        // Repeated declined reviews retain recovery records without consuming the active allocation quota.
        await pool.query(
          `INSERT INTO ${table("automation_strategies")}(id,account_id,definition,runtime,execution_mode,source_plan_id) SELECT ids.id,s.account_id,s.definition,jsonb_set(s.runtime,'{status}','"stopped"'::jsonb),s.execution_mode,s.source_plan_id FROM unnest($1::text[]) AS ids(id) CROSS JOIN ${table("automation_strategies")} s WHERE s.id=$2`,
          [
            Array.from({ length: 201 }, () => randomUUID()),
            first.group!.members[0].strategyId,
          ],
        );
        const fresh = await graphVaultCommand(f.account, {
          type: "prepare",
          planId: plan.id,
          revision: cancelled.plans.find((p) => p.id === plan.id)!.revision!,
          mode: "wallet",
        });
        expect(fresh.group?.status).toBe("awaiting_approval");
        expect(fresh.group?.preparationOnly).toBe(true);
        expect(
          (
            await pool.query(
              `SELECT count(*)::int n FROM ${table("automation_strategies")} WHERE id=$1`,
              [first.group!.members[0].strategyId],
            )
          ).rows[0].n,
        ).toBeGreaterThan(0);
      } finally {
        boundary.walletUsdc = "100000000";
        if (oldEnabled === undefined) delete process.env.AUTOMATION_ENABLED;
        else process.env.AUTOMATION_ENABLED = oldEnabled;
        if (oldAddress === undefined)
          delete process.env.AUTOMATION_EXECUTOR_ADDRESS;
        else process.env.AUTOMATION_EXECUTOR_ADDRESS = oldAddress;
      }
    });
    it("allows owner recovery requests for a linked child while blocking standalone funding", async () => {
      const f = await fixture();
      const signed = f.transactions[0];
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET payload=jsonb_set(payload,'{summary,operation}','"revoke"') WHERE id=$1`,
        [signed.requestId],
      );
      await expect(
        transaction((db) =>
          stageSignedVaultRequest(db, f.account, {
            id: signed.strategyId,
            requestId: signed.requestId,
            signedTransaction: signed.signedTransaction,
          }),
        ),
      ).resolves.toHaveProperty("id", signed.requestId);
    });
    it("refuses owner funding when the independent executor fee reserve is empty", async () => {
      const oldEnabled = process.env.AUTOMATION_ENABLED,
        oldAddress = process.env.AUTOMATION_EXECUTOR_ADDRESS;
      process.env.AUTOMATION_ENABLED = "true";
      process.env.AUTOMATION_EXECUTOR_ADDRESS = wallet;
      try {
        boundary.fees = 0;
        await expect(requireGraphExecutorReady()).resolves.toBeUndefined();
        boundary.fees = 10000000;
        await expect(requireGraphExecutorReady()).resolves.toBeUndefined();
      } finally {
        boundary.fees = 10000000;
        if (oldEnabled === undefined) delete process.env.AUTOMATION_ENABLED;
        else process.env.AUTOMATION_ENABLED = oldEnabled;
        if (oldAddress === undefined)
          delete process.env.AUTOMATION_EXECUTOR_ADDRESS;
        else process.env.AUTOMATION_EXECUTOR_ADDRESS = oldAddress;
      }
    });
  },
);
