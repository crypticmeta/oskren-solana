import { address, type Instruction } from "@solana/kit";
import type { PoolClient } from "pg";
import { pool, table } from "./db";
import { solanaRpc } from "./wallet";
import { AppError } from "./errors";
import type { ExecutionBudget } from "../core/execution-budget";
export { DEFAULT_EXECUTION_BUDGET_LAMPORTS } from "../core/execution-budget";
function amount(value: string) {
  if (!/^[1-9][0-9]{0,18}$/.test(value))
    throw new AppError(400, "Invalid SOL amount.");
  return BigInt(value);
}
function dto(r: Record<string, string>): ExecutionBudget {
  const available =
    BigInt(r.deposited) -
    BigInt(r.spent) -
    BigInt(r.reserved) -
    BigInt(r.refunded);
  const protectedAmount = BigInt(r.protected_lamports || "940880");
  return {
    scopeId: r.scope_id,
    ownerAddress: r.owner_address,
    executorAddress: r.executor_address,
    depositedLamports: r.deposited,
    spentLamports: r.spent,
    reservedLamports: r.reserved,
    refundedLamports: r.refunded,
    protectedLamports: protectedAmount.toString(),
    spendableLamports: (available > protectedAmount
      ? available - protectedAmount
      : 0n
    ).toString(),
    availableLamports: (
      BigInt(r.deposited) -
      BigInt(r.spent) -
      BigInt(r.reserved) -
      BigInt(r.refunded)
    ).toString(),
  };
}
export async function ensureExecutionBudget(
  db: PoolClient,
  p: {
    accountId: string;
    scopeId: string;
    ownerAddress: string;
    executorAddress: string;
  },
) {
  await db.query(
    `INSERT INTO ${table("execution_budgets")}(scope_id,account_id,owner_address,executor_address) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [p.scopeId, p.accountId, p.ownerAddress, p.executorAddress],
  );
  const r = await db.query(
    `SELECT * FROM ${table("execution_budgets")} WHERE scope_id=$1 AND account_id=$2 FOR UPDATE`,
    [p.scopeId, p.accountId],
  );
  if (
    !r.rowCount ||
    r.rows[0].owner_address !== p.ownerAddress ||
    r.rows[0].executor_address !== p.executorAddress
  )
    throw new AppError(409, "Execution reserve identity changed.");
  return dto(r.rows[0]);
}
export async function listExecutionBudgets(accountId: string) {
  const r = await pool.query(
    `SELECT * FROM ${table("execution_budgets")} WHERE account_id=$1`,
    [accountId],
  );
  return { budgets: r.rows.map(dto) };
}
export function executionBudgetTransfer(
  owner: string,
  executor: string,
  lamports: string,
): Instruction {
  const data = Buffer.alloc(12);
  data.writeUInt32LE(2);
  data.writeBigUInt64LE(amount(lamports), 4);
  return {
    programAddress: address("11111111111111111111111111111111"),
    accounts: [
      { address: address(owner), role: 3 },
      { address: address(executor), role: 1 },
    ],
    data,
  };
}
export async function creditExecutionDeposit(
  db: PoolClient,
  p: {
    accountId: string;
    scopeId: string;
    depositId: string;
    lamports: string;
    ownerAddress: string;
    executorAddress: string;
  },
) {
  const n = amount(p.lamports);
  await ensureExecutionBudget(db, p);
  const old = await db.query(
    `SELECT * FROM ${table("execution_budget_deposits")} WHERE deposit_id=$1`,
    [p.depositId],
  );
  if (old.rowCount) {
    if (
      old.rows[0].scope_id !== p.scopeId ||
      BigInt(old.rows[0].lamports) !== n
    )
      throw new AppError(409, "Deposit already assigned.");
    return;
  }
  await db.query(
    `INSERT INTO ${table("execution_budget_deposits")} VALUES($1,$2,$3)`,
    [p.depositId, p.scopeId, p.lamports],
  );
  await db.query(
    `UPDATE ${table("execution_budgets")} SET deposited=deposited+$2 WHERE scope_id=$1`,
    [p.scopeId, p.lamports],
  );
}
export async function requireExecutionBudget(
  db: PoolClient,
  accountId: string,
  scopeId: string,
  allowRefund = false,
) {
  const r = await db.query(
    `SELECT * FROM ${table("execution_budgets")} WHERE scope_id=$1 AND account_id=$2 FOR UPDATE`,
    [scopeId, accountId],
  );
  if (
    !r.rowCount ||
    BigInt(
      allowRefund
        ? dto(r.rows[0]).availableLamports
        : dto(r.rows[0]).spendableLamports,
    ) < 5000n
  )
    throw new AppError(
      409,
      "Add SOL to this plan’s execution reserve before trading.",
    );
  return dto(r.rows[0]);
}
export async function reserveExecutionFee(
  db: PoolClient,
  p: {
    accountId: string;
    scopeId: string;
    reservationId: string;
    maxFeeLamports: string;
    kind?: string;
    refundLamports?: string;
  },
) {
  const n = amount(p.maxFeeLamports);
  const b = await requireExecutionBudget(
    db,
    p.accountId,
    p.scopeId,
    p.kind === "refund",
  );
  const existing = await db.query(
    `SELECT * FROM ${table("execution_fee_reservations")} WHERE id=$1`,
    [p.reservationId],
  );
  if (existing.rowCount) {
    if (
      existing.rows[0].scope_id !== p.scopeId ||
      BigInt(existing.rows[0].amount) !== n
    )
      throw new AppError(409, "Fee reservation mismatch.");
    return;
  }
  if (
    n > 50000n ||
    BigInt(p.kind === "refund" ? b.availableLamports : b.spendableLamports) < n
  )
    throw new AppError(
      409,
      "Execution reserve is too low for this transaction.",
    );
  await db.query(`SELECT pg_advisory_xact_lock(70423419)`);
  const [balance, rent] = await Promise.all([
    solanaRpc("getBalance", [b.executorAddress, { commitment: "finalized" }]),
    solanaRpc("getMinimumBalanceForRentExemption", [
      0,
      { commitment: "finalized" },
    ]),
  ]);
  if (
    !Number.isSafeInteger(balance?.value) ||
    balance.value < 0 ||
    !Number.isSafeInteger(rent) ||
    rent < 0
  )
    throw new AppError(503, "Execution reserve balance could not be verified.");
  const protectedFloor = BigInt(rent) + 50000n;
  await db.query(
    `UPDATE ${table("execution_budgets")} SET protected_lamports=$2 WHERE scope_id=$1`,
    [p.scopeId, protectedFloor.toString()],
  );
  if (p.kind !== "refund" && BigInt(b.availableLamports) - n < protectedFloor)
    throw new AppError(
      409,
      "Execution reserve needs more SOL to preserve its refundable account reserve.",
    );
  const poolTotals = await db.query(
    `SELECT COALESCE(sum(reserved),0)::text reserved,COALESCE(sum(deposited-spent-refunded),0)::text liability FROM ${table("execution_budgets")} WHERE executor_address=$1`,
    [b.executorAddress],
  );
  if (
    BigInt(balance.value) <
    BigInt(poolTotals.rows[0].liability) - BigInt(poolTotals.rows[0].reserved)
  )
    throw new AppError(
      503,
      "Execution reserve accounting needs network reconciliation before another transaction.",
    );
  const principal = p.refundLamports ? amount(p.refundLamports) : 0n;
  const remaining =
    BigInt(balance.value) - BigInt(poolTotals.rows[0].reserved) - n - principal;
  const liabilitiesAfter = BigInt(poolTotals.rows[0].liability) - n - principal;
  const feePayerAfterFee =
    BigInt(balance.value) - BigInt(poolTotals.rows[0].reserved) - n;
  const floor = BigInt(rent) + (p.kind === "refund" ? 0n : 50000n);
  if (
    feePayerAfterFee < BigInt(rent) ||
    (remaining < floor &&
      !(p.kind === "refund" && remaining === 0n && liabilitiesAfter === 0n))
  )
    throw new AppError(
      409,
      "Execution reserve needs more SOL to preserve its network account reserve.",
    );
  const totals = await db.query(
    `SELECT COALESCE(sum(amount),0)::text total,COALESCE(sum(amount) FILTER(WHERE b.account_id=$1),0)::text owner FROM ${table("execution_fee_reservations")} r JOIN ${table("execution_budgets")} b ON b.scope_id=r.scope_id WHERE r.kind='trade' AND r.created_at>now()-interval '24 hours'`,
    [p.accountId],
  );
  if (
    p.kind !== "refund" &&
    (BigInt(totals.rows[0].total) + n > 100000000n ||
      BigInt(totals.rows[0].owner) + n > 10000000n)
  )
    throw new AppError(
      429,
      "Daily execution limit reached; your reserved funds are preserved.",
    );
  await db.query(
    `INSERT INTO ${table("execution_fee_reservations")}(id,scope_id,amount,kind) VALUES($1,$2,$3,$4)`,
    [p.reservationId, p.scopeId, p.maxFeeLamports, p.kind || "trade"],
  );
  await db.query(
    `UPDATE ${table("execution_budgets")} SET reserved=reserved+$2 WHERE scope_id=$1`,
    [p.scopeId, p.maxFeeLamports],
  );
}
export async function bindExecutionFeeSignature(
  db: PoolClient,
  id: string,
  signature: string,
) {
  const r = await db.query(
    `UPDATE ${table("execution_fee_reservations")} SET signature=$2 WHERE id=$1 AND (signature IS NULL OR signature=$2) RETURNING id`,
    [id, signature],
  );
  if (!r.rowCount) throw new AppError(409, "Fee signature mismatch.");
}
export async function settleExecutionFee(
  db: PoolClient,
  p: {
    reservationId: string;
    signature: string;
    actualFeeLamports: string;
    evidence: unknown;
  },
) {
  const q = await db.query(
    `SELECT scope_id FROM ${table("execution_fee_reservations")} WHERE id=$1`,
    [p.reservationId],
  );
  if (!q.rowCount) throw new AppError(409, "Fee reservation missing.");
  await db.query(
    `SELECT scope_id FROM ${table("execution_budgets")} WHERE scope_id=$1 FOR UPDATE`,
    [q.rows[0].scope_id],
  );
  const r = await db.query(
    `SELECT * FROM ${table("execution_fee_reservations")} WHERE id=$1 FOR UPDATE`,
    [p.reservationId],
  );
  const row = r.rows[0];
  if (row.signature !== p.signature)
    throw new AppError(409, "Fee evidence signature mismatch.");
  if (
    !/^[0-9]{1,19}$/.test(p.actualFeeLamports) ||
    BigInt(p.actualFeeLamports) > BigInt(row.amount)
  )
    throw new AppError(
      409,
      "Actual fee exceeds reserved amount; review required.",
    );
  if (row.status === "settled") {
    if (BigInt(row.actual_fee) !== BigInt(p.actualFeeLamports))
      throw new AppError(409, "Conflicting fee evidence.");
    return;
  }
  await db.query(
    `UPDATE ${table("execution_budgets")} SET reserved=reserved-$2,spent=spent+$3 WHERE scope_id=$1`,
    [row.scope_id, row.amount, p.actualFeeLamports],
  );
  await db.query(
    `UPDATE ${table("execution_fee_reservations")} SET status='settled',actual_fee=$2,evidence=$3 WHERE id=$1`,
    [p.reservationId, p.actualFeeLamports, JSON.stringify(p.evidence)],
  );
}
