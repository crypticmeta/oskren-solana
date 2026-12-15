import "dotenv/config";
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { address } from "@solana/kit";
const boundary = vi.hoisted(() => ({
  chain: null as unknown,
  balance: 1000000000,
  simulationError: null as unknown,
  workerAvailable: true,
  height: 999,
  admissions: [] as boolean[],
}));
vi.mock("../src/server/wallet", async (original) => ({
  ...(await original<typeof import("../src/server/wallet")>()),
  solanaRpc: vi.fn(async (method: string, params?: unknown[]) => {
    if (method === "getGenesisHash")
      return "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
    if (method === "getLatestBlockhash")
      return {
        value: {
          blockhash: bs58.encode(new Uint8Array(32).fill(42)),
          lastValidBlockHeight: 1000,
        },
      };
    if (method === "getBalance") return { value: boundary.balance };
    if (method === "getMinimumBalanceForRentExemption") return 890880;
    if (method === "getFeeForMessage") return { value: 5000 };
    if (method === "simulateTransaction")
      return { value: { err: boundary.simulationError } };
    if (method === "getTransaction") return boundary.chain;
    if (method === "getBlockHeight") return boundary.height;
    if (method === "sendTransaction") {
      const saved = await pool.query(
        `SELECT broadcast_admitted,status FROM ${table("execution_budget_requests")} WHERE signed_transaction=$1`,
        [params?.[0]],
      );
      boundary.admissions.push(
        saved.rows[0]?.broadcast_admitted === true &&
          saved.rows[0]?.status === "outcome_unknown",
      );
      return "";
    }
    throw new Error(method);
  }),
}));
const keys = nacl.sign.keyPair();
const ownerKeys = nacl.sign.keyPair();
vi.mock("../src/server/vault-transport", async (original) => ({
  ...(await original<typeof import("../src/server/vault-transport")>()),
  executorAddress: async () => address(bs58.encode(keys.publicKey)),
  executorKeypair: async () => {
    if (!boundary.workerAvailable) throw Error("web has no executor key");
    return { ...keys, address: address(bs58.encode(keys.publicKey)) };
  },
}));
process.env.DB_SCHEMA = `execution_budget_test_${process.pid}`;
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
describe("prepaid execution liability accounting", () => {
  it("credits a verified signature once and refuses cross-plan reuse", async () => {
    const a = randomUUID(),
      b = randomUUID(),
      depositId = randomUUID();
    await transaction(async (db) => {
      await ensureExecutionBudget(db, {
        accountId: owner,
        scopeId: a,
        ...identity,
      });
      await ensureExecutionBudget(db, {
        accountId: owner,
        scopeId: b,
        ...identity,
      });
      for (let i = 0; i < 2; i++)
        await creditExecutionDeposit(db, {
          accountId: owner,
          scopeId: a,
          ...identity,
          depositId,
          lamports: "1000000",
        });
    });
    await expect(
      transaction((db) =>
        creditExecutionDeposit(db, {
          accountId: owner,
          scopeId: b,
          ...identity,
          depositId,
          lamports: "1000000",
        }),
      ),
    ).rejects.toThrow("assigned");
    const r = await listExecutionBudgets(owner);
    expect(r.budgets.find((x) => x.scopeId === a)?.availableLamports).toBe(
      "1000000",
    );
  });
  it("keeps uncertain attempt fees locked and bills landed failed attempts exactly once", async () => {
    const scopeId = randomUUID(),
      reservationId = randomUUID();
    await fund(scopeId);
    await transaction(async (db) => {
      await reserveExecutionFee(db, {
        accountId: owner,
        scopeId,
        reservationId,
        maxFeeLamports: "10000",
      });
      await bindExecutionFeeSignature(
        db,
        reservationId,
        "sig-" + reservationId,
      );
    });
    expect(
      (await listExecutionBudgets(owner)).budgets.find(
        (x) => x.scopeId === scopeId,
      )?.reservedLamports,
    ).toBe("10000");
    for (let i = 0; i < 2; i++)
      await transaction((db) =>
        settleExecutionFee(db, {
          reservationId,
          signature: "sig-" + reservationId,
          actualFeeLamports: "5000",
          evidence: { error: "failed instruction" },
        }),
      );
    const b = (await listExecutionBudgets(owner)).budgets.find(
      (x) => x.scopeId === scopeId,
    )!;
    expect(b.spentLamports).toBe("5000");
    expect(b.availableLamports).toBe("995000");
    expect(b.reservedLamports).toBe("0");
  });
  it("never spends another scope and rolls back attempted overdrafts", async () => {
    const scopeId = randomUUID();
    await fund(scopeId, "5000");
    await expect(
      transaction((db) =>
        reserveExecutionFee(db, {
          accountId: owner,
          scopeId,
          reservationId: randomUUID(),
          maxFeeLamports: "10000",
        }),
      ),
    ).rejects.toThrow("execution reserve");
    await expect(
      transaction((db) =>
        ensureExecutionBudget(db, {
          accountId: owner,
          scopeId,
          ...identity,
          ownerAddress: identity.executorAddress,
        }),
      ),
    ).rejects.toThrow("identity");
    const b = (await listExecutionBudgets(owner)).budgets.find(
      (x) => x.scopeId === scopeId,
    )!;
    expect(b.availableLamports).toBe("5000");
  });
});

