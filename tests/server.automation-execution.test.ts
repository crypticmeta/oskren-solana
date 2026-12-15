import "dotenv/config";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nacl from "tweetnacl";
import bs58 from "bs58";
import {
  address,
  getAddressEncoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getTransactionEncoder,
  type Transaction,
} from "@solana/kit";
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
import { ASSETS, createReplayPrices } from "../src/core";
import { automationDefinitionSchema } from "../src/core/automation";

process.env.DB_SCHEMA = `oskren_vault_executor_test_${process.pid}`;
process.env.ALLOW_REPLAY_FIXTURES = "false";
process.env.AUTOMATION_ENABLED = "true";
const ownerKeys = nacl.sign.keyPair();
const executorKeys = nacl.sign.keyPair();
const ownerWallet = bs58.encode(ownerKeys.publicKey);
const executorWallet = bs58.encode(executorKeys.publicKey);
const program = bs58.encode(nacl.sign.keyPair().publicKey);
process.env.AUTOMATION_VAULT_PROGRAM_ID = program;
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, lockedState } = await import("../src/server/session");
const { walletChallenge, verifyWallet } = await import("../src/server/wallet");
const { automationCommand, listAutomations, automationTick } =
  await import("../src/server/automation");
const { vaultCommand, processAutomationExecutions } =
  await import("../src/server/automation-execution");
const { publishMarketSnapshot } = await import("../src/server/market-snapshot");
const {
  deriveVaultAddress,
  deriveTokenAccountAddress,
  MAX_U64,
  TOKEN_PROGRAM,
  USDC_MINT,
  JUPITER_PROGRAM,
} = await import("../src/server/vault-protocol");
const { MAINNET_GENESIS } = await import("../src/server/live-policy");
const vaultTransport = await import("../src/server/vault-transport");
const target = "jupiter-exchange-solana";
const targetMint = ASSETS.find((value) => value.id === target)!.mint!;
let keyDirectory: string;
let now = Date.now();
let vaultAddress = "";
let baseAccount = "";
let assetAccount = "";
let policyData = Buffer.alloc(306);
let nonce = 0n;
let vaultPresent = false;
let vaultBalance = "100000000000";
let executorFeeBalance = 10000000;
let balanceObserver: (() => void) | null = null;
let vaultDustPresent = false;
let wrongNetwork = false;
let badQuote = false;
let priceImpact: string | null = "0.001";
let sendFailure = false;
let finalHeight = 1000;
let finalSlot = 1000;
let blockhashMarker = 42;
let mode: "unknown" | "confirmed" | "mismatch" = "unknown";
let finalizedReceipt = true;
let onChainFailure = false;
let deliveries: string[] = [];
let transactions = new Map<string, string>();
let takeover: (() => Promise<void>) | null = null;
let validationFailure: "fee" | "simulation" | null = null;
let validationObserver: (() => void) | null = null;
let broadcastObserver: ((bytes: string) => Promise<void>) | null = null;
let simulations: { transaction: string; sigVerify: boolean }[] = [];
let historicalVaults = new Map<string, { program: string; data: Buffer }>();
function sign(base64: string, keys = ownerKeys) {
  const tx = getTransactionDecoder().decode(Buffer.from(base64, "base64"));
  const wallet = bs58.encode(keys.publicKey);
  const signature = nacl.sign.detached(
    new Uint8Array(tx.messageBytes),
    keys.secretKey,
  );
  return Buffer.from(
    getTransactionEncoder().encode({
      ...tx,
      signatures: { [wallet]: signature },
    } as Transaction),
  ).toString("base64");
}
function signature(base64: string) {
  const tx = getTransactionDecoder().decode(Buffer.from(base64, "base64"));
  return bs58.encode(new Uint8Array(Object.values(tx.signatures)[0]!));
}
async function creditRecovered(account: string, strategy: { id: string }) {
  const { ensureExecutionBudget, creditExecutionDeposit } =
    await import("../src/server/execution-budget");
  await lockedState(account, async (_state, db) => {
    const p = {
      accountId: account,
      scopeId: `strategy:${strategy.id}`,
      ownerAddress: ownerWallet,
      executorAddress: executorWallet,
    };
    await ensureExecutionBudget(db, p);
    await creditExecutionDeposit(db, {
      ...p,
      depositId: `recovery-${strategy.id}`,
      lamports: "1000000",
    });
  });
}
async function fresh(price = "1") {
  now = Date.now();
  const prices = Object.fromEntries(
    Object.entries(createReplayPrices(now)).map(([id, observation]) => [
      id,
      { ...observation, source: "coingecko" as const },
    ]),
  );
  prices[target].priceUsd = price;
  await publishMarketSnapshot(prices);
}
function chainBalances() {
  const row = (mint: string, amount: string) => ({
    mint,
    owner: vaultAddress,
    uiTokenAmount: { amount, decimals: 6 },
  });
  return {
    err: onChainFailure ? { InstructionError: [0, "Custom"] } : null,
    fee: 5000,
    preTokenBalances: [row(USDC_MINT, "100000000"), row(targetMint, "0")],
    postTokenBalances: [
      row(USDC_MINT, "90000000"),
      row(targetMint, "10000000"),
    ],
  };
}
async function fixture(
  account: string,
  strategy: Awaited<ReturnType<typeof listAutomations>>["strategies"][number],
) {
  const derived = await deriveVaultAddress({
    programAddress: program,
    owner: ownerWallet,
    id: strategy.id,
  });
  vaultAddress = derived.address;
  baseAccount = await deriveTokenAccountAddress({
    owner: vaultAddress,
    mint: USDC_MINT,
  });
  assetAccount = await deriveTokenAccountAddress({
    owner: vaultAddress,
    mint: targetMint,
  });
  policyData = Buffer.alloc(306);
  policyData.write("OSKRVLT1");
  policyData[8] = derived.bump;
  policyData[9] = 3;
  Buffer.from(strategy.id.replaceAll("-", ""), "hex").copy(policyData, 10);
  for (const [offset, key] of [
    [26, ownerWallet],
    [58, executorWallet],
    [90, targetMint],
    [122, baseAccount],
    [154, assetAccount],
  ] as const)
    Buffer.from(getAddressEncoder().encode(address(key))).copy(
      policyData,
      offset,
    );
  createHash("sha256")
    .update(
      JSON.stringify(automationDefinitionSchema.parse(strategy.definition)),
    )
    .digest()
    .copy(policyData, 186);
  const action = strategy.definition.action;
  const budget = BigInt(
    action.type === "dca" ? action.budgetAtomic : action.amountAtomic,
  );
  const perTrade = BigInt(
    action.type === "dca" ? action.installmentAtomic : action.amountAtomic,
  );
  for (const [offset, value] of [
    [218, budget],
    [234, perTrade],
    [242, MAX_U64],
    [258, MAX_U64],
  ] as const)
    policyData.writeBigUInt64LE(value, offset);
  return { account, strategy };
}
async function create(extra: Record<string, unknown> = {}) {
  const session = await getSession(
    new Request("http://localhost:3000/api/state"),
  );
  const challenge = await walletChallenge(
    session.id,
    { address: ownerWallet },
    "http://localhost:3000",
  );
  const signed = nacl.sign.detached(
    new TextEncoder().encode(challenge.challengeText),
    ownerKeys.secretKey,
  );
  await verifyWallet(
    session.id,
    { address: ownerWallet, signature: Buffer.from(signed).toString("base64") },
    session.credentialId,
  );
  const list = await automationCommand(session.id, {
    type: "create",
    executionMode: "wallet",
    definition: {
      name: "Unattended vault action",
      action: { type: "buy", assetId: target, amountAtomic: "10000000" },
      ...extra,
    },
  });
  return fixture(session.id, list.strategies[0]);
}
async function authorise(
  account: string,
  strategy: Awaited<ReturnType<typeof listAutomations>>["strategies"][number],
) {
  const prepared = (await vaultCommand(account, {
    type: "prepare",
    id: strategy.id,
  })) as { requestId: string; transactionBase64: string };
  await vaultCommand(account, {
    type: "submit",
    id: strategy.id,
    requestId: prepared.requestId,
    signedTransaction: sign(prepared.transactionBase64),
  });
  vaultPresent = true;
  mode = "confirmed";
  await pool.query(
    `UPDATE ${table("automation_vault_requests")} SET next_attempt_at=now()`,
  );
  await processAutomationExecutions(1);
  mode = "unknown";
  await automationCommand(account, {
    type: "arm",
    id: strategy.id,
    revision: strategy.revision,
  });
  await automationTick(now);
  return prepared;
}
async function due() {
  await pool.query(
    `UPDATE ${table("automation_intents")} SET next_attempt_at=now(),lease_until=NULL,lease_token=NULL WHERE status IN ('submitted','outcome_unknown','queued')`,
  );
}

