import "dotenv/config";
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { address } from "@solana/kit";
const boundary = vi.hoisted(() => ({
  chain: null as unknown,
  simulationError: null as unknown,
}));
vi.mock("../src/server/wallet", async (original) => ({
  ...(await original<typeof import("../src/server/wallet")>()),
  solanaRpc: vi.fn(async (method: string) => {
    if (method === "getGenesisHash")
      return "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
    if (method === "getLatestBlockhash")
      return {
        value: {
          blockhash: bs58.encode(new Uint8Array(32).fill(42)),
          lastValidBlockHeight: 1000,
        },
      };
    if (method === "getFeeForMessage") return { value: 5000 };
    if (method === "simulateTransaction")
      return { value: { err: boundary.simulationError } };
    if (method === "getTransaction") return boundary.chain;
    if (method === "getBlockHeight") return 999;
    if (method === "sendTransaction") return "";
    if (method === "getGenesisHash") return "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
    if (method === "getBalance") return { value: 1000000000 };
    if (method === "getMinimumBalanceForRentExemption") return 890880;
    throw new Error(method);
  }),
}));
const keys = nacl.sign.keyPair();
const ownerKeys = nacl.sign.keyPair();
vi.mock("../src/server/vault-transport", async (original) => ({
  ...(await original<typeof import("../src/server/vault-transport")>()),
  executorAddress: async () => address(bs58.encode(keys.publicKey)),
  executorKeypair: async () => ({
    ...keys,
    address: address(bs58.encode(keys.publicKey)),
  }),
}));
process.env.DB_SCHEMA = `execution_budget_security_${process.pid}`;
const { pool, migrate, table, transaction } = await import("../src/server/db");
const { getSession } = await import("../src/server/session");
const {
  ensureExecutionBudget,
  creditExecutionDeposit,
  reserveExecutionFee,
  bindExecutionFeeSignature,
  settleExecutionFee,
  listExecutionBudgets,
} = await import("../src/server/execution-budget");
let owner: string;
const identity = {
  ownerAddress: bs58.encode(ownerKeys.publicKey),
  executorAddress: bs58.encode(keys.publicKey),
};
beforeAll(async () => {
  await migrate();
  owner = (await getSession(new Request("http://localhost/api/state"))).id;
});
afterAll(async () => {
  await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
  await pool.end();
});
async function fund(scopeId: string, lamports = "1000000") {
  await transaction(async (db) => {
    await ensureExecutionBudget(db, { accountId: owner, scopeId, ...identity });
    await creditExecutionDeposit(db, {
      accountId: owner,
      scopeId,
      ...identity,
      depositId: randomUUID(),
      lamports,
    });
  });
}

const { lockedState } = await import("../src/server/session");
const { executionBudgetCommand } =
  await import("../src/server/execution-budget-api");