const {
  executionBudgetCommand,
  executionBudgetState,
  processExecutionBudgetRequests,
} = await import("../src/server/execution-budget-api");
const { lockedState } = await import("../src/server/session");
async function refundFixture() {
  const id = randomUUID(),
    scopeId = "graph:" + id;
  await fund(scopeId);
  await lockedState(owner, async (state) => {
    state.walletAddress = identity.ownerAddress;
    state.plans.push({
      id,
      name: "Refund test",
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
describe("durable owner execution reserve refunds", () => {
  it("persists signed refund before dispatch and returns only principal net of network fee", async () => {
    const scopeId = await refundFixture();
    const review = await executionBudgetCommand(owner, {
      type: "prepare",
      scopeId,
      operation: "refund",
    });
    if (!("requestId" in review)) throw Error("missingreview");
    expect(review.amountLamports).toBe("995000");
    boundary.workerAvailable = false;
    await executionBudgetCommand(owner, {
      type: "refund",
      requestId: review.requestId,
    });
    const authorized = await pool.query(
      `SELECT status,signature,signed_transaction FROM ${table("execution_budget_requests")} WHERE id=$1`,
      [review.requestId],
    );
    expect(authorized.rows[0]).toMatchObject({
      status: "authorized",
      signature: null,
      signed_transaction: null,
    });
    boundary.workerAvailable = true;
    await processExecutionBudgetRequests();
    const q = await pool.query(
      `SELECT * FROM ${table("execution_budget_requests")} WHERE id=$1`,
      [review.requestId],
    );
    expect(q.rows[0].status).toBe("submitted");
    expect(q.rows[0].signed_transaction).toBeTruthy();
    const publicState = await executionBudgetState(owner);
    expect(
      publicState.requests.find((r) => r.requestId === review.requestId)
        ?.signature,
    ).toBeUndefined();
    expect(JSON.stringify(publicState)).not.toContain(
      q.rows[0].signed_transaction,
    );

    boundary.chain = {
      transaction: [q.rows[0].signed_transaction, "base64"],
      meta: { err: null, fee: 5000 },
      slot: 1,
    };
    await processExecutionBudgetRequests();
    await processExecutionBudgetRequests();
    const b = (await listExecutionBudgets(owner)).budgets.find(
      (x) => x.scopeId === scopeId,
    )!;
    expect(b.refundedLamports).toBe("995000");
    expect(b.spentLamports).toBe("5000");
    expect(b.availableLamports).toBe("0");
  });
  it("charges a landed failed refund fee and restores its untransferred principal", async () => {
    const scopeId = await refundFixture();
    const review = await executionBudgetCommand(owner, {
      type: "prepare",
      scopeId,
      operation: "refund",
    });
    if (!("requestId" in review)) throw Error("missingreview");
    await executionBudgetCommand(owner, {
      type: "refund",
      requestId: review.requestId,
    });
    await processExecutionBudgetRequests();
    const q = await pool.query(
      `SELECT * FROM ${table("execution_budget_requests")} WHERE id=$1`,
      [review.requestId],
    );
    boundary.chain = {
      transaction: [q.rows[0].signed_transaction, "base64"],
      meta: { err: { InstructionError: [0, "Invalid"] }, fee: 5000 },
      slot: 2,
    };
    await processExecutionBudgetRequests();
    const b = (await listExecutionBudgets(owner)).budgets.find(
      (x) => x.scopeId === scopeId,
    )!;
    expect(b.refundedLamports).toBe("0");
    expect(b.spentLamports).toBe("5000");
    expect(b.availableLamports).toBe("995000");
  });
  it("retains all reserves for an unknown refund and rejects another refund", async () => {
    const scopeId = await refundFixture();
    const review = await executionBudgetCommand(owner, {
      type: "prepare",
      scopeId,
      operation: "refund",
    });
    if (!("requestId" in review)) throw Error("missingreview");
    await executionBudgetCommand(owner, {
      type: "refund",
      requestId: review.requestId,
    });
    await processExecutionBudgetRequests();
    boundary.chain = null;
    await processExecutionBudgetRequests();
    const b = (await listExecutionBudgets(owner)).budgets.find(
      (x) => x.scopeId === scopeId,
    )!;
    expect(b.availableLamports).toBe("0");
    expect(b.reservedLamports).toBe("1000000");
    await expect(
      executionBudgetCommand(owner, {
        type: "prepare",
        scopeId,
        operation: "refund",
      }),
    ).rejects.toThrow("reconciling");
  });
});

describe("per-plan refundable floor and concurrent reservations", () => {
  it("protects each plan refund floor before reserving more trade fees", async () => {
    const scopeId = randomUUID(),
      reservationId = randomUUID();
    await fund(scopeId);
    await transaction(async (db) => {
      await reserveExecutionFee(db, {
        accountId: owner,
        scopeId,
        reservationId,
        maxFeeLamports: "50000",
      });
      await bindExecutionFeeSignature(
        db,
        reservationId,
        "floor-" + reservationId,
      );
      await settleExecutionFee(db, {
        reservationId,
        signature: "floor-" + reservationId,
        actualFeeLamports: "50000",
        evidence: { slot: 1 },
      });
    });
    let b = (await listExecutionBudgets(owner)).budgets.find(
      (x) => x.scopeId === scopeId,
    )!;
    expect(b.availableLamports).toBe("950000");
    expect(b.spendableLamports).toBe("9120");
    expect(b.protectedLamports).toBe("940880");
    await expect(
      transaction((db) =>
        reserveExecutionFee(db, {
          accountId: owner,
          scopeId,
          reservationId: randomUUID(),
          maxFeeLamports: "10000",
        }),
      ),
    ).rejects.toThrow("too low");
    b = (await listExecutionBudgets(owner)).budgets.find(
      (x) => x.scopeId === scopeId,
    )!;
    expect(b.availableLamports).toBe("950000");
  });
  it("serializes competing attempts so they cannot double-reserve the same spendable SOL", async () => {
    const scopeId = randomUUID();
    await fund(scopeId, "950880");
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        transaction((db) =>
          reserveExecutionFee(db, {
            accountId: owner,
            scopeId,
            reservationId: randomUUID(),
            maxFeeLamports: "10000",
          }),
        ),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const b = (await listExecutionBudgets(owner)).budgets.find(
      (x) => x.scopeId === scopeId,
    )!;
    expect(b.reservedLamports).toBe("10000");
    expect(b.spendableLamports).toBe("0");
  });
  it("rolls back fee and payout reservations if node simulation rejects refund rent/balance", async () => {
    const scopeId = await refundFixture();
    const review = await executionBudgetCommand(owner, {
      type: "prepare",
      scopeId,
      operation: "refund",
    });
    if (!("requestId" in review)) throw Error("missingreview");
    boundary.simulationError = "InsufficientFundsForRent";
    try {
      await expect(
        executionBudgetCommand(owner, {
          type: "refund",
          requestId: review.requestId,
        }),
      ).rejects.toThrow("simulate");
    } finally {
      boundary.simulationError = null;
    }
    const b = (await listExecutionBudgets(owner)).budgets.find(
      (x) => x.scopeId === scopeId,
    )!;
    expect(b.reservedLamports).toBe("0");
    expect(b.availableLamports).toBe("1000000");
    const q = await pool.query(
      `SELECT status,signed_transaction FROM ${table("execution_budget_requests")} WHERE id=$1`,
      [review.requestId],
    );
    expect(q.rows[0].status).toBe("ready");
    expect(q.rows[0].signed_transaction).toBeNull();
  });
});

describe("pooled reserves remain refundable without operator float", () => {
  it("protects both plans and refunds them in sequence down to a zero payer balance", async () => {
    await pool.query(`TRUNCATE ${table("execution_budgets")} CASCADE`);
    const a = await refundFixture(),
      b = await refundFixture();
    boundary.balance = 2000000;
    try {
      for (const scopeId of [a, b]) {
        const reservationId = randomUUID();
        await transaction(async (db) => {
          await reserveExecutionFee(db, {
            accountId: owner,
            scopeId,
            reservationId,
            maxFeeLamports: "50000",
          });
          await bindExecutionFeeSignature(
            db,
            reservationId,
            "pooled-" + reservationId,
          );
          await settleExecutionFee(db, {
            reservationId,
            signature: "pooled-" + reservationId,
            actualFeeLamports: "50000",
            evidence: { slot: 1 },
          });
        });
        boundary.balance -= 50000;
      }
      for (const scopeId of [a, b]) {
        const review = await executionBudgetCommand(owner, {
          type: "prepare",
          scopeId,
          operation: "refund",
        });
        if (!("requestId" in review)) throw Error("missingreview");
        expect(review.amountLamports).toBe("945000");
        await executionBudgetCommand(owner, {
          type: "refund",
          requestId: review.requestId,
        });
        await processExecutionBudgetRequests();
        const q = await pool.query(
          `SELECT * FROM ${table("execution_budget_requests")} WHERE id=$1`,
          [review.requestId],
        );
        boundary.chain = {
          transaction: [q.rows[0].signed_transaction, "base64"],
          meta: { err: null, fee: 5000 },
          slot: 2,
        };
        boundary.balance -= 950000;
        await processExecutionBudgetRequests();
      }
      expect(boundary.balance).toBe(0);
      const budgets = (await listExecutionBudgets(owner)).budgets;
      expect(
        budgets.every(
          (x) => x.availableLamports === "0" && x.reservedLamports === "0",
        ),
      ).toBe(true);
      expect(
        budgets.reduce(
          (sum, x) =>
            sum + BigInt(x.spentLamports) + BigInt(x.refundedLamports),
          0n,
        ),
      ).toBe(2000000n);
    } finally {
      boundary.balance = 1000000000;
    }
  });
  it("freezes new spending on a physically under-backed pool without debiting another plan", async () => {
    const scopeId = randomUUID();
    await fund(scopeId);
    boundary.balance = 990000;
    try {
      await expect(
        transaction((db) =>
          reserveExecutionFee(db, {
            accountId: owner,
            scopeId,
            reservationId: randomUUID(),
            maxFeeLamports: "5000",
          }),
        ),
      ).rejects.toThrow("reconciliation");
      const budget = (await listExecutionBudgets(owner)).budgets.find(
        (x) => x.scopeId === scopeId,
      )!;
      expect(budget.availableLamports).toBe("1000000");
      expect(budget.spentLamports).toBe("0");
      expect(budget.reservedLamports).toBe("0");
    } finally {
      boundary.balance = 1000000000;
    }
  });
});

describe("worker-only refund broadcast admission and expiry", () => {
  it("releases an expired unsigned authorization without needing an executor key", async () => {
    const scopeId = await refundFixture();
    const review = await executionBudgetCommand(owner, {
      type: "prepare",
      scopeId,
      operation: "refund",
    });
    if (!("requestId" in review)) throw Error("missingreview");
    boundary.workerAvailable = false;
    try {
      await executionBudgetCommand(owner, {
        type: "refund",
        requestId: review.requestId,
      });
      await pool.query(
        `UPDATE ${table("execution_budget_requests")} SET payload=jsonb_set(payload,'{expiresAt}',to_jsonb(0::bigint)) WHERE id=$1`,
        [review.requestId],
      );
      await processExecutionBudgetRequests();
      const b = (await listExecutionBudgets(owner)).budgets.find(
        (x) => x.scopeId === scopeId,
      )!;
      expect(b.availableLamports).toBe("1000000");
      expect(b.spentLamports).toBe("0");
      expect(b.reservedLamports).toBe("0");
    } finally {
      boundary.workerAvailable = true;
    }
  });
  it("releases a private signed refund that expires before any admitted broadcast", async () => {
    const scopeId = await refundFixture();
    const review = await executionBudgetCommand(owner, {
      type: "prepare",
      scopeId,
      operation: "refund",
    });
    if (!("requestId" in review)) throw Error("missingreview");
    await executionBudgetCommand(owner, {
      type: "refund",
      requestId: review.requestId,
    });
    const before = boundary.admissions.length;
    await processExecutionBudgetRequests();
    expect(boundary.admissions).toHaveLength(before);
    boundary.chain = null;
    boundary.height = 1001;
    try {
      await processExecutionBudgetRequests();
      const b = (await listExecutionBudgets(owner)).budgets.find(
        (x) => x.scopeId === scopeId,
      )!;
      expect(b.availableLamports).toBe("1000000");
      expect(b.spentLamports).toBe("0");
      expect(b.reservedLamports).toBe("0");
    } finally {
      boundary.height = 999;
    }
  });
  it("commits broadcast admission before remote send and never releases published unknown costs by expiry alone", async () => {
    const scopeId = await refundFixture();
    const review = await executionBudgetCommand(owner, {
      type: "prepare",
      scopeId,
      operation: "refund",
    });
    if (!("requestId" in review)) throw Error("missingreview");
    await executionBudgetCommand(owner, {
      type: "refund",
      requestId: review.requestId,
    });
    boundary.chain = null;
    await processExecutionBudgetRequests();
    await processExecutionBudgetRequests();
    expect(boundary.admissions.at(-1)).toBe(true);
    boundary.height = 1001;
    try {
      await pool.query(
        `UPDATE ${table("execution_budget_requests")} SET lease_until=NULL WHERE id=$1`,
        [review.requestId],
      );
      await processExecutionBudgetRequests();
      const b = (await listExecutionBudgets(owner)).budgets.find(
        (x) => x.scopeId === scopeId,
      )!;
      expect(b.availableLamports).toBe("0");
      expect(b.reservedLamports).toBe("1000000");
      expect(b.spentLamports).toBe("0");
    } finally {
      boundary.height = 999;
    }
  });
});