describe.skipIf(!process.env.DATABASE_URL)(
  "owner-controlled vault execution boundaries",
  () => {
    beforeAll(async () => {
      keyDirectory = await mkdtemp(join(tmpdir(), "oskren-executor-test-"));
      const path = join(keyDirectory, "fixture.json");
      await writeFile(path, JSON.stringify([...executorKeys.secretKey]), {
        mode: 0o600,
      });
      process.env.AUTOMATION_EXECUTOR_KEYPAIR_FILE = path;
      await migrate();
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
      await pool.end();
      await rm(keyDirectory, { recursive: true, force: true });
    });
    beforeEach(async () => {
      process.env.AUTOMATION_ALLOWED_OWNER_ADDRESSES = ownerWallet;
      nonce = 0n;
      vaultPresent = false;
      vaultBalance = "100000000000";
      executorFeeBalance = 10000000;
      balanceObserver = null;
      process.env.AUTOMATION_ENABLED = "true";
      vaultDustPresent = false;
      wrongNetwork = false;
      badQuote = false;
      priceImpact = "0.001";
      sendFailure = false;
      mode = "unknown";
      finalHeight = 1000;
      finalSlot = 1000;
      blockhashMarker = 42;
      deliveries = [];
      transactions = new Map();
      takeover = null;
      validationFailure = null;
      validationObserver = null;
      broadcastObserver = null;
      simulations = [];
      historicalVaults = new Map();
      await pool.query(
        `TRUNCATE ${table("execution_budgets")},${table("automation_vault_requests")},${table("automation_events")},${table("automation_intents")},${table("automation_strategies")},${table("wallet_accounts")} RESTART IDENTITY CASCADE`,
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input).startsWith("https://api.jup.ag/swap/v2/build"))
            return Response.json({
              inputMint: badQuote ? targetMint : USDC_MINT,
              outputMint: targetMint,
              inAmount: "10000000",
              outAmount: "10000000",
              otherAmountThreshold: "9950000",
              swapMode: "ExactIn",
              ...(priceImpact === null ? {} : { priceImpactPct: priceImpact }),
              swapInstruction: {
                programId: JUPITER_PROGRAM,
                accounts: [
                  { pubkey: vaultAddress, isSigner: true, isWritable: false },
                  { pubkey: baseAccount, isSigner: false, isWritable: true },
                  { pubkey: assetAccount, isSigner: false, isWritable: true },
                  { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
                ],
                data: Buffer.from([
                  229, 23, 203, 151, 122, 227, 173, 42, 0, 0, 0, 0, 0, 0, 0, 0,
                ]).toString("base64"),
              },
            });
          const body = JSON.parse(String(init?.body));
          let result: unknown;
          switch (body.method) {
            case "getMinimumBalanceForRentExemption":
              result = 890880;
              break;
            case "getBalance":
              result = { value: executorFeeBalance };
              break;
            case "getGenesisHash":
              result = wrongNetwork ? "wrong-network" : MAINNET_GENESIS;
              break;
            case "getAccountInfo": {
              const key = body.params[0];
              const data = Buffer.from(policyData);
              data.writeBigUInt64LE(nonce, 274);
              const mintData = Buffer.alloc(82);
              mintData[44] = 6;
              mintData[45] = 1;
              const historical = historicalVaults.get(key);
              result = {
                context: { slot: finalSlot },
                value: historical
                  ? {
                      executable: false,
                      owner: historical.program,
                      data: [historical.data.toString("base64"), "base64"],
                    }
                  : key === program
                    ? {
                        executable: true,
                        owner: "BPFLoaderUpgradeab1e11111111111111111111111",
                        data: ["", "base64"],
                      }
                    : key === targetMint
                      ? {
                          executable: false,
                          owner: TOKEN_PROGRAM,
                          data: [mintData.toString("base64"), "base64"],
                        }
                      : key === vaultAddress && vaultPresent
                        ? {
                            executable: false,
                            owner: program,
                            data: [data.toString("base64"), "base64"],
                          }
                        : key === vaultAddress && vaultDustPresent
                          ? {
                              executable: false,
                              owner: "11111111111111111111111111111111",
                              data: ["", "base64"],
                              lamports: 1,
                            }
                          : null,
              };
              break;
            }
            case "getTokenAccountBalance":
              balanceObserver?.();
              result = { value: { amount: vaultBalance, decimals: 6 } };
              break;
            case "getLatestBlockhash":
              result = {
                value: {
                  blockhash: bs58.encode(
                    new Uint8Array(32).fill(blockhashMarker++),
                  ),
                  lastValidBlockHeight: finalHeight + 200,
                },
              };
              break;
            case "getFeeForMessage":
              validationObserver?.();
              result = {
                value: validationFailure === "fee" ? 2_000_000 : 5000,
              };
              break;
            case "simulateTransaction":
              validationObserver?.();
              simulations.push({
                transaction: body.params[0],
                sigVerify: body.params[1].sigVerify,
              });
              result = {
                value: {
                  err: validationFailure === "simulation" ? "rejected" : null,
                },
              };
              break;
            case "getSlot":
              result = finalSlot;
              break;
            case "getBlockHeight":
              result = finalHeight;
              break;
            case "getSignatureStatuses":
              result = {
                value: [
                  mode === "unknown"
                    ? null
                    : {
                        confirmationStatus: finalizedReceipt
                          ? "finalized"
                          : "confirmed",
                        err: null,
                      },
                ],
              };
              break;
            case "getTransaction": {
              const bytes = transactions.get(body.params[0]);
              result = bytes
                ? {
                    transaction: [
                      mode === "mismatch"
                        ? sign(
                            Buffer.from(
                              getTransactionEncoder().encode(
                                getTransactionDecoder().decode(
                                  Buffer.from(bytes, "base64"),
                                ),
                              ),
                            ).toString("base64"),
                            ownerKeys,
                          )
                        : bytes,
                      "base64",
                    ],
                    meta: chainBalances(),
                  }
                : null;
              if (takeover) {
                const change = takeover;
                takeover = null;
                await change();
              }
              break;
            }
            case "sendTransaction": {
              const bytes = body.params[0];
              await broadcastObserver?.(bytes);
              deliveries.push(bytes);
              const sig = signature(bytes);
              transactions.set(sig, bytes);
              if (sendFailure)
                throw new Error("fixture connection dropped after delivery");
              result = sig;
              break;
            }
            default:
              throw new Error(`Unexpected mocked RPC method ${body.method}`);
          }
          return Response.json({ jsonrpc: "2.0", id: 1, result });
        }),
      );
      await fresh();
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it("keeps remote validation unsigned and commits executable bytes before broadcast", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      const signing = vi.spyOn(vaultTransport, "signExecutorTransaction");
      validationObserver = () => expect(signing).not.toHaveBeenCalled();
      let broadcasts = 0;
      broadcastObserver = async (bytes) => {
        const stored = await pool.query(
          `SELECT i.execution,a.execution AS attempt FROM ${table("automation_intents")} i JOIN ${table("automation_execution_attempts")} a ON a.intent_id=i.id AND a.event_type='signed' WHERE i.execution->>'signature'=$1`,
          [signature(bytes)],
        );
        expect(stored.rows).toHaveLength(1);
        expect(stored.rows[0].execution.signedTransaction).toBe(bytes);
        expect(stored.rows[0].attempt.signedTransaction).toBe(bytes);
        broadcasts++;
      };

      await processAutomationExecutions(1);

      expect(signing).toHaveBeenCalledTimes(1);
      expect(simulations).toHaveLength(1);
      expect(simulations[0].sigVerify).toBe(false);
      const simulated = getTransactionDecoder().decode(
        Buffer.from(simulations[0].transaction, "base64"),
      );
      expect(
        Object.values(simulated.signatures).every(
          (value) => !value || value.every((byte) => byte === 0),
        ),
      ).toBe(true);
      expect(broadcasts).toBe(1);
    });

    it("includes owner-paid execution reserve even when the executor starts empty and preserves recovery", async () => {
      const { account, strategy } = await create();
      executorFeeBalance = 0;
      await expect(
        vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          operation: "initialize",
        }),
      ).resolves.toHaveProperty("summary.executionBudgetLamports", "1000000");
      expect(
        (
          await pool.query(
            `SELECT id FROM ${table("automation_vault_requests")} WHERE strategy_id=$1`,
            [strategy.id],
          )
        ).rows,
      ).toHaveLength(1);
      executorFeeBalance = 10000000;
      await expect(
        vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          operation: "initialize",
        }),
      ).resolves.toHaveProperty("transactionBase64");
      await authorise(account, strategy);
      executorFeeBalance = 0;
      process.env.AUTOMATION_ENABLED = "false";
      await expect(
        vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          operation: "revoke",
        }),
      ).resolves.toHaveProperty("transactionBase64");
      await expect(
        vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          operation: "withdraw_usdc",
          amountAtomic: "1",
        }),
      ).resolves.toHaveProperty("transactionBase64");
    });

    it.each(["fee", "simulation"] as const)(
      "does not sign when remote %s validation fails",
      async (failure) => {
        const { account, strategy } = await create();
        await authorise(account, strategy);
        const signing = vi.spyOn(vaultTransport, "signExecutorTransaction");
        validationFailure = failure;
        const sentBefore = deliveries.length;

        await processAutomationExecutions(1);

        expect(signing).not.toHaveBeenCalled();
        const { listExecutionBudgets } =
          await import("../src/server/execution-budget");
        expect((await listExecutionBudgets(account)).budgets[0]).toMatchObject({
          reservedLamports: "0",
          spentLamports: "0",
          availableLamports: "1000000",
        });
        expect(deliveries).toHaveLength(sentBefore);
        const stored = await pool.query(
          `SELECT execution,signed_attempts FROM ${table("automation_intents")} WHERE strategy_id=$1`,
          [strategy.id],
        );
        expect(stored.rows[0]).toMatchObject({
          execution: null,
          signed_attempts: 0,
        });
      },
    );

    it("bounds repeated unsigned route failures without charging gas", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      validationFailure = "simulation";
      const signing = vi.spyOn(vaultTransport, "signExecutorTransaction");
      for (let i = 0; i < 6; i++) {
        await due();
        await processAutomationExecutions(1);
      }
      const list = await listAutomations(account);
      expect(list.strategies[0].runtime.status).toBe("paused");
      expect(signing).not.toHaveBeenCalled();
      const { listExecutionBudgets } =
        await import("../src/server/execution-budget");
      expect((await listExecutionBudgets(account)).budgets[0]).toMatchObject({
        reservedLamports: "0",
        spentLamports: "0",
      });
    });

    async function pendingActivation() {
      const { account, strategy } = await create();
      const prepared = (await vaultCommand(account, {
        type: "prepare",
        id: strategy.id,
        activateAfterConfirmation: true,
        revision: strategy.revision,
      })) as { requestId: string; transactionBase64: string };
      const signedTransaction = sign(prepared.transactionBase64);
      await vaultCommand(account, {
        type: "submit",
        id: strategy.id,
        requestId: prepared.requestId,
        signedTransaction,
      });
      return { account, strategy, prepared, signedTransaction };
    }
    async function confirmInitialization() {
      vaultPresent = true;
      mode = "confirmed";
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET next_attempt_at=now()`,
      );
      await processAutomationExecutions(1);
    }
    it("activates after closed-tab confirmation and repeated identical submission without redeposit", async () => {
      const { account, strategy, prepared, signedTransaction } =
        await pendingActivation();
      await vaultCommand(account, {
        type: "submit",
        id: strategy.id,
        requestId: prepared.requestId,
        signedTransaction,
      });
      await expect(
        vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          activateAfterConfirmation: true,
          revision: 0,
        }),
      ).resolves.toMatchObject({
        status: "activating",
        requestId: prepared.requestId,
      });
      expect(
        (await listAutomations(account)).strategies[0].runtime.status,
      ).toBe("draft");
      await confirmInitialization();
      const list = await listAutomations(account);
      expect(list.strategies[0].runtime.status).toBe("armed");
      expect(list.vaultRequests[0].activation.status).toBe("activated");
      await processAutomationExecutions(1);
      expect((await listAutomations(account)).strategies[0].revision).toBe(1);
      expect(new Set(deliveries).size).toBe(1);
    });
    it("recovers a confirmed but unarmed request after a worker crash gap", async () => {
      const { account, strategy, prepared } = await pendingActivation();
      await creditRecovered(account, strategy);
      vaultPresent = true;
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET status='confirmed' WHERE id=$1`,
        [prepared.requestId],
      );
      await processAutomationExecutions(1);
      expect(
        (await listAutomations(account)).strategies[0].runtime.status,
      ).toBe("armed");
    });
    it.each(["before-submit", "after-submit", "after-confirmation"])(
      "cancels activation %s without arming or losing recovery history",
      async (when) => {
        const { account, strategy } = await create();
        const prepared = (await vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          activateAfterConfirmation: true,
          revision: 0,
        })) as { requestId: string; transactionBase64: string };
        const submission = {
          type: "submit",
          id: strategy.id,
          requestId: prepared.requestId,
          signedTransaction: sign(prepared.transactionBase64),
        };
        if (when !== "before-submit") await vaultCommand(account, submission);
        if (when === "after-confirmation")
          await pool.query(
            `UPDATE ${table("automation_vault_requests")} SET status='confirmed' WHERE id=$1`,
            [prepared.requestId],
          );
        await automationCommand(account, {
          type: "stop",
          id: strategy.id,
          revision: 0,
        });
        if (when === "before-submit")
          await expect(vaultCommand(account, submission)).rejects.toMatchObject(
            { status: 409 },
          );
        else await confirmInitialization();
        const list = await listAutomations(account);
        expect(list.strategies[0].runtime.status).toBe("stopped");
        expect(list.vaultRequests[0].activation.status).toBe("cancelled");
      },
    );
    it.each([
      "underfunded",
      "revoked",
      "frozen",
      "spent-allowance",
      "mismatch",
      "disabled",
      "stale-revision",
    ])("never auto-arms when %s", async (problem) => {
      const { account, strategy } = await pendingActivation();
      if (problem === "underfunded") vaultBalance = "0";
      if (problem === "revoked") policyData[9] |= 8;
      if (problem === "frozen") policyData[9] |= 4;
      if (problem === "spent-allowance") policyData.writeBigUInt64LE(1n, 226);
      if (problem === "mismatch") policyData[186] ^= 1;
      if (problem === "disabled") process.env.AUTOMATION_ENABLED = "false";
      if (problem === "stale-revision")
        await pool.query(
          `UPDATE ${table("automation_strategies")} SET revision=revision+1 WHERE id=$1`,
          [strategy.id],
        );
      await confirmInitialization();
      const list = await listAutomations(account);
      expect(list.strategies[0].runtime.status).toBe("draft");
      expect(list.vaultRequests[0].activation.status).toBe(
        problem === "stale-revision" ? "cancelled" : "pending",
      );
      expect(list.vaultRequests[0].activation.error).toBeTruthy();
    });
    it("honours cancellation queued while confirmation holds the strategy lock", async () => {
      const { account, strategy, prepared } = await pendingActivation();
      vaultPresent = true;
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET status='confirmed' WHERE id=$1`,
        [prepared.requestId],
      );
      let cancellation: ReturnType<typeof automationCommand> | undefined;
      balanceObserver = () => {
        balanceObserver = null;
        cancellation = automationCommand(account, {
          type: "stop",
          id: strategy.id,
          revision: 0,
        });
      };
      await processAutomationExecutions(1);
      expect(cancellation).toBeDefined();
      await cancellation;
      await processAutomationExecutions(1);
      expect(
        (await listAutomations(account)).strategies[0].runtime.status,
      ).toBe("stopped");
    });
    it("partitions strategies, events, intents and vault requests by immutable mode", async () => {
      const { account, strategy } = await create();
      await vaultCommand(account, {
        type: "prepare",
        id: strategy.id,
        mode: "wallet",
      });
      await automationCommand(account, {
        type: "create",
        executionMode: "paper",
        mode: "paper",
        definition: { ...strategy.definition, name: "Demo only" },
      });
      const all = await listAutomations(account);
      const paperId = all.strategies.find(
        (item) => item.executionMode === "paper",
      )!.id;
      for (const id of [paperId, strategy.id])
        await pool.query(
          `INSERT INTO ${table("automation_intents")}(id,strategy_id,account_id,payload,status) VALUES($1,$2,$3,'{}','confirmed')`,
          [randomUUID(), id, account],
        );
      const demo = await listAutomations(account, pool, "paper");
      const live = await listAutomations(account, pool, "wallet");
      expect(demo.strategies).toHaveLength(1);
      expect(live.strategies).toHaveLength(1);
      expect(demo.strategies[0].executionMode).toBe("paper");
      expect(
        demo.events.every(
          (event) => event.strategy_id === demo.strategies[0].id,
        ),
      ).toBe(true);
      expect(
        live.events.every((event) => event.strategy_id === strategy.id),
      ).toBe(true);
      expect(demo.intents).toHaveLength(1);
      expect(demo.intents[0].strategy_id).toBe(paperId);
      expect(live.intents).toHaveLength(1);
      expect(live.intents[0].strategy_id).toBe(strategy.id);
      expect(demo.vaultRequests).toHaveLength(0);
      expect(live.vaultRequests).toHaveLength(1);
      await expect(
        automationCommand(account, {
          type: "stop",
          id: strategy.id,
          revision: 0,
          mode: "paper",
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          mode: "paper",
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        automationCommand(account, {
          type: "create",
          executionMode: "wallet",
          mode: "paper",
          definition: strategy.definition,
        }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("recovers an initialized funded vault without another funding transaction", async () => {
      const { account, strategy } = await create();
      await creditRecovered(account, strategy);
      vaultPresent = true;
      await expect(
        vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          activateAfterConfirmation: true,
          revision: 0,
        }),
      ).resolves.toMatchObject({
        status: "activated",
        strategyId: strategy.id,
      });
      expect(
        (await listAutomations(account)).strategies[0].runtime.status,
      ).toBe("armed");
      expect(deliveries).toHaveLength(0);
    });
    it("retries activation after current funding recovers without another deposit", async () => {
      const { account } = await pendingActivation();
      vaultBalance = "0";
      await confirmInitialization();
      expect(
        (await listAutomations(account)).strategies[0].runtime.status,
      ).toBe("draft");
      vaultBalance = "100000000000";
      executorFeeBalance = 10000000;
      const sentBefore = deliveries.length;
      await processAutomationExecutions(1);
      expect(
        (await listAutomations(account)).strategies[0].runtime.status,
      ).toBe("armed");
      expect(deliveries.length).toBe(sentBefore);
    });
    it("checks the full allocation for initial arm but permits resuming after spending", async () => {
      const { account, strategy } = await create();
      await creditRecovered(account, strategy);
      vaultPresent = true;
      vaultBalance = "0";
      await expect(
        automationCommand(account, {
          type: "arm",
          id: strategy.id,
          revision: 0,
        }),
      ).rejects.toMatchObject({ status: 409 });
      vaultBalance = "10000000";
      await automationCommand(account, {
        type: "arm",
        id: strategy.id,
        revision: 0,
      });
      const paused = await automationCommand(account, {
        type: "pause",
        id: strategy.id,
        revision: 1,
      });
      vaultBalance = "0";
      await expect(
        automationCommand(account, {
          type: "resume",
          id: strategy.id,
          revision: paused.strategies[0].revision,
        }),
      ).resolves.toBeTruthy();
    });

    it("does not turn legacy confirmed requests into activation consent", async () => {
      const { account, strategy } = await create();
      const prepared = (await vaultCommand(account, {
        type: "prepare",
        id: strategy.id,
      })) as { requestId: string; transactionBase64: string };
      await vaultCommand(account, {
        type: "submit",
        id: strategy.id,
        requestId: prepared.requestId,
        signedTransaction: sign(prepared.transactionBase64),
      });
      await confirmInitialization();
      expect(
        (await listAutomations(account)).strategies[0].runtime.status,
      ).toBe("draft");
    });

    it("allows verified funded owners without the obsolete pilot allowlist and preserves revocation", async () => {
      const { account, strategy } = await create();
      process.env.AUTOMATION_ALLOWED_OWNER_ADDRESSES = executorWallet;
      await expect(
        vaultCommand(account, { type: "prepare", id: strategy.id }),
      ).resolves.toHaveProperty("transactionBase64");
      process.env.AUTOMATION_ALLOWED_OWNER_ADDRESSES = ownerWallet;
      await authorise(account, strategy);
      const sentBefore = deliveries.length;
      process.env.AUTOMATION_ALLOWED_OWNER_ADDRESSES = executorWallet;
      await processAutomationExecutions(1);
      expect(deliveries).toHaveLength(sentBefore + 1);
      const held = await listAutomations(account);
      expect(held.intents[0].status).toBe("outcome_unknown");
      expect(held.strategies[0].runtime.blockedReason || "").not.toContain(
        "private Live test",
      );
      await expect(
        vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          operation: "revoke",
        }),
      ).resolves.toMatchObject({ vaultAddress });
    });

    it("requires actual on-chain permission before arming and binds setup approvals to their owner", async () => {
      const { account, strategy } = await create();
      await expect(
        automationCommand(account, {
          type: "arm",
          id: strategy.id,
          revision: 0,
        }),
      ).rejects.toMatchObject({ status: 409 });
      const prepared = (await vaultCommand(account, {
        type: "prepare",
        id: strategy.id,
      })) as { requestId: string; transactionBase64: string };
      const stranger = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      await expect(
        vaultCommand(stranger.id, {
          type: "submit",
          id: strategy.id,
          requestId: prepared.requestId,
          signedTransaction: sign(prepared.transactionBase64),
        }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        automationCommand(account, {
          type: "update",
          id: strategy.id,
          revision: 0,
          definition: { ...strategy.definition, name: "Changed permission" },
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(deliveries).toHaveLength(0);
    });

    it("executes and reconciles a one-shot trade with the owner browser absent", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      await processAutomationExecutions(1);
      const before = await listAutomations(account);
      expect(before.intents[0].status).toBe("outcome_unknown");
      const bytes = (
        await pool.query(
          `SELECT execution FROM ${table("automation_intents")} WHERE id=$1`,
          [before.intents[0].id],
        )
      ).rows[0].execution.signedTransaction;
      expect(deliveries.at(-1)).toBe(bytes);
      mode = "confirmed";
      await due();
      await processAutomationExecutions(1);
      const after = await listAutomations(account);
      expect(after.intents[0]).toMatchObject({
        status: "confirmed",
        result: {
          spentAtomic: "10000000",
          receivedAtomic: "10000000",
          simulated: false,
        },
      });
      expect(after.strategies[0].runtime).toMatchObject({
        status: "completed",
        spentAtomic: "10000000",
        positionAtomic: "10000000",
      });
      await processAutomationExecutions(1);
      expect(deliveries).toHaveLength(2);
    });

    it("keeps wrong pair quotes and wrong networks queued without signing or submitting a trade", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      badQuote = true;
      await processAutomationExecutions(1);
      let list = await listAutomations(account);
      expect(list.intents[0].status).toBe("queued");
      expect(list.strategies[0].runtime.blockedReason).toContain("route");
      expect(deliveries).toHaveLength(1);
      badQuote = false;
      wrongNetwork = true;
      await due();
      await processAutomationExecutions(1);
      list = await listAutomations(account);
      expect(list.intents[0].status).toBe("queued");
      expect(deliveries).toHaveLength(1);
    });

    it("recovers network ambiguity by delivering identical bytes rather than creating another intent", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      sendFailure = true;
      await processAutomationExecutions(1);
      await due();
      await Promise.all([
        processAutomationExecutions(1),
        processAutomationExecutions(1),
      ]);
      expect(deliveries).toHaveLength(3);
      expect(deliveries[1]).toBe(deliveries[2]);
      const list = await listAutomations(account);
      expect(list.intents).toHaveLength(1);
      expect(list.strategies[0].runtime.spentAtomic).toBe("0");
    });

    it("credits bundled execution SOL only after finalized funding and never twice", async () => {
      const { account, strategy } = await create();
      const prepared = (await vaultCommand(account, {
        type: "prepare",
        id: strategy.id,
      })) as {
        requestId: string;
        transactionBase64: string;
        summary: { executionBudgetLamports: string };
      };
      expect(prepared.summary.executionBudgetLamports).toBe("1000000");
      await vaultCommand(account, {
        type: "submit",
        id: strategy.id,
        requestId: prepared.requestId,
        signedTransaction: sign(prepared.transactionBase64),
      });
      const { listExecutionBudgets } =
        await import("../src/server/execution-budget");
      expect(
        (await listExecutionBudgets(account)).budgets[0].depositedLamports,
      ).toBe("0");
      mode = "confirmed";
      finalizedReceipt = false;
      vaultPresent = true;
      try {
        await pool.query(
          `UPDATE ${table("automation_vault_requests")} SET next_attempt_at=now() WHERE strategy_id=$1`,
          [strategy.id],
        );
        await due();
        await processAutomationExecutions(1);
        expect(
          (await listExecutionBudgets(account)).budgets[0].depositedLamports,
        ).toBe("0");
      } finally {
        finalizedReceipt = true;
      }
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET next_attempt_at=now() WHERE strategy_id=$1`,
        [strategy.id],
      );
      await due();
      await processAutomationExecutions(1);
      await processAutomationExecutions(1);
      expect(
        (await listExecutionBudgets(account)).budgets[0].depositedLamports,
      ).toBe("1000000");
    });
    it.each([false, true])(
      "reserves each attempt and charges actual landed gas including failure=%s",
      async (failed) => {
        const { account, strategy } = await create();
        await authorise(account, strategy);
        await processAutomationExecutions(1);
        const { listExecutionBudgets } =
          await import("../src/server/execution-budget");
        expect((await listExecutionBudgets(account)).budgets[0]).toMatchObject({
          spentLamports: "0",
          reservedLamports: "5000",
          availableLamports: "995000",
        });
        onChainFailure = failed;
        mode = "confirmed";
        try {
          await due();
          await processAutomationExecutions(1);
          await processAutomationExecutions(1);
        } finally {
          onChainFailure = false;
        }
        expect((await listExecutionBudgets(account)).budgets[0]).toMatchObject({
          spentLamports: "5000",
        });
      },
    );

    it("retains unknown expired attempts when the finalized nonce advanced, then recovers the original fill", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      await processAutomationExecutions(1);
      nonce = 1n;
      finalHeight = 1201;
      finalSlot = 2000;
      await due();
      await processAutomationExecutions(1);
      let list = await listAutomations(account);
      expect(list.intents[0].status).toBe("outcome_unknown");
      expect(list.strategies[0].runtime.pendingIntent).not.toBeNull();
      expect(deliveries).toHaveLength(2);
      mode = "confirmed";
      await due();
      await processAutomationExecutions(1);
      list = await listAutomations(account);
      expect(list.intents[0].status).toBe("confirmed");
      expect(deliveries).toHaveLength(2);
    });

    it("retries after proven nonexecution and pauses after three signed attempts", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      for (let attempt = 1; attempt <= 3; attempt++) {
        await due();
        await processAutomationExecutions(1);
        finalHeight += 201;
        finalSlot += 1000;
        await due();
        await processAutomationExecutions(1);
        const list = await listAutomations(account);
        expect(list.intents[0].status).toBe(attempt < 3 ? "queued" : "failed");
        expect(list.strategies[0].runtime.spentAtomic).toBe("0");
      }
      const list = await listAutomations(account);
      expect(list.strategies[0].runtime).toMatchObject({
        status: "paused",
        pendingIntent: null,
      });
      const journal = await pool.query(
        `SELECT event_type,signature FROM ${table("automation_execution_attempts")} WHERE intent_id=$1 ORDER BY id`,
        [list.intents[0].id],
      );
      expect(
        journal.rows.filter((value) => value.event_type === "signed"),
      ).toHaveLength(3);
      expect(
        journal.rows.filter((value) => value.event_type === "failed"),
      ).toHaveLength(3);
      expect(new Set(journal.rows.map((value) => value.signature)).size).toBe(
        3,
      );
      expect(deliveries).toHaveLength(4);
    });

    it("automatically replaces only a conclusively unexecuted attempt and settles without another approval", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      await processAutomationExecutions(1);
      finalHeight = 1201;
      finalSlot = 2000;
      await due();
      await processAutomationExecutions(1);
      expect((await listAutomations(account)).intents[0].status).toBe("queued");
      await due();
      await processAutomationExecutions(1);
      expect(deliveries[1]).not.toBe(deliveries[2]);
      mode = "confirmed";
      await due();
      await processAutomationExecutions(1);
      const list = await listAutomations(account);
      expect(list.intents).toHaveLength(1);
      expect(list.intents[0].status).toBe("confirmed");
      expect(list.strategies[0].runtime.spentAtomic).toBe("10000000");
      expect(deliveries).toHaveLength(3);
    });

    it("rejects a confirmed chain response containing a different signed transaction", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      await processAutomationExecutions(1);
      mode = "mismatch";
      await due();
      await processAutomationExecutions(1);
      const list = await listAutomations(account);
      expect(list.intents[0].status).toBe("outcome_unknown");
      expect(list.strategies[0].runtime.spentAtomic).toBe("0");
      expect(deliveries).toHaveLength(2);
    });

    it("fences an expired worker from overwriting another worker's settled record", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      await processAutomationExecutions(1);
      const id = (await listAutomations(account)).intents[0].id;
      mode = "confirmed";
      takeover = async () => {
        await pool.query(
          `UPDATE ${table("automation_intents")} SET status='confirmed',lease_token='replacement-worker' WHERE id=$1`,
          [id],
        );
      };
      await due();
      await processAutomationExecutions(1);
      const stored = (
        await pool.query(
          `SELECT status,lease_token FROM ${table("automation_intents")} WHERE id=$1`,
          [id],
        )
      ).rows[0];
      expect(stored).toMatchObject({
        status: "confirmed",
        lease_token: "replacement-worker",
      });
      expect(
        (await listAutomations(account)).strategies[0].runtime.spentAtomic,
      ).toBe("0");
    });

    it.each(["pause", "stop", "exit"] as const)(
      "does not sign queued DCA work while its %s observations are unavailable",
      async (control) => {
        const { account, strategy } = await create({
          action: {
            type: "dca",
            direction: "buy",
            assetId: target,
            installmentAtomic: "10000000",
            budgetAtomic: "20000000",
            intervalSeconds: 60,
          },
          [control]: {
            condition: {
              type: "price",
              assetId: "bitcoin",
              operator: "lte",
              threshold: "1",
            },
          },
        });
        await authorise(account, strategy);
        await processAutomationExecutions(1);
        mode = "confirmed";
        await due();
        await processAutomationExecutions(1);
        await fresh();
        await pool.query(
          `UPDATE ${table("automation_strategies")} SET runtime=jsonb_set(runtime,'{nextDueAt}',to_jsonb($2::text)) WHERE id=$1`,
          [strategy.id, new Date(now - 1000).toISOString()],
        );
        await automationTick(now);
        const observations = Object.fromEntries(
          Object.entries(createReplayPrices(now)).map(([id, row]) => [
            id,
            { ...row, source: "coingecko" as const },
          ]),
        );
        delete observations.bitcoin;
        await publishMarketSnapshot(observations);
        mode = "unknown";
        await processAutomationExecutions(1);
        const blocked = await listAutomations(account);
        expect(blocked.intents[0].status).toBe("queued");
        expect(blocked.strategies[0].runtime.blockedReason).toContain(
          `fresh ${control}`,
        );
        expect(deliveries).toHaveLength(2);
        const attempts = await pool.query(
          `SELECT signed_attempts FROM ${table("automation_intents")} WHERE id=$1`,
          [blocked.intents[0].id],
        );
        expect(attempts.rows[0].signed_attempts).toBe(0);
        await fresh();
        await due();
        await processAutomationExecutions(1);
        expect(deliveries).toHaveLength(3);
      },
    );

    it("accepts an empty system-owned vault PDA prefunded with dust", async () => {
      const { account, strategy } = await create();
      vaultDustPresent = true;
      const result = (await vaultCommand(account, {
        type: "prepare",
        id: strategy.id,
      })) as { transactionBase64: string };
      expect(result.transactionBase64).toBeTruthy();
      expect(deliveries).toHaveLength(0);
    });

    it("rechecks stop conditions immediately before signing queued work", async () => {
      const { account, strategy } = await create({
        stop: {
          condition: {
            type: "price",
            assetId: target,
            operator: "gte",
            threshold: "2",
          },
        },
      });
      await authorise(account, strategy);
      await fresh("2");
      await processAutomationExecutions(1);
      const list = await listAutomations(account);
      expect(list.intents[0].status).toBe("cancelled");
      expect(list.strategies[0].runtime.status).toBe("stopped");
      expect(deliveries).toHaveLength(1);
    });

    it("keeps owner revocation available when the delegated executor is unavailable", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      const path = process.env.AUTOMATION_EXECUTOR_KEYPAIR_FILE;
      delete process.env.AUTOMATION_EXECUTOR_KEYPAIR_FILE;
      try {
        const prepared = (await vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          operation: "revoke",
        })) as { transactionBase64: string };
        expect(prepared.transactionBase64).toBeTruthy();
      } finally {
        process.env.AUTOMATION_EXECUTOR_KEYPAIR_FILE = path;
      }
    });
    it.each(["revoke", "withdraw_usdc", "withdraw_token"] as const)(
      "prepares owner %s against its original vault after catalog and operator configuration changes",
      async (operation) => {
        const { account, strategy } = await create();
        await authorise(account, strategy);
        await pool.query(
          `UPDATE ${table("sessions")} SET state=jsonb_set(state,'{assets}','[]'::jsonb) WHERE id=$1`,
          [account],
        );
        // Owner recovery also remains available after freeze, revocation or expiry.
        policyData[9] |= 12;
        policyData.writeBigUInt64LE(1n, 266);
        const previous = {
          enabled: process.env.AUTOMATION_ENABLED,
          allowlist: process.env.AUTOMATION_ALLOWED_OWNER_ADDRESSES,
          key: process.env.AUTOMATION_EXECUTOR_KEYPAIR_FILE,
          executor: process.env.AUTOMATION_EXECUTOR_ADDRESS,
          program: process.env.AUTOMATION_VAULT_PROGRAM_ID,
        };
        try {
          process.env.AUTOMATION_ENABLED = "false";
          process.env.AUTOMATION_ALLOWED_OWNER_ADDRESSES = "";
          delete process.env.AUTOMATION_EXECUTOR_KEYPAIR_FILE;
          delete process.env.AUTOMATION_EXECUTOR_ADDRESS;
          for (const configured of [
            bs58.encode(nacl.sign.keyPair().publicKey),
            undefined,
          ]) {
            if (configured)
              process.env.AUTOMATION_VAULT_PROGRAM_ID = configured;
            else delete process.env.AUTOMATION_VAULT_PROGRAM_ID;
            const prepared = (await vaultCommand(account, {
              type: "prepare",
              id: strategy.id,
              operation,
              ...(operation === "revoke" ? {} : { amountAtomic: "1" }),
            })) as { transactionBase64: string; vaultAddress: string };
            expect(prepared.vaultAddress).toBe(vaultAddress);
            const decoded = getTransactionDecoder().decode(
              Buffer.from(prepared.transactionBase64, "base64"),
            );
            const message = getCompiledTransactionMessageDecoder().decode(
              decoded.messageBytes,
            );
            expect(message.staticAccounts).toContain(program);
            if (configured)
              expect(message.staticAccounts).not.toContain(configured);
          }
          expect(deliveries).toHaveLength(1);
        } finally {
          const restore = (key: string, value: string | undefined) => {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
          };
          restore("AUTOMATION_ENABLED", previous.enabled);
          restore("AUTOMATION_ALLOWED_OWNER_ADDRESSES", previous.allowlist);
          restore("AUTOMATION_EXECUTOR_KEYPAIR_FILE", previous.key);
          restore("AUTOMATION_EXECUTOR_ADDRESS", previous.executor);
          restore("AUTOMATION_VAULT_PROGRAM_ID", previous.program);
        }
      },
    );
    it("refuses to silently select between multiple initialized historical vaults", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      const otherProgram = bs58.encode(nacl.sign.keyPair().publicKey);
      const other = await deriveVaultAddress({
        programAddress: otherProgram,
        owner: ownerWallet,
        id: strategy.id,
      });
      const data = Buffer.from(policyData);
      data[8] = other.bump;
      const otherBase = await deriveTokenAccountAddress({
        owner: other.address,
        mint: USDC_MINT,
      });
      const otherAsset = await deriveTokenAccountAddress({
        owner: other.address,
        mint: targetMint,
      });
      Buffer.from(getAddressEncoder().encode(otherBase)).copy(data, 122);
      Buffer.from(getAddressEncoder().encode(otherAsset)).copy(data, 154);
      historicalVaults.set(other.address, { program: otherProgram, data });
      await pool.query(
        `INSERT INTO ${table("automation_vault_requests")}(id,strategy_id,account_id,payload) VALUES($1,$2,$3,$4)`,
        [
          randomUUID(),
          strategy.id,
          account,
          JSON.stringify({
            owner: ownerWallet,
            vaultAddress: other.address,
            summary: { operation: "initialize" },
          }),
        ],
      );
      await expect(
        vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
          operation: "revoke",
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining("Multiple initialized vaults"),
      });
    });
    it.each(["owner", "id", "token account"] as const)(
      "rejects saved recovery data with the wrong %s",
      async (field) => {
        const { account, strategy } = await create();
        await authorise(account, strategy);
        const offset = field === "owner" ? 26 : field === "id" ? 10 : 122;
        policyData[offset] ^= 1;
        await expect(
          vaultCommand(account, {
            type: "prepare",
            id: strategy.id,
            operation: "revoke",
          }),
        ).rejects.toMatchObject({ status: 409 });
        expect(deliveries).toHaveLength(1);
      },
    );
    it("prepares owner funding with only a public delegate address and keeps signed payloads private", async () => {
      const { account, strategy } = await create();
      const path = process.env.AUTOMATION_EXECUTOR_KEYPAIR_FILE;
      process.env.AUTOMATION_EXECUTOR_ADDRESS = executorWallet;
      delete process.env.AUTOMATION_EXECUTOR_KEYPAIR_FILE;
      try {
        const prepared = (await vaultCommand(account, {
          type: "prepare",
          id: strategy.id,
        })) as { transactionBase64: string };
        const list = await listAutomations(account);
        expect(list.vaultRequests[0]).toMatchObject({
          status: "ready",
          summary: { operation: "initialize" },
        });
        expect(JSON.stringify(list)).not.toContain(prepared.transactionBase64);
      } finally {
        process.env.AUTOMATION_EXECUTOR_KEYPAIR_FILE = path;
        delete process.env.AUTOMATION_EXECUTOR_ADDRESS;
      }
    });

    it("records confirmed owner revocation and cancels unsubmitted work before another worker can sign", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      const prepared = (await vaultCommand(account, {
        type: "prepare",
        id: strategy.id,
        operation: "revoke",
      })) as { requestId: string; transactionBase64: string };
      await vaultCommand(account, {
        type: "submit",
        id: strategy.id,
        requestId: prepared.requestId,
        signedTransaction: sign(prepared.transactionBase64),
      });
      mode = "confirmed";
      await pool.query(
        `UPDATE ${table("automation_vault_requests")} SET next_attempt_at=now() WHERE id=$1`,
        [prepared.requestId],
      );
      await processAutomationExecutions(1);
      const list = await listAutomations(account);
      expect(list.strategies[0].runtime.status).toBe("stopped");
      expect(list.intents[0].status).toBe("cancelled");
      expect(
        list.events.some((value) => value.type === "vault_revoke_confirmed"),
      ).toBe(true);
      expect(
        list.vaultRequests.find((value) => value.id === prepared.requestId),
      ).toMatchObject({ status: "confirmed" });
      expect(deliveries).toHaveLength(2);
    });
    it("enforces a one-percent price-impact cap in Jupiter's decimal-ratio units and rejects missing evidence", async () => {
      const { account, strategy } = await create();
      await authorise(account, strategy);
      for (const impact of ["0.011", "0.1", null]) {
        priceImpact = impact;
        await due();
        await processAutomationExecutions(1);
        expect((await listAutomations(account)).intents[0].status).toBe(
          "queued",
        );
        expect(deliveries).toHaveLength(1);
      }
      priceImpact = "0.01";
      await due();
      await processAutomationExecutions(1);
      expect(deliveries).toHaveLength(2);
    });
  },
);