async function fixture() {
  const id = randomUUID(),
    scopeId = `graph:${id}`;
  await fund(scopeId);
  await lockedState(owner, async (state) => {
    state.walletAddress = identity.ownerAddress;
    state.plans.push({
      id,
      name: "Refund isolation",
      signalId: "solana",
      operator: "gte",
      threshold: "50",
      sellBps: 10000,
      basketId: "x",
      basketVersion: 1,
      status: "completed",
      executionMode: "wallet",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      allocations: [],
    });
  });
  return scopeId;
}
async function quote(scopeId: string) {
  const r = await executionBudgetCommand(owner, {
    type: "prepare",
    scopeId,
    operation: "refund",
  });
  if (!("requestId" in r)) throw Error("missing review");
  return r;
}
describe("independent execution budget API isolation", () => {
  it("rejects another authenticated account reading or submitting an owner's refund", async () => {
    const scopeId = await fixture(),
      review = await quote(scopeId);
    const stranger = (
      await getSession(new Request("http://localhost/api/state"))
    ).id;
    await lockedState(stranger, async (state) => {
      state.walletAddress = bs58.encode(nacl.sign.keyPair().publicKey);
    });
    await expect(
      executionBudgetCommand(stranger, {
        type: "prepare",
        scopeId,
        operation: "refund",
      }),
    ).rejects.toThrow("not found");
    await expect(
      executionBudgetCommand(stranger, {
        type: "refund",
        requestId: review.requestId,
      }),
    ).rejects.toThrow("not found");
  });
  it("serializes simultaneous identical refund confirmations into one unsigned authorization", async () => {
    const scopeId = await fixture(),
      review = await quote(scopeId);
    await Promise.all(
      [0, 1].map(() =>
        executionBudgetCommand(owner, {
          type: "refund",
          requestId: review.requestId,
        }),
      ),
    );
    const q = await pool.query(
      `SELECT * FROM ${table("execution_budget_requests")} WHERE scope_id=$1 AND status='authorized' AND signed_transaction IS NULL`,
      [scopeId],
    );
    expect(q.rowCount).toBe(1);
    expect(q.rows[0].status).toBe("authorized");
    expect(
      (await listExecutionBudgets(owner)).budgets.find(
        (b) => b.scopeId === scopeId,
      )?.reservedLamports,
    ).toBe("1000000");
  });
  it("rejects a second reviewed refund once the first quote has committed its reservation", async () => {
    const scopeId = await fixture(),
      a = await quote(scopeId),
      b = await quote(scopeId);
    await executionBudgetCommand(owner, {
      type: "refund",
      requestId: a.requestId,
    });
    await expect(
      executionBudgetCommand(owner, { type: "refund", requestId: b.requestId }),
    ).rejects.toThrow();
    const q = await pool.query(
      `SELECT count(*)::int n FROM ${table("execution_budget_requests")} WHERE scope_id=$1 AND status='authorized' AND signed_transaction IS NULL`,
      [scopeId],
    );
    expect(q.rows[0].n).toBe(1);
  });
  it("rolls back both refund principal and fee reservations when unsigned simulation fails", async () => {
    const scopeId = await fixture(),
      r = await quote(scopeId);
    boundary.simulationError = { InsufficientFundsForRent: true };
    try {
      await expect(
        executionBudgetCommand(owner, {
          type: "refund",
          requestId: r.requestId,
        }),
      ).rejects.toThrow("simulate");
    } finally {
      boundary.simulationError = null;
    }
    const b = (await listExecutionBudgets(owner)).budgets.find(
      (b) => b.scopeId === scopeId,
    )!;
    expect(b.availableLamports).toBe("1000000");
    expect(b.reservedLamports).toBe("0");
    expect(b.spentLamports).toBe("0");
    const q = await pool.query(
      `SELECT signed_transaction FROM ${table("execution_budget_requests")} WHERE id=$1`,
      [r.requestId],
    );
    expect(q.rows[0].signed_transaction).toBeNull();
  });
  it("rechecks that the plan is stopped when a prepared refund is confirmed", async () => {
    const scopeId = await fixture(),
      r = await quote(scopeId);
    await lockedState(owner, async (state) => {
      state.plans.find((p) => p.id === scopeId.slice(6))!.status = "active";
    });
    await expect(
      executionBudgetCommand(owner, { type: "refund", requestId: r.requestId }),
    ).rejects.toThrow("Stop");
    expect(
      (await listExecutionBudgets(owner)).budgets.find(
        (b) => b.scopeId === scopeId,
      )?.availableLamports,
    ).toBe("1000000");
  });
  it("holds refund eligibility when a signed trade fee is unresolved", async () => {
    const scopeId = await fixture(),
      reservationId = randomUUID();
    await transaction(async (db) => {
      await reserveExecutionFee(db, {
        accountId: owner,
        scopeId,
        reservationId,
        maxFeeLamports: "5000",
      });
      await bindExecutionFeeSignature(
        db,
        reservationId,
        "unresolved-" + reservationId,
      );
    });
    await expect(quote(scopeId)).rejects.toThrow("reconcile");
    expect(
      (await listExecutionBudgets(owner)).budgets.find(
        (b) => b.scopeId === scopeId,
      )?.reservedLamports,
    ).toBe("5000");
  });
  it("never over-reserves a small plan across competing attempts", async () => {
    const scopeId = randomUUID();
    await fund(scopeId, "950880");
    const attempts = await Promise.allSettled(
      [0, 1].map(() =>
        transaction((db) =>
          reserveExecutionFee(db, {
            accountId: owner,
            scopeId,
            reservationId: randomUUID(),
            maxFeeLamports: "8000",
          }),
        ),
      ),
    );
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const b = (await listExecutionBudgets(owner)).budgets.find(
      (b) => b.scopeId === scopeId,
    )!;
    expect(b.availableLamports).toBe("942880");
    expect(b.spendableLamports).toBe("2000");
    expect(b.reservedLamports).toBe("8000");
  });
});
