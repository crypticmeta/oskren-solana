import { createHash, randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { z } from "zod";
import type { PoolClient } from "pg";
import {
  address,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Instruction,
} from "@solana/kit";
import {
  automationDefinitionSchema,
  armAutomation,
  evaluateAutomationPredicate,
  unknownAutomationControls,
  settleAutomationIntent,
  cancelAutomationIntent,
  controlAutomation,
  transitionAutomation,
  type AutomationIntent,
  type AutomationRuntime,
} from "../core/automation";
import { evaluateCondition } from "../core/engine";
import type { AppState } from "../core/types";
import { getAsset } from "../core/registry";
import { pool, table, transaction } from "./db";
import { lockedState } from "./session";
import { observationMaxAgeSeconds } from "./config";
import { AppError } from "./errors";
import { requireAllowedAutomationOwner } from "./automation-access";
import { solanaRpc } from "./wallet";
import { contextFor, type StoredAutomation } from "./automation";
import { decodeSwapTransaction, verifySignedSwap } from "./live-transaction";
import {
  assertAutomationNetwork,
  requireAutomationExecutorReady,
  createTokenAccount,
  executorKeypair,
  executorAddress,
  signExecutorTransaction,
  transferChecked,
  unsignedVaultTransaction,
  vaultProgramAddress,
} from "./vault-transport";
import {
  buildInitializeInstruction,
  buildTradeInstruction,
  buildRevokeInstruction,
  buildWithdrawInstruction,
  decodeVaultPolicy,
  deriveTokenAccountAddress,
  deriveVaultAddress,
  JUPITER_PROGRAM,
  MAX_U64,
  TOKEN_PROGRAM,
  USDC_MINT,
  type InitializeVaultInput,
} from "./vault-protocol";

import { DEFAULT_EXECUTION_BUDGET_LAMPORTS } from "../core/execution-budget";
import {
  ensureExecutionBudget,
  executionBudgetTransfer,
  creditExecutionDeposit,
  requireExecutionBudget,
  reserveExecutionFee,
  bindExecutionFeeSignature,
  settleExecutionFee,
} from "./execution-budget";

export async function executionBudgetScope(db: PoolClient, strategyId: string) {
  const row = await db.query(
    `SELECT source_plan_id FROM ${table("automation_strategies")} WHERE id=$1`,
    [strategyId],
  );
  return row.rows[0]?.source_plan_id
    ? `graph:${row.rows[0].source_plan_id}`
    : `strategy:${strategyId}`;
}
export async function requireStrategyExecutionBudget(
  db: PoolClient,
  owner: string,
  strategyId: string,
) {
  await requireExecutionBudget(
    db,
    owner,
    await executionBudgetScope(db, strategyId),
  );
}

function policyHash(strategy: StoredAutomation) {
  return createHash("sha256")
    .update(
      JSON.stringify(automationDefinitionSchema.parse(strategy.definition)),
    )
    .digest("hex");
}
type VaultIdentity = {
  owner: string;
  programAddress: string;
  asset: { mint: string; symbol: string; decimals: number };
  vaultAddress: string;
  baseTokenAccount: string;
  assetTokenAccount: string;
};
async function vaultIdentity(
  owner: string,
  strategy: StoredAutomation,
  db: Pick<PoolClient, "query"> = pool,
): Promise<VaultIdentity> {
  const account = await db.query(
    `SELECT wallet_address FROM ${table("wallet_accounts")} WHERE account_id=$1`,
    [owner],
  );
  const wallet = account.rows[0]?.wallet_address;
  if (!wallet)
    throw new AppError(
      409,
      "Verify the owner wallet before authorising a vault.",
    );
  const programAddress = vaultProgramAddress();
  const states = await db.query(
    `SELECT state FROM ${table("sessions")} WHERE id=$1`,
    [owner],
  );
  const state = states.rows[0]?.state as AppState;
  const asset = getAsset(strategy.definition.action.assetId, state.assets);
  if (
    !asset?.mint ||
    !asset.canSell ||
    (asset.tokenProgram && asset.tokenProgram !== TOKEN_PROGRAM)
  )
    throw new AppError(409, "Vault v1 supports classic SPL tokens only.");
  const mint = await solanaRpc("getAccountInfo", [
    asset.mint,
    { encoding: "base64", commitment: "confirmed" },
  ]);
  if (mint?.value?.owner !== TOKEN_PROGRAM)
    throw new AppError(
      409,
      "This token is not supported by the classic SPL strategy vault.",
    );
  const vault = await deriveVaultAddress({
    programAddress,
    owner: wallet,
    id: strategy.id,
  });
  const baseTokenAccount = await deriveTokenAccountAddress({
    owner: vault.address,
    mint: USDC_MINT,
  });
  const assetTokenAccount = await deriveTokenAccountAddress({
    owner: vault.address,
    mint: asset.mint,
  });
  return {
    owner: wallet as string,
    programAddress,
    asset: { mint: asset.mint, symbol: asset.symbol, decimals: asset.decimals },
    vaultAddress: vault.address,
    baseTokenAccount,
    assetTokenAccount,
  };
}
/** Owner recovery follows the funded vault, not current executor/catalog config. */
async function recoveryVaultIdentity(
  owner: string,
  strategy: StoredAutomation,
  db: Pick<PoolClient, "query">,
): Promise<VaultIdentity> {
  const account = await db.query(
    `SELECT wallet_address FROM ${table("wallet_accounts")} WHERE account_id=$1`,
    [owner],
  );
  const wallet = account.rows[0]?.wallet_address as string | undefined;
  if (!wallet)
    throw new AppError(
      409,
      "Verify the owner wallet before recovering a vault.",
    );
  const requests = await db.query(
    `SELECT DISTINCT payload->>'vaultAddress' AS vault_address FROM ${table("automation_vault_requests")} WHERE account_id=$1 AND strategy_id=$2 AND payload->'summary'->>'operation'='initialize' AND payload->>'owner'=$3 LIMIT 21`,
    [owner, strategy.id, wallet],
  );
  if (requests.rows.length > 20)
    throw new AppError(
      409,
      "This strategy has too many historical vault addresses. Recover the intended vault directly on-chain.",
    );
  const candidates = new Set<string>();
  for (const row of requests.rows) {
    try {
      candidates.add(address(row.vault_address));
    } catch {
      throw new AppError(409, "A saved vault recovery address is invalid.");
    }
  }
  // Also support an owner who initialized the current program directly. An
  // unset/rotated global program must not hide a previously approved vault.
  try {
    const configured = address(process.env.AUTOMATION_VAULT_PROGRAM_ID || "");
    candidates.add(
      (
        await deriveVaultAddress({
          programAddress: configured,
          owner: wallet,
          id: strategy.id,
        })
      ).address,
    );
  } catch {
    /* Stored initialization requests remain the recovery anchor. */
  }
  const matches: {
    identity: Omit<VaultIdentity, "asset">;
    mint: string;
  }[] = [];
  for (const vaultAddress of candidates) {
    const result = await solanaRpc("getAccountInfo", [
      vaultAddress,
      { encoding: "base64", commitment: "confirmed" },
    ]);
    const value = result?.value;
    if (!value || value.owner === "11111111111111111111111111111111") continue;
    if (value.executable || value.data?.[1] !== "base64")
      throw new AppError(409, "The saved vault has invalid recovery data.");
    const policy = decodeVaultPolicy(Buffer.from(value.data[0], "base64"));
    const programAddress = address(value.owner);
    const derived = await deriveVaultAddress({
      programAddress,
      owner: wallet,
      id: strategy.id,
    });
    const baseTokenAccount = await deriveTokenAccountAddress({
      owner: vaultAddress,
      mint: USDC_MINT,
    });
    const assetTokenAccount = await deriveTokenAccountAddress({
      owner: vaultAddress,
      mint: policy.assetMint,
    });
    if (
      derived.address !== vaultAddress ||
      derived.bump !== policy.bump ||
      policy.owner !== wallet ||
      policy.id !== strategy.id ||
      policy.assetMint === USDC_MINT ||
      policy.baseTokenAccount !== baseTokenAccount ||
      policy.assetTokenAccount !== assetTokenAccount
    )
      throw new AppError(
        409,
        "The saved vault does not match its owner and strategy.",
      );
    matches.push({
      identity: {
        owner: wallet,
        programAddress,
        vaultAddress,
        baseTokenAccount,
        assetTokenAccount,
      },
      mint: policy.assetMint,
    });
  }
  if (!matches.length)
    throw new AppError(
      409,
      "No initialized vault was found for this strategy.",
    );
  if (matches.length > 1)
    throw new AppError(
      409,
      "Multiple initialized vaults were found for this strategy. Recover the intended vault directly on-chain.",
    );
  const [{ identity, mint }] = matches;
  const mintAccount = await solanaRpc("getAccountInfo", [
    mint,
    { encoding: "base64", commitment: "confirmed" },
  ]);
  const mintBytes = Buffer.from(mintAccount?.value?.data?.[0] || "", "base64");
  if (
    mintAccount?.value?.owner !== TOKEN_PROGRAM ||
    mintAccount.value.data?.[1] !== "base64" ||
    mintBytes.length !== 82 ||
    mintBytes[45] !== 1
  )
    throw new AppError(
      409,
      "The vault's token mint is unavailable or invalid.",
    );
  const states = await db.query(
    `SELECT state FROM ${table("sessions")} WHERE id=$1`,
    [owner],
  );
  const state = states.rows[0]?.state as AppState | undefined;
  const known = state?.assets.find((asset) => asset.mint === mint);
  return {
    ...identity,
    asset: {
      mint,
      decimals: mintBytes[44],
      symbol: known?.symbol || `${mint.slice(0, 4)}…${mint.slice(-4)}`,
    },
  };
}
async function vaultDetails(
  owner: string,
  strategy: StoredAutomation,
  db: Pick<PoolClient, "query"> = pool,
) {
  const identity = await vaultIdentity(owner, strategy, db);
  const { programAddress, asset } = identity;
  const delegateAddress = await executorAddress();
  const action = strategy.definition.action;
  const buying =
    action.type === "buy" ||
    (action.type === "dca" && action.direction === "buy");
  const budget = BigInt(
    action.type === "dca" ? action.budgetAtomic : action.amountAtomic,
  );
  const total = strategy.definition.lifetimeBudgetAtomic
    ? BigInt(strategy.definition.lifetimeBudgetAtomic)
    : budget * BigInt(strategy.definition.repeat?.maxCycles || 1);
  const perTrade = BigInt(
    action.type === "dca" ? action.installmentAtomic : action.amountAtomic,
  );
  const policy: InitializeVaultInput = {
    programAddress,
    owner: identity.owner,
    delegate: delegateAddress,
    id: strategy.id,
    assetMint: asset.mint!,
    policyHash: policyHash(strategy),
    buyBudget: buying ? total : 0n,
    maxBuyInput: buying ? perTrade : 0n,
    sellBudget: buying ? MAX_U64 : total,
    maxSellInput: buying ? MAX_U64 : perTrade,
    permissions: { buy: buying, sell: true },
    expiresAt: strategy.definition.expiresAt
      ? BigInt(Math.floor(Date.parse(strategy.definition.expiresAt) / 1000))
      : 0n,
    minBuyRateE9: BigInt(
      strategy.definition.execution?.minBuyRateAtomic || "0",
    ),
    minSellRateE9: BigInt(
      strategy.definition.execution?.minSellRateAtomic || "0",
    ),
  };
  return { ...identity, delegateAddress, buying, total, policy };
}
export async function requireAutomationAuthority(
  owner: string,
  strategy: StoredAutomation,
  db: Pick<PoolClient, "query"> = pool,
) {
  if (process.env.AUTOMATION_ENABLED !== "true")
    throw new AppError(
      503,
      "Live automation is not enabled by the operator. Demo strategies remain available.",
    );
  await assertAutomationNetwork();
  const details = await vaultDetails(owner, strategy, db);
  requireAllowedAutomationOwner(details.owner);
  const account = await solanaRpc("getAccountInfo", [
    details.vaultAddress,
    { encoding: "base64", commitment: "confirmed" },
  ]);
  if (!account?.value)
    throw new AppError(
      409,
      "Authorise and fund this strategy's vault before arming it.",
    );
  if (
    account.value.owner !== details.programAddress ||
    account.value.executable ||
    account.value.data?.[1] !== "base64"
  )
    throw new AppError(
      409,
      "The vault account does not belong to the configured vault program.",
    );
  const policy = decodeVaultPolicy(
    Buffer.from(account.value.data[0], "base64"),
  );
  if (
    policy.owner !== details.owner ||
    policy.delegate !== details.delegateAddress ||
    policy.id !== strategy.id ||
    policy.assetMint !== details.asset.mint ||
    policy.policyHash !== details.policy.policyHash ||
    policy.baseTokenAccount !== details.baseTokenAccount ||
    policy.assetTokenAccount !== details.assetTokenAccount ||
    policy.buyBudget !== details.policy.buyBudget ||
    policy.sellBudget !== details.policy.sellBudget ||
    policy.maxBuyInput !== details.policy.maxBuyInput ||
    policy.maxSellInput !== details.policy.maxSellInput ||
    policy.expiresAt !== details.policy.expiresAt ||
    policy.permissions.buy !== details.policy.permissions.buy ||
    policy.permissions.sell !== details.policy.permissions.sell ||
    policy.minBuyRateE9 !== details.policy.minBuyRateE9 ||
    policy.minSellRateE9 !== details.policy.minSellRateE9
  )
    throw new AppError(
      409,
      "The on-chain permission does not match this strategy. Create and authorise a new strategy.",
    );
  if (
    policy.revoked ||
    policy.frozen ||
    (policy.expiresAt !== 0n &&
      policy.expiresAt <= BigInt(Math.floor(Date.now() / 1000)))
  )
    throw new AppError(
      409,
      "This vault's execution permission is revoked, frozen, or past its selected end date.",
    );
  return { ...details, onChainPolicy: policy };
}
/** Initial activation requires the whole promised allocation, not historical deposit evidence. */
export async function requireAutomationFunding(
  owner: string,
  strategy: StoredAutomation,
  db: Pick<PoolClient, "query"> = pool,
) {
  const details = await requireAutomationAuthority(owner, strategy, db);
  const policy = details.onChainPolicy;
  const remaining = details.buying
    ? policy.buyBudget - policy.buySpent
    : policy.sellBudget - policy.sellSpent;
  if (remaining < details.total)
    throw new AppError(
      409,
      "The vault no longer permits the full allocation. Create a new strategy; no second deposit was requested.",
    );
  const balance = await solanaRpc("getTokenAccountBalance", [
    details.buying ? details.baseTokenAccount : details.assetTokenAccount,
    { commitment: "confirmed" },
  ]);
  const amount = balance?.value?.amount;
  if (
    typeof amount !== "string" ||
    !/^[0-9]+$/.test(amount) ||
    BigInt(amount) < details.total
  )
    throw new AppError(
      409,
      "The vault does not hold the full allocation. Restore its funds before activating; no second deposit was requested.",
    );
}

/** Called under the strategy lock, shared by recovery and background confirmation. */
async function activateConfirmedVault(
  db: PoolClient,
  owner: string,
  strategy: StoredAutomation,
  request: {
    id: string;
    activation: { revision: number; status: string } | null;
  },
) {
  if (request.activation?.status !== "pending") return;
  if (
    strategy.revision !== request.activation.revision ||
    strategy.runtime.status !== "draft"
  ) {
    await db.query(
      `UPDATE ${table("automation_vault_requests")} SET activation=activation || $2::jsonb,updated_at=now() WHERE id=$1`,
      [
        request.id,
        JSON.stringify({
          status: "cancelled",
          error:
            "The strategy changed before activation. Review its current state.",
        }),
      ],
    );
    return;
  }
  await requireAutomationFunding(owner, strategy, db);
  await requireStrategyExecutionBudget(db, owner, strategy.id);
  const runtime = armAutomation(strategy.runtime);
  await db.query(
    `UPDATE ${table("automation_strategies")} SET runtime=$2,revision=revision+1,updated_at=now() WHERE id=$1`,
    [strategy.id, JSON.stringify(runtime)],
  );
  await db.query(
    `UPDATE ${table("automation_vault_requests")} SET activation=activation || '{"status":"activated","error":null}'::jsonb,updated_at=now() WHERE id=$1`,
    [request.id],
  );
  await db.query(
    `INSERT INTO ${table("automation_events")}(account_id,strategy_id,type,message) VALUES($1,$2,'armed',$3)`,
    [
      owner,
      strategy.id,
      "Vault allocation and permission verified. Strategy activated and monitoring its start condition.",
    ],
  );
}

async function processPendingActivations(limit: number) {
  const pending = await pool.query(
    `SELECT id,strategy_id,account_id FROM ${table("automation_vault_requests")} WHERE status='confirmed' AND activation->>'status'='pending' ORDER BY updated_at LIMIT $1`,
    [limit],
  );
  for (const candidate of pending.rows) {
    await transaction(async (db) => {
      // Same order as stop/prepare: strategy first, then request.
      const selected = await db.query(
        `SELECT * FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
        [candidate.strategy_id, candidate.account_id],
      );
      const requests = await db.query(
        `SELECT id,activation FROM ${table("automation_vault_requests")} WHERE id=$1 AND status='confirmed' FOR UPDATE`,
        [candidate.id],
      );
      if (
        !selected.rowCount ||
        !requests.rowCount ||
        requests.rows[0].activation?.status !== "pending"
      )
        return;
      const row = selected.rows[0];
      const strategy: StoredAutomation = {
        id: row.id,
        definition: row.definition,
        runtime: row.runtime,
        executionMode: row.execution_mode,
        revision: row.revision,
        createdAt: String(row.created_at),
      };
      try {
        await activateConfirmedVault(
          db,
          candidate.account_id,
          strategy,
          requests.rows[0],
        );
      } catch (cause) {
        // No success transition: retry independently of browser lifetime after recovery.
        const error =
          cause instanceof AppError
            ? cause.message
            : "Activation could not verify vault permission and funds. It will retry.";
        await db.query(
          `UPDATE ${table("automation_vault_requests")} SET activation=activation || $2::jsonb,updated_at=now() WHERE id=$1 AND activation->>'status'='pending'`,
          [candidate.id, JSON.stringify({ error })],
        );
      }
    });
  }
}

const setupSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("prepare"),
      mode: z.enum(["paper", "wallet"]).optional(),
      id: z.string().uuid(),
      operation: z
        .enum(["initialize", "revoke", "withdraw_usdc", "withdraw_token"])
        .default("initialize"),
      activateAfterConfirmation: z.boolean().optional(),
      revision: z.number().int().nonnegative().optional(),
      amountAtomic: z
        .string()
        .regex(/^[1-9]\d{0,19}$/)
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("submit"),
      mode: z.enum(["paper", "wallet"]).optional(),
      id: z.string().uuid(),
      requestId: z.string().uuid().optional(),
      signedTransaction: z.string().max(1800).min(100),
    })
    .strict(),
]);
export async function stageSignedVaultRequest(
  db: PoolClient,
  owner: string,
  command: {
    id: string;
    mode?: "paper" | "wallet";
    requestId?: string;
    signedTransaction: string;
    graphGroup?: boolean;
  },
) {
  const selected = await db.query(
    `SELECT execution_mode,runtime,revision,source_plan_id FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
    [command.id, owner],
  );
  if (command.mode && selected.rows[0]?.execution_mode !== command.mode)
    throw new AppError(409, "This strategy belongs to a different mode.");
  const row = await db.query(
    `SELECT * FROM ${table("automation_vault_requests")} WHERE account_id=$1 AND strategy_id=$2 ${command.requestId ? "AND id=$3" : ""} ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
    command.requestId
      ? [owner, command.id, command.requestId]
      : [owner, command.id],
  );
  if (!row.rowCount)
    throw new AppError(
      404,
      "The vault approval request was not found. Prepare it again.",
    );
  const request = row.rows[0],
    payload = request.payload;
  if (
    selected.rows[0]?.source_plan_id &&
    !command.graphGroup &&
    payload.summary?.operation === "initialize"
  )
    throw new AppError(
      409,
      "Submit graph funding through the complete graph batch.",
    );
  const signature = verifySignedSwap(
    payload.transactionBase64,
    command.signedTransaction,
    payload.owner,
    payload.messageHash,
  );
  if (request.status !== "ready") {
    if (request.execution?.signature !== signature)
      throw new AppError(409, "This approval has already been submitted.");
    return {
      id: request.id,
      signature,
      vaultAddress: payload.vaultAddress,
    };
  }
  if (
    payload.summary?.operation === "initialize" &&
    (selected.rows[0]?.runtime.status !== "draft" ||
      (request.activation &&
        request.activation.revision !== selected.rows[0]?.revision))
  )
    throw new AppError(
      409,
      "The strategy changed before funding. Review its current state.",
    );
  if (request.activation?.status === "cancelled")
    throw new AppError(
      409,
      "Activation was cancelled. This funding transaction will not be submitted.",
    );
  if (Date.now() > payload.expiresAt)
    throw new AppError(
      409,
      "This approval transaction expired. Prepare a fresh approval.",
    );
  await db.query(
    `UPDATE ${table("automation_vault_requests")} SET status='submitted',execution=$2,updated_at=now() WHERE id=$1`,
    [
      request.id,
      JSON.stringify({
        signature,
        signedTransaction: command.signedTransaction,
        lastValidBlockHeight: payload.lastValidBlockHeight,
        sends: 0,
      }),
    ],
  );
  return { id: request.id, signature, vaultAddress: payload.vaultAddress };
}

export async function vaultCommand(owner: string, input: unknown) {
  const command = setupSchema.parse(input);
  if (command.type === "submit") {
    const submitted = await transaction(async (db) => {
      return stageSignedVaultRequest(db, owner, command);
    });
    await dispatchVaultRequests(1, submitted.id);
    return {
      status: "submitted",
      signature: submitted.signature,
      vaultAddress: submitted.vaultAddress,
    };
  }
  return lockedState(owner, async (_state, db) => {
    const rows = await db.query(
      `SELECT * FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
      [command.id, owner],
    );
    if (!rows.rowCount) throw new AppError(404, "Strategy not found.");
    const row = rows.rows[0];
    const strategy: StoredAutomation = {
      id: row.id,
      definition: row.definition,
      runtime: row.runtime,
      executionMode: row.execution_mode,
      revision: row.revision,
      createdAt: String(row.created_at),
    };
    if (command.mode && command.mode !== strategy.executionMode)
      throw new AppError(409, "This strategy belongs to a different mode.");
    if (row.source_plan_id && command.activateAfterConfirmation)
      throw new AppError(
        409,
        "Graph allocations activate together after all funding is confirmed.",
      );
    if (
      command.activateAfterConfirmation &&
      (command.operation !== "initialize" ||
        command.revision !== strategy.revision)
    )
      throw new AppError(
        409,
        "Review the current strategy revision before activating.",
      );
    if (strategy.executionMode !== "wallet")
      throw new AppError(409, "Demo strategies do not need a funded vault.");
    if (command.operation === "initialize")
      await requireAutomationExecutorReady();
    else await assertAutomationNetwork();
    const identity =
      command.operation === "initialize"
        ? await vaultIdentity(owner, strategy, db)
        : await recoveryVaultIdentity(owner, strategy, db);
    const details =
      command.operation === "initialize"
        ? await vaultDetails(owner, strategy, db)
        : null;
    const deployed = await solanaRpc("getAccountInfo", [
      identity.programAddress,
      { encoding: "base64", commitment: "confirmed" },
    ]);
    if (!deployed?.value?.executable)
      throw new AppError(
        503,
        "The configured vault program is not deployed on Solana mainnet.",
      );
    const instructions: Instruction[] = [];
    if (command.operation === "initialize") {
      if (!details)
        throw new AppError(503, "Executor configuration is unavailable.");
      requireAllowedAutomationOwner(details.owner);
      await ensureExecutionBudget(db, {
        accountId: owner,
        scopeId: await executionBudgetScope(db, strategy.id),
        ownerAddress: identity.owner,
        executorAddress: await executorAddress(),
      });
      if (strategy.runtime.status !== "draft")
        throw new AppError(
          409,
          "Only a draft can receive its initial vault permission.",
        );
      const prior = await db.query(
        `SELECT id,status,payload,activation FROM ${table("automation_vault_requests")} WHERE strategy_id=$1 AND payload->'summary'->>'operation'='initialize' AND status IN ('ready','submitted','outcome_unknown','confirmed') ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [strategy.id],
      );
      const previous = prior.rows[0];
      if (
        previous &&
        ["submitted", "outcome_unknown"].includes(previous.status)
      ) {
        if (command.activateAfterConfirmation && !previous.activation)
          await db.query(
            `UPDATE ${table("automation_vault_requests")} SET activation=$2 WHERE id=$1`,
            [
              previous.id,
              JSON.stringify({
                revision: strategy.revision,
                status: "pending",
              }),
            ],
          );
        return {
          status: "activating" as const,
          strategyId: strategy.id,
          requestId: previous.id,
        };
      }
      if (
        command.activateAfterConfirmation &&
        previous?.status === "confirmed" &&
        previous.activation?.status === "pending"
      )
        return {
          status: "activating" as const,
          strategyId: strategy.id,
          requestId: previous.id,
        };
      if (
        previous?.status === "ready" &&
        previous.payload.executionBudget &&
        previous.payload.expiresAt > Date.now() &&
        previous.activation?.status !== "cancelled"
      ) {
        if (command.activateAfterConfirmation && !previous.activation)
          await db.query(
            `UPDATE ${table("automation_vault_requests")} SET activation=$2 WHERE id=$1`,
            [
              previous.id,
              JSON.stringify({
                revision: strategy.revision,
                status: "pending",
              }),
            ],
          );
        return {
          requestId: previous.id,
          transactionBase64: previous.payload.transactionBase64,
          vaultAddress: previous.payload.vaultAddress,
          summary: previous.payload.summary,
          expiresAt: new Date(previous.payload.expiresAt).toISOString(),
        };
      }
      const existing = await solanaRpc("getAccountInfo", [
        details.vaultAddress,
        { encoding: "base64", commitment: "confirmed" },
      ]);
      const existingAccount = existing?.value;
      // Anyone can send lamports to a published PDA. A system-owned empty
      // account is uninitialised, and the on-chain initializer recovers it.
      const emptySystemAccount =
        existingAccount?.owner === "11111111111111111111111111111111" &&
        existingAccount.executable === false &&
        existingAccount.data?.[1] === "base64" &&
        typeof existingAccount.data[0] === "string" &&
        Buffer.from(existingAccount.data[0], "base64").length === 0;
      if (existingAccount && !emptySystemAccount) {
        if (!command.activateAfterConfirmation)
          throw new AppError(
            409,
            "This vault is already initialised. Check its permission and arm the strategy; no second deposit was requested.",
          );
        await requireAutomationFunding(owner, strategy, db);
        const request = {
          id: randomUUID(),
          activation: { revision: strategy.revision, status: "pending" },
        };
        await db.query(
          `INSERT INTO ${table("automation_vault_requests")}(id,strategy_id,account_id,payload,status,activation) VALUES($1,$2,$3,$4,'confirmed',$5)`,
          [
            request.id,
            strategy.id,
            owner,
            JSON.stringify({
              owner: details.owner,
              vaultAddress: details.vaultAddress,
              summary: { operation: "initialize", recovered: true },
            }),
            JSON.stringify(request.activation),
          ],
        );
        await activateConfirmedVault(db, owner, strategy, request);
        return { status: "activated" as const, strategyId: strategy.id };
      }
      instructions.push(await buildInitializeInstruction(details.policy));
      instructions.push(
        createTokenAccount(
          details.owner,
          details.vaultAddress,
          USDC_MINT,
          details.baseTokenAccount,
        ),
        createTokenAccount(
          details.owner,
          details.vaultAddress,
          details.asset.mint!,
          details.assetTokenAccount,
        ),
      );
      const inputMint = details.buying ? USDC_MINT : details.asset.mint!;
      const source = await deriveTokenAccountAddress({
        owner: details.owner,
        mint: inputMint,
      });
      instructions.push(
        transferChecked(
          source,
          inputMint,
          details.buying ? details.baseTokenAccount : details.assetTokenAccount,
          details.owner,
          details.total,
          details.buying ? 6 : details.asset.decimals,
        ),
      );
    } else {
      // Revocation and withdrawal remain possible even if the executor has been disabled.
      instructions.push(
        buildRevokeInstruction({
          programAddress: identity.programAddress,
          owner: identity.owner,
          vault: identity.vaultAddress,
        }),
      );
      if (command.operation !== "revoke") {
        if (!command.amountAtomic || BigInt(command.amountAtomic) > MAX_U64)
          throw new AppError(400, "Enter a valid atomic withdrawal amount.");
        const direction =
          command.operation === "withdraw_usdc" ? "buy" : "sell";
        const mint = direction === "buy" ? USDC_MINT : identity.asset.mint!;
        const destination = await deriveTokenAccountAddress({
          owner: identity.owner,
          mint,
        });
        instructions.push(
          createTokenAccount(identity.owner, identity.owner, mint, destination),
        );
        instructions.push(
          await buildWithdrawInstruction({
            programAddress: identity.programAddress,
            owner: identity.owner,
            vault: identity.vaultAddress,
            assetMint: identity.asset.mint!,
            direction,
            amount: BigInt(command.amountAtomic),
          }),
        );
      }
    }
    let executionBudget:
      | {
          scopeId: string;
          ownerAddress: string;
          executorAddress: string;
          lamports: string;
        }
      | undefined;
    if (command.operation === "initialize") {
      const scopeId = await executionBudgetScope(db, strategy.id);
      const delegate = await executorAddress();
      await ensureExecutionBudget(db, {
        accountId: owner,
        scopeId,
        ownerAddress: identity.owner,
        executorAddress: delegate,
      });
      let fundsBudget = true;
      if (row.source_plan_id) {
        const group = await db.query(
          `SELECT members FROM ${table("graph_vault_groups")} WHERE account_id=$1 AND plan_id=$2`,
          [owner, row.source_plan_id],
        );
        fundsBudget = group.rows[0]?.members?.[0]?.strategyId === strategy.id;
      }
      executionBudget = {
        scopeId,
        ownerAddress: identity.owner,
        executorAddress: delegate,
        lamports: fundsBudget ? DEFAULT_EXECUTION_BUDGET_LAMPORTS : "0",
      };
      if (fundsBudget)
        instructions.push(
          executionBudgetTransfer(
            identity.owner,
            delegate,
            executionBudget.lamports,
          ),
        );
    }
    const built = await unsignedVaultTransaction(identity.owner, instructions);
    const decoded = decodeSwapTransaction(
      built.transactionBase64,
      identity.owner,
    );
    const requestId = randomUUID();
    const expiresAt = Date.now() + 60_000;
    const summary = {
      operation: command.operation,
      executionBudgetId: executionBudget?.scopeId,
      executionBudgetLamports: executionBudget?.lamports || "0",
      asset: identity.asset.symbol,
      inputAmountAtomic:
        details?.total.toString() || command.amountAtomic || "0",
      inputDecimals:
        details?.buying || command.operation === "withdraw_usdc"
          ? 6
          : identity.asset.decimals,
      inputSymbol:
        details?.buying || command.operation === "withdraw_usdc"
          ? "USDC"
          : identity.asset.symbol,
      noExpiry: !strategy.definition.expiresAt,
      expiresAt: strategy.definition.expiresAt || null,
      permitsExit: details?.buying || false,
      slippageBps: strategy.definition.execution?.slippageBps ?? 50,
    };
    await db.query(
      `INSERT INTO ${table("automation_vault_requests")}(id,strategy_id,account_id,payload,activation) VALUES($1,$2,$3,$4,$5)`,
      [
        requestId,
        strategy.id,
        owner,
        JSON.stringify({
          ...built,
          executionBudget,
          transaction: undefined,
          owner: identity.owner,
          vaultAddress: identity.vaultAddress,
          messageHash: decoded.messageHash,
          expiresAt,
          summary,
        }),
        command.activateAfterConfirmation
          ? JSON.stringify({ revision: strategy.revision, status: "pending" })
          : null,
      ],
    );
    return {
      requestId,
      transactionBase64: built.transactionBase64,
      vaultAddress: identity.vaultAddress,
      summary,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  });
}
type Execution = {
  signature: string;
  signedTransaction: string;
  lastValidBlockHeight: number;
  sends: number;
  inputMint?: string;
  outputMint?: string;
  inputAtomic?: string;
  minOut?: string;
  vaultAddress?: string;
  nonce?: string;
  validUntilSlot?: number;
  programAddress?: string;
  feeReservationId?: string;
};
async function broadcast(execution: Execution) {
  const result = await solanaRpc("sendTransaction", [
    execution.signedTransaction,
    {
      encoding: "base64",
      skipPreflight: false,
      maxRetries: 0,
      preflightCommitment: "confirmed",
    },
  ]);
  if (result !== execution.signature)
    throw new AppError(
      502,
      "Solana did not acknowledge the expected transaction signature.",
    );
}
async function chainOutcome(execution: Execution, requireFinalized = false) {
  const status = await solanaRpc("getSignatureStatuses", [
    [execution.signature],
    { searchTransactionHistory: true },
  ]);
  const found = status?.value?.[0];
  if (requireFinalized && found && found.confirmationStatus !== "finalized")
    return { status: "outcome_unknown" as const, canBroadcast: false };
  if (found && ["confirmed", "finalized"].includes(found.confirmationStatus)) {
    const chain = await solanaRpc("getTransaction", [
      execution.signature,
      {
        encoding: "base64",
        commitment: requireFinalized ? "finalized" : "confirmed",
        maxSupportedTransactionVersion: 0,
      },
    ]);
    try {
      if (
        !chain?.meta ||
        !Array.isArray(chain.transaction) ||
        typeof chain.transaction[0] !== "string"
      )
        throw new Error();
      const stored = getTransactionDecoder().decode(
        Buffer.from(execution.signedTransaction, "base64"),
      );
      const message = getCompiledTransactionMessageDecoder().decode(
        stored.messageBytes,
      );
      const payer = String(message.staticAccounts[0]);
      const expected = decodeSwapTransaction(
        execution.signedTransaction,
        payer,
      );
      if (
        verifySignedSwap(
          execution.signedTransaction,
          chain.transaction[0],
          payer,
          expected.messageHash,
        ) !== execution.signature
      )
        throw new Error();
      if (chain.meta.err !== null)
        return {
          status: "failed" as const,
          canBroadcast: false,
          proof: { source: "confirmed-transaction", error: chain.meta.err },
          chain,
        };
      if (found.err) throw new Error();
      return { status: "confirmed" as const, canBroadcast: false, chain };
    } catch {
      return { status: "outcome_unknown" as const, canBroadcast: false };
    }
  }
  const height = await solanaRpc("getBlockHeight", [
    { commitment: "finalized" },
  ]);
  if (!Number.isSafeInteger(height) || height < 0)
    throw new AppError(502, "Solana's transaction lifetime is unavailable.");
  if (
    !found &&
    height > execution.lastValidBlockHeight &&
    execution.vaultAddress &&
    execution.programAddress &&
    execution.nonce !== undefined &&
    execution.validUntilSlot !== undefined
  ) {
    // An absent signature alone may be a lagging/pruned history result. A
    // finalized vault snapshot past the program's execution deadline can prove
    // nonexecution only when the monotonic nonce is still exactly unchanged.
    const account = await solanaRpc("getAccountInfo", [
      execution.vaultAddress,
      {
        encoding: "base64",
        commitment: "finalized",
        minContextSlot: execution.validUntilSlot,
      },
    ]);
    if (
      account?.context?.slot >= execution.validUntilSlot &&
      account.value?.owner === execution.programAddress &&
      account.value.data?.[1] === "base64"
    ) {
      const policy = decodeVaultPolicy(
        Buffer.from(account.value.data[0], "base64"),
      );
      if (policy.nextNonce === BigInt(execution.nonce))
        return {
          status: "failed" as const,
          canBroadcast: false,
          proof: {
            source: "finalized-vault-nonce",
            nonce: policy.nextNonce.toString(),
            slot: account.context.slot,
            validUntilSlot: execution.validUntilSlot,
            blockHeight: height,
            lastValidBlockHeight: execution.lastValidBlockHeight,
          },
        };
    }
  }
  let canBroadcast = !found && height <= execution.lastValidBlockHeight;
  if (canBroadcast && execution.validUntilSlot !== undefined) {
    const slot = await solanaRpc("getSlot", [{ commitment: "confirmed" }]);
    canBroadcast =
      Number.isSafeInteger(slot) && slot <= execution.validUntilSlot;
  }
  return { status: "outcome_unknown" as const, canBroadcast };
}

type DispatchTable = "automation_vault_requests" | "automation_intents";
async function admitBroadcast(
  name: DispatchTable,
  id: string,
  lease: string,
  execution: Execution,
): Promise<boolean> {
  if (execution.sends >= 12) return false;
  const next = { ...execution, sends: execution.sends + 1 };
  const updated = await pool.query(
    `UPDATE ${table(name)} SET execution=$3,updated_at=now() WHERE id=$1 AND lease_token=$2 AND lease_until>now() AND status IN ('submitted','outcome_unknown')`,
    [id, lease, JSON.stringify(next)],
  );
  if (!updated.rowCount) return false;
  execution.sends = next.sends;
  return true;
}
async function dispatchVaultRequests(limit = 2, requestId?: string) {
  for (let i = 0; i < limit; i++) {
    const claimed = await transaction(async (db) => {
      const result = await db.query(
        `SELECT * FROM ${table("automation_vault_requests")} WHERE status IN ('submitted','outcome_unknown') AND next_attempt_at<=now() AND (lease_until IS NULL OR lease_until<now()) ${requestId ? "AND id=$1" : ""} ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
        requestId ? [requestId] : [],
      );
      if (!result.rowCount) return null;
      const lease = randomUUID();
      await db.query(
        `UPDATE ${table("automation_vault_requests")} SET lease_token=$2,lease_until=now()+interval '120 seconds' WHERE id=$1`,
        [result.rows[0].id, lease],
      );
      return { ...result.rows[0], lease_token: lease };
    });
    if (!claimed) break;
    const execution = claimed.execution as Execution;
    let status: string = "outcome_unknown";
    try {
      await assertAutomationNetwork();
      const outcome = await chainOutcome(
        execution,
        !!claimed.payload.executionBudget,
      );
      status = outcome.status;
      if (
        outcome.canBroadcast &&
        (await admitBroadcast(
          "automation_vault_requests",
          claimed.id,
          claimed.lease_token,
          execution,
        ))
      )
        await broadcast(execution);
    } catch {
      /* Transport uncertainty retains the original signed outbox. */
    }
    await lockedState(claimed.account_id, async (_state, db) => {
      const strategy = await db.query(
        `SELECT runtime FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
        [claimed.strategy_id, claimed.account_id],
      );
      const updated = await db.query(
        `UPDATE ${table("automation_vault_requests")} SET status=$2,execution=$3,lease_token=NULL,lease_until=NULL,next_attempt_at=now()+interval '15 seconds',updated_at=now() WHERE id=$1 AND lease_token=$4 AND status IN ('submitted','outcome_unknown') RETURNING id`,
        [claimed.id, status, JSON.stringify(execution), claimed.lease_token],
      );
      if (!updated.rowCount || !["confirmed", "failed"].includes(status))
        return;
      const operation = claimed.payload.summary?.operation || "initialize";
      const budget = claimed.payload.executionBudget;
      if (
        status === "confirmed" &&
        operation === "initialize" &&
        budget &&
        BigInt(budget.lamports) > 0n
      )
        await creditExecutionDeposit(db, {
          accountId: claimed.account_id,
          ...budget,
          depositId: execution.signature,
        });
      if (
        status === "confirmed" &&
        operation !== "initialize" &&
        strategy.rowCount
      ) {
        let runtime = controlAutomation(
          strategy.rows[0].runtime as AutomationRuntime,
          "stop",
        );
        runtime.exitRequested = false;
        const cancelled = await db.query(
          `UPDATE ${table("automation_intents")} SET status='cancelled',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE strategy_id=$1 AND status='queued' RETURNING id`,
          [claimed.strategy_id],
        );
        if (cancelled.rows.some((row) => row.id === runtime.pendingIntent?.id))
          runtime = cancelAutomationIntent(runtime, runtime.pendingIntent!.id);
        runtime.blockedReason =
          "Vault execution permission was revoked on-chain. Submitted transactions still reconcile.";
        await db.query(
          `UPDATE ${table("automation_strategies")} SET runtime=$2,updated_at=now() WHERE id=$1`,
          [claimed.strategy_id, JSON.stringify(runtime)],
        );
      }
      await db.query(
        `INSERT INTO ${table("automation_events")}(account_id,strategy_id,type,message) VALUES($1,$2,$3,$4)`,
        [
          claimed.account_id,
          claimed.strategy_id,
          `vault_${operation}_${status}`,
          status === "confirmed"
            ? operation === "initialize"
              ? "Vault permission and funding confirmed on-chain. The strategy can now be armed."
              : "Owner vault operation confirmed. Execution permission is revoked and unsubmitted trades were cancelled."
            : "The owner-signed vault operation failed on-chain. Its funding or withdrawal did not complete.",
        ],
      );
    });
  }
}
const routeSchema = z.object({
  inputMint: z.string(),
  outputMint: z.string(),
  inAmount: z.string().regex(/^\d+$/),
  outAmount: z.string().regex(/^\d+$/),
  otherAmountThreshold: z.string().regex(/^\d+$/),
  swapMode: z.literal("ExactIn"),
  priceImpactPct: z.union([z.string().max(80), z.number()]),
  swapInstruction: z.object({
    programId: z.string(),
    accounts: z
      .array(
        z.object({
          pubkey: z.string(),
          isSigner: z.boolean(),
          isWritable: z.boolean(),
        }),
      )
      .max(96),
    data: z.string().max(6000),
  }),
  addressesByLookupTableAddress: z
    .record(z.string(), z.array(z.string()))
    .nullable()
    .optional(),
});
async function prepareExecution(
  owner: string,
  strategy: StoredAutomation,
  intent: AutomationIntent,
  state: AppState,
  db: PoolClient,
): Promise<Execution> {
  if (state.market.mode !== "live" || state.market.error)
    throw new AppError(
      409,
      "Live execution is waiting for available market observations.",
    );
  for (const assetId of [intent.assetId, "usd-coin"]) {
    const observation = state.prices[assetId];
    if (
      observation?.source !== "coingecko" ||
      evaluateCondition(
        { signalId: assetId, operator: "gte", threshold: "1" },
        observation,
        Date.now(),
        observationMaxAgeSeconds(),
      ).outcome === "unknown"
    )
      throw new AppError(
        409,
        "Live execution is waiting for fresh trade-token and USDC observations.",
      );
  }
  await requireStrategyExecutionBudget(db, owner, strategy.id);
  const authority = await requireAutomationAuthority(owner, strategy, db);
  const executor = await executorKeypair();
  if (executor.address !== authority.delegateAddress)
    throw new AppError(
      503,
      "The configured signing key does not match the authorised delegated executor.",
    );
  const inputMint = intent.kind === "buy" ? USDC_MINT : authority.asset.mint!;
  const outputMint = intent.kind === "buy" ? authority.asset.mint! : USDC_MINT;
  const slippageBps = strategy.definition.execution?.slippageBps ?? 50;
  const url = new URL("https://api.jup.ag/swap/v2/build");
  url.search = new URLSearchParams({
    inputMint,
    outputMint,
    amount: intent.inputAtomic,
    taker: authority.vaultAddress,
    payer: authority.delegateAddress,
    wrapAndUnwrapSol: "false",
    destinationTokenAccount:
      intent.kind === "buy"
        ? authority.assetTokenAccount
        : authority.baseTokenAccount,
    slippageBps: String(slippageBps),
    maxAccounts: "48",
    maxBytes: "900",
    transactionVersion: "0",
  }).toString();
  const response = await fetch(url, {
    headers: process.env.JUPITER_API_KEY
      ? { "x-api-key": process.env.JUPITER_API_KEY }
      : {},
    signal: AbortSignal.timeout(12000),
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok)
    throw new AppError(
      502,
      "A swap route is temporarily unavailable. The strategy will retry automatically.",
    );
  const route = routeSchema.parse(await response.json());
  if (
    route.inputMint !== inputMint ||
    route.outputMint !== outputMint ||
    route.inAmount !== intent.inputAtomic ||
    BigInt(route.outAmount) <= 0n ||
    BigInt(route.otherAmountThreshold) <= 0n ||
    BigInt(route.otherAmountThreshold) > BigInt(route.outAmount) ||
    BigInt(route.otherAmountThreshold) <
      (BigInt(route.outAmount) * BigInt(10000 - slippageBps)) / 10000n ||
    route.swapInstruction.programId !== JUPITER_PROGRAM
  )
    throw new AppError(
      409,
      "The route does not match the authorised input and slippage limits.",
    );
  if (
    !new Decimal(route.priceImpactPct).isFinite() ||
    new Decimal(route.priceImpactPct).abs().gt("0.01")
  )
    throw new AppError(409, "The route exceeds the 1% price-impact limit.");
  const slot = await solanaRpc("getSlot", [{ commitment: "confirmed" }]);
  if (!Number.isSafeInteger(slot))
    throw new AppError(502, "Solana did not return a valid execution slot.");
  const ix = buildTradeInstruction({
    programAddress: authority.programAddress,
    delegate: executor.address,
    vault: authority.vaultAddress,
    baseTokenAccount: authority.baseTokenAccount,
    assetTokenAccount: authority.assetTokenAccount,
    direction: intent.kind,
    amount: BigInt(intent.inputAtomic),
    minOut: BigInt(route.otherAmountThreshold),
    nonce: authority.onChainPolicy.nextNonce,
    validUntilSlot: BigInt(slot + 100),
    route: route.swapInstruction,
  });
  const units = Buffer.alloc(5);
  units[0] = 2;
  units.writeUInt32LE(1_400_000, 1);
  const built = await unsignedVaultTransaction(
    executor.address,
    [
      {
        programAddress: address("ComputeBudget111111111111111111111111111111"),
        data: units,
      },
      ix,
    ],
    route.addressesByLookupTableAddress || {},
  );
  const decoded = decodeSwapTransaction(
    built.transactionBase64,
    executor.address,
  );
  const fee = await solanaRpc("getFeeForMessage", [
    decoded.messageBytes.toString("base64"),
    { commitment: "confirmed" },
  ]);
  if (
    !Number.isSafeInteger(fee?.value) ||
    fee.value <= 0 ||
    fee.value > 50_000 ||
    fee.value > (strategy.definition.execution?.maxFeeLamports ?? 1_000_000)
  )
    throw new AppError(
      409,
      "The network fee exceeds this strategy's authorised limit.",
    );
  const feeReservationId = randomUUID();
  await reserveExecutionFee(db, {
    accountId: owner,
    scopeId: await executionBudgetScope(db, strategy.id),
    reservationId: feeReservationId,
    maxFeeLamports: String(fee.value),
    kind: "trade",
  });
  const simulation = await solanaRpc("simulateTransaction", [
    built.transactionBase64,
    { encoding: "base64", sigVerify: false, commitment: "confirmed" },
  ]);
  if (!simulation?.value || simulation.value.err)
    throw new AppError(
      409,
      "The vault rejected this swap during simulation. Check funds, permissions, and route availability.",
    );
  // A fully signed payload is broadcastable even when sent only for simulation.
  // Keep every remote validation unsigned; the caller persists the signed
  // outbox before any executable transaction bytes leave this process.
  const signed = signExecutorTransaction(built.transaction, executor);
  await bindExecutionFeeSignature(db, feeReservationId, signed.signature);
  return {
    ...signed,
    feeReservationId,
    lastValidBlockHeight: built.lastValidBlockHeight,
    sends: 0,
    inputMint,
    outputMint,
    inputAtomic: intent.inputAtomic,
    minOut: route.otherAmountThreshold,
    vaultAddress: authority.vaultAddress,
    nonce: authority.onChainPolicy.nextNonce.toString(),
    validUntilSlot: slot + 100,
    programAddress: authority.programAddress,
  };
}
function settledAmounts(
  chain: { meta?: Record<string, unknown> },
  execution: Execution,
) {
  const meta = chain.meta;
  function total(rows: unknown, mint: string) {
    if (!Array.isArray(rows)) throw new Error("Missing chain balance evidence");
    let value = 0n;
    for (const row of rows)
      if (row?.owner === execution.vaultAddress && row?.mint === mint) {
        if (
          typeof row.uiTokenAmount?.amount !== "string" ||
          !/^\d{1,20}$/.test(row.uiTokenAmount.amount)
        )
          throw new Error("Invalid chain balance evidence");
        value += BigInt(row.uiTokenAmount.amount);
      }
    return value;
  }
  const spent =
    total(meta?.preTokenBalances, execution.inputMint!) -
    total(meta?.postTokenBalances, execution.inputMint!);
  const received =
    total(meta?.postTokenBalances, execution.outputMint!) -
    total(meta?.preTokenBalances, execution.outputMint!);
  if (
    spent !== BigInt(execution.inputAtomic!) ||
    received < BigInt(execution.minOut!)
  )
    throw new Error("Chain settlement differs from the authorised intent");
  return {
    spentAtomic: spent.toString(),
    receivedAtomic: received.toString(),
    signature: execution.signature,
    simulated: false,
  };
}
export async function processAutomationExecutions(limit = 2) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new Error("Invalid automation execution batch.");
  await dispatchVaultRequests(limit);
  await (
    await import("./execution-budget-api")
  ).processExecutionBudgetRequests(limit);
  await processPendingActivations(limit);
  await (await import("./graph-vault")).processGraphVaultGroups(limit);
  for (let index = 0; index < limit; index++) {
    const claimed = await transaction(async (db) => {
      const rows = await db.query(
        `SELECT i.* FROM ${table("automation_intents")} i JOIN ${table("automation_strategies")} s ON s.id=i.strategy_id WHERE s.execution_mode='wallet' AND i.status IN ('queued','submitted','outcome_unknown') AND i.next_attempt_at<=now() AND (i.lease_until IS NULL OR i.lease_until<now()) ORDER BY i.created_at LIMIT 1 FOR UPDATE OF i SKIP LOCKED`,
      );
      if (!rows.rowCount) return null;
      const lease = randomUUID();
      await db.query(
        `UPDATE ${table("automation_intents")} SET lease_token=$2,lease_until=now()+interval '120 seconds' WHERE id=$1`,
        [rows.rows[0].id, lease],
      );
      return { ...rows.rows[0], lease_token: lease };
    });
    if (!claimed) break;
    let execution = claimed.execution as Execution | null;
    try {
      if (!execution) {
        execution = await lockedState(claimed.account_id, async (state, db) => {
          const rows = await db.query(
            `SELECT * FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
            [claimed.strategy_id, claimed.account_id],
          );
          const row = rows.rows[0];
          const strategy: StoredAutomation = {
            id: row.id,
            definition: row.definition,
            runtime: row.runtime,
            executionMode: row.execution_mode,
            revision: row.revision,
            createdAt: String(row.created_at),
          };
          const current = await db.query(
            `SELECT status,signed_attempts FROM ${table("automation_intents")} WHERE id=$1 AND lease_token=$2 AND lease_until>now() FOR UPDATE`,
            [claimed.id, claimed.lease_token],
          );
          if (
            current.rows[0]?.status !== "queued" ||
            strategy.runtime.pendingIntent?.id !== claimed.id
          )
            return null;
          if (current.rows[0].signed_attempts >= 3)
            throw new AppError(
              409,
              "This intent reached its three-attempt execution limit. Review the strategy before resuming.",
            );
          const context = await contextFor(state, Date.now(), db, strategy);
          const transition = transitionAutomation(
            strategy.definition,
            strategy.runtime,
            context,
          );
          const pending = claimed.payload as AutomationIntent;
          if (
            pending.reason !== "exit" &&
            (["stopped", "paused", "completed"].includes(
              transition.runtime.status,
            ) ||
              transition.runtime.exitRequested)
          ) {
            await db.query(
              `UPDATE ${table("automation_intents")} SET status='cancelled',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2 AND status='queued'`,
              [claimed.id, claimed.lease_token],
            );
            const runtime = cancelAutomationIntent(
              transition.runtime,
              claimed.id,
            );
            await db.query(
              `UPDATE ${table("automation_strategies")} SET runtime=$2,updated_at=now() WHERE id=$1`,
              [strategy.id, JSON.stringify(runtime)],
            );
            return null;
          }
          const graphStart = strategy.definition.start?.condition;
          const graphHeld =
            graphStart?.type === "flow_action" &&
            evaluateAutomationPredicate(graphStart, context) !== "true";
          const unknownControls = unknownAutomationControls(
            strategy.definition,
            context,
            transition.runtime,
          );
          if (
            pending.reason !== "exit" &&
            (graphHeld ||
              unknownControls.length > 0 ||
              (strategy.definition.runWhile &&
                evaluateAutomationPredicate(
                  strategy.definition.runWhile,
                  context,
                ) !== "true"))
          ) {
            transition.runtime.blockedReason = unknownControls.length
              ? `Waiting for fresh ${unknownControls.join("/")} condition data before trading`
              : "Waiting for fresh installment conditions before execution";
            await db.query(
              `UPDATE ${table("automation_strategies")} SET runtime=$2,updated_at=now() WHERE id=$1`,
              [strategy.id, JSON.stringify(transition.runtime)],
            );
            await db.query(
              `UPDATE ${table("automation_intents")} SET lease_token=NULL,lease_until=NULL,next_attempt_at=now()+interval '15 seconds' WHERE id=$1 AND lease_token=$2`,
              [claimed.id, claimed.lease_token],
            );
            return null;
          }
          const value = await prepareExecution(
            claimed.account_id,
            { ...strategy, runtime: transition.runtime },
            pending,
            state,
            db,
          );
          const saved = await db.query(
            `UPDATE ${table("automation_intents")} SET status='submitted',execution=$3,signed_attempts=signed_attempts+1,updated_at=now() WHERE id=$1 AND lease_token=$2 AND lease_until>now() AND status='queued' AND signed_attempts<3 RETURNING id`,
            [claimed.id, claimed.lease_token, JSON.stringify(value)],
          );
          if (!saved.rowCount)
            throw new AppError(
              409,
              "The execution lease changed before persistence. No transaction was submitted.",
            );
          await db.query(
            `INSERT INTO ${table("automation_execution_attempts")}(intent_id,signature,event_type,execution) VALUES($1,$2,'signed',$3) ON CONFLICT DO NOTHING`,
            [claimed.id, value.signature, JSON.stringify(value)],
          );
          await db.query(
            `UPDATE ${table("automation_strategies")} SET runtime=$2,updated_at=now() WHERE id=$1`,
            [strategy.id, JSON.stringify(transition.runtime)],
          );
          return value;
        });
        if (!execution) {
          await pool.query(
            `UPDATE ${table("automation_intents")} SET lease_token=NULL,lease_until=NULL WHERE id=$1 AND lease_token=$2`,
            [claimed.id, claimed.lease_token],
          );
          continue;
        }
      }
      await assertAutomationNetwork();
      const outcome = await chainOutcome(
        execution,
        !!execution.feeReservationId,
      );
      if (outcome.status === "outcome_unknown") {
        if (
          outcome.canBroadcast &&
          (await admitBroadcast(
            "automation_intents",
            claimed.id,
            claimed.lease_token,
            execution,
          ))
        )
          await broadcast(execution);
        await pool.query(
          `UPDATE ${table("automation_intents")} SET status='outcome_unknown',execution=$2,lease_token=NULL,lease_until=NULL,next_attempt_at=now()+interval '15 seconds',updated_at=now() WHERE id=$1 AND lease_token=$3 AND status IN ('submitted','outcome_unknown')`,
          [claimed.id, JSON.stringify(execution), claimed.lease_token],
        );
      } else {
        const result =
          outcome.status === "confirmed"
            ? settledAmounts(outcome.chain, execution)
            : null;
        await lockedState(claimed.account_id, async (_state, db) => {
          const rows = await db.query(
            `SELECT runtime FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
            [claimed.strategy_id, claimed.account_id],
          );
          const current = await db.query(
            `SELECT execution,signed_attempts FROM ${table("automation_intents")} WHERE id=$1 AND lease_token=$2 AND status IN ('submitted','outcome_unknown') FOR UPDATE`,
            [claimed.id, claimed.lease_token],
          );
          if (
            !current.rowCount ||
            current.rows[0].execution?.signature !== execution!.signature
          )
            return;
          await db.query(
            `INSERT INTO ${table("automation_execution_attempts")}(intent_id,signature,event_type,execution,evidence) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
            [
              claimed.id,
              execution!.signature,
              outcome.status,
              JSON.stringify(execution),
              JSON.stringify(
                outcome.status === "failed" ? outcome.proof : result,
              ),
            ],
          );
          if (execution!.feeReservationId && outcome.chain?.meta) {
            const actualFee = outcome.chain.meta.fee;
            if (!Number.isSafeInteger(actualFee) || actualFee < 0)
              throw new AppError(
                502,
                "Solana fee evidence is unavailable; execution reserve stays locked.",
              );
            await settleExecutionFee(db, {
              reservationId: execution!.feeReservationId,
              signature: execution!.signature,
              actualFeeLamports: String(actualFee),
              evidence: {
                source: "verified-transaction",
                signature: execution!.signature,
              },
            });
          }
          const previous = rows.rows[0].runtime as AutomationRuntime;
          const canRetry =
            outcome.status === "failed" &&
            current.rows[0].signed_attempts < 3 &&
            previous.pendingIntent?.id === claimed.id &&
            (previous.status === "running" ||
              previous.status === "armed" ||
              (claimed.payload.reason === "exit" &&
                previous.exitRequested &&
                previous.pauseOrigin !== "manual"));
          if (canRetry) {
            previous.blockedReason =
              "The original attempt conclusively did not execute. Retrying automatically with a fresh route.";
            const delay =
              30 * 2 ** Math.max(0, current.rows[0].signed_attempts - 1);
            await db.query(
              `UPDATE ${table("automation_intents")} SET status='queued',execution=NULL,lease_token=NULL,lease_until=NULL,next_attempt_at=now()+make_interval(secs => $3::int),updated_at=now() WHERE id=$1 AND lease_token=$2`,
              [claimed.id, claimed.lease_token, delay],
            );
            await db.query(
              `UPDATE ${table("automation_strategies")} SET runtime=$2,updated_at=now() WHERE id=$1`,
              [claimed.strategy_id, JSON.stringify(previous)],
            );
            await db.query(
              `INSERT INTO ${table("automation_events")}(account_id,strategy_id,type,message) VALUES($1,$2,'retry',$3)`,
              [
                claimed.account_id,
                claimed.strategy_id,
                `Attempt ${current.rows[0].signed_attempts} conclusively did not execute. A fresh route will be retried after ${delay} seconds, within the original permission.`,
              ],
            );
            return;
          }
          const runtime = settleAutomationIntent(
            rows.rows[0].runtime as AutomationRuntime,
            claimed.id,
            result ? { status: "confirmed", ...result } : { status: "failed" },
          );
          await db.query(
            `UPDATE ${table("automation_strategies")} SET runtime=$2,updated_at=now() WHERE id=$1`,
            [claimed.strategy_id, JSON.stringify(runtime)],
          );
          await db.query(
            `UPDATE ${table("automation_intents")} SET status=$2,result=$3,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_token=$4`,
            [
              claimed.id,
              outcome.status,
              JSON.stringify(result),
              claimed.lease_token,
            ],
          );
          await db.query(
            `INSERT INTO ${table("automation_events")}(account_id,strategy_id,type,message) VALUES($1,$2,$3,$4)`,
            [
              claimed.account_id,
              claimed.strategy_id,
              outcome.status,
              result
                ? `Vault ${claimed.payload.kind} confirmed: ${execution!.signature}`
                : "The original transaction failed or its unchanged finalized vault nonce proved it never executed. Review and resume the strategy.",
            ],
          );
        });
      }
    } catch (error) {
      const message =
        error instanceof AppError
          ? error.message
          : "The executor could not verify this trade. It will retry or reconcile automatically.";
      await transaction(async (db) => {
        // Diagnostics must still work when account/catalog hydration caused the
        // original failure. Keep strategy→intent lock order used by execution.
        await db.query(
          `SELECT id FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
          [claimed.strategy_id, claimed.account_id],
        );
        const countsAsPreparationFailure =
          !execution &&
          !/execution reserve|execution budget|Add SOL|credit|spending limit|refund/i.test(
            message,
          );
        const failedPreparation = countsAsPreparationFailure
          ? await db.query(
              `UPDATE ${table("automation_intents")} SET preparation_failures=preparation_failures+1 WHERE id=$1 AND lease_token=$2 RETURNING preparation_failures`,
              [claimed.id, claimed.lease_token],
            )
          : null;
        const failures = Number(
          failedPreparation?.rows[0]?.preparation_failures || 0,
        );
        if (failures >= 5) {
          const selected = await db.query(
            `SELECT runtime FROM ${table("automation_strategies")} WHERE id=$1`,
            [claimed.strategy_id],
          );
          const runtime = controlAutomation(
            selected.rows[0].runtime as AutomationRuntime,
            "pause",
          );
          runtime.pauseOrigin = "execution";
          runtime.blockedReason =
            "Repeated route preparation failures. Review the plan before resuming; no network fee was charged for these unsigned attempts.";
          await db.query(
            `UPDATE ${table("automation_strategies")} SET runtime=$2,updated_at=now() WHERE id=$1`,
            [claimed.strategy_id, JSON.stringify(runtime)],
          );
        }
        const updated = await db.query(
          `UPDATE ${table("automation_intents")} SET execution=COALESCE($3::jsonb,execution),lease_token=NULL,lease_until=NULL,next_attempt_at=now()+make_interval(secs => LEAST(600,30*power(2,LEAST(preparation_failures,4)))::int),updated_at=now() WHERE id=$1 AND lease_token=$2 AND status IN ('queued','submitted','outcome_unknown') RETURNING id`,
          [
            claimed.id,
            claimed.lease_token,
            execution ? JSON.stringify(execution) : null,
          ],
        );
        if (updated.rowCount && failures < 5)
          await db.query(
            `UPDATE ${table("automation_strategies")} SET runtime=jsonb_set(runtime,'{blockedReason}',to_jsonb($2::text)),updated_at=now() WHERE id=$1`,
            [claimed.strategy_id, message],
          );
      });
    }
  }
}
