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
  address,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getTransactionEncoder,
  type Transaction,
} from "@solana/kit";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { ASSETS, createReplayPrices } from "../src/core";

process.env.DB_SCHEMA = `exit_engine_live_test_${process.pid}`;
const { publishMarketSnapshot } = await import("../src/server/market-snapshot");
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, readState } = await import("../src/server/session");
const { command } = await import("../src/server/commands");
const { workerTick } = await import("../src/server/engine");
const { quoteLive, executeLive, reconcileLive, processLiveOutbox } =
  await import("../src/server/live");
const { decodeSwapTransaction, verifySignedSwap } =
  await import("../src/server/live-transaction");
const { MAINNET_GENESIS, USDC_MINT, TOKEN_PROGRAM } =
  await import("../src/server/live-policy");
const { importWallet } = await import("../src/server/wallet");

const keys = nacl.sign.keyPair();
const wallet = bs58.encode(keys.publicKey);
const mint = ASSETS.find((a) => a.id === "jupiter-exchange-solana")!.mint!;
let lastUnsigned = "";
let lastSigned = "";
let executeCalls = 0;
let chainMode: "confirmed" | "unknown" | "failed" | "bad-deltas" = "confirmed";
let sendFailure = false;
let wrongNetwork = false;
let wrongMint = false;
let highImpact = false;
let preflightFault: "none" | "missing" | "native" | "unrelated" = "none";
let orderCounter = 0;
let blockHeight = 1000;
let deliveredTransactions: string[] = [];
let rpcDeliveries: string[] = [];
let missingProviderOrder = false;
let simulatedTransactions: { transaction: string; sigVerify: boolean }[] = [];
let verifyPersistedBeforeDelivery = false;
let signedProviderOrder = false;
function transactionBytes(marker: number) {
  const message = getCompiledTransactionMessageEncoder().encode({
    version: 0,
    header: {
      numSignerAccounts: 1,
      numReadonlySignerAccounts: 0,
      numReadonlyNonSignerAccounts: 1,
    },
    staticAccounts: [address(wallet), address(TOKEN_PROGRAM)],
    lifetimeToken: bs58.encode(new Uint8Array(32).fill(marker)),
    instructions: [
      {
        programAddressIndex: 1,
        accountIndices: [0],
        data: new Uint8Array([marker]),
      },
    ],
    addressTableLookups: [],
  });
  return Buffer.from(
    getTransactionEncoder().encode({
      messageBytes: message,
      signatures: { [wallet]: null },
    } as Transaction),
  ).toString("base64");
}
function sign(unsigned: string, signer = keys) {
  const decoded = getTransactionDecoder().decode(
    Buffer.from(unsigned, "base64"),
  );
  const signature = nacl.sign.detached(
    new Uint8Array(decoded.messageBytes),
    signer.secretKey,
  );
  return Buffer.from(
    getTransactionEncoder().encode({
      ...decoded,
      signatures: { [wallet]: signature },
    } as Transaction),
  ).toString("base64");
}
function tokenRow(mintAddress: string, amount: string) {
  return {
    owner: wallet,
    mint: mintAddress,
    accountIndex: mintAddress === mint ? 1 : 2,
    uiTokenAmount: { amount, decimals: 6 },
  };
}

async function createLiveRun() {
  const session = await getSession(
    new Request("http://localhost:3000/api/state"),
  );
  const state = await readState(session.id);
  state.walletAddress = wallet;
  state.market.mode = "live";
  state.prices = createReplayPrices();
  for (const observation of Object.values(state.prices))
    observation.source = "coingecko";
  state.prices.bitcoin.priceUsd = "80000";
  state.portfolio!.source = "wallet";
  state.portfolio!.walletAddress = wallet;
  state.portfolio!.balances["usd-coin"] = "100000000";
  await publishMarketSnapshot(state.prices);
  await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
    session.id,
    JSON.stringify(state),
  ]);
  let next = await command(session.id, {
    type: "createBasket",
    name: "Live JUP",
    assetIds: ["jupiter-exchange-solana"],
  });
  next = await command(session.id, {
    type: "createPlan",
    name: "Live exit",
    basketId: next.baskets.at(-1)!.id,
    signalId: "bitcoin",
    operator: "lte",
    threshold: "90000",
    sellBps: 5000,
    executionMode: "wallet",
  });
  const planId = next.plans[0].id;
  await command(session.id, { type: "activate", planId });
  await workerTick();
  next = await readState(session.id);
  return {
    sessionId: session.id,
    planId,
    runId: next.runs[0].id,
    itemId: next.runs[0].items[0].id,
  };
}

describe.skipIf(!process.env.DATABASE_URL)(
  "supervised live swap boundaries",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
      await pool.end();
    });
    beforeEach(() => {
      executeCalls = 0;
      blockHeight = 1000;
      deliveredTransactions = [];
      rpcDeliveries = [];
      simulatedTransactions = [];
      verifyPersistedBeforeDelivery = false;
      signedProviderOrder = false;
      missingProviderOrder = false;
      chainMode = "confirmed";
      sendFailure = false;
      wrongNetwork = false;
      wrongMint = false;
      highImpact = false;
      preflightFault = "none";
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.startsWith("https://api.jup.ag/swap/v2/order")) {
            orderCounter++;
            lastUnsigned = transactionBytes(orderCounter);
            lastSigned = sign(lastUnsigned);
            return Response.json({
              inputMint: wrongMint ? USDC_MINT : mint,
              outputMint: USDC_MINT,
              inAmount: "1200000000",
              outAmount: "1000000000",
              otherAmountThreshold: "995000000",
              taker: wallet,
              swapMode: "ExactIn",
              slippageBps: 50,
              signatureFeePayer: wallet,
              gasless: false,
              router: "metis",
              transactionVersion: 0,
              transaction: signedProviderOrder ? lastSigned : lastUnsigned,
              lastValidBlockHeight: "1200",
              requestId: "test-order-" + orderCounter,
              priceImpact: highImpact ? 2 : 0.1,
              feeBps: 10,
              signatureFeeLamports: 5000,
              prioritizationFeeLamports: 100000,
              rentFeeLamports: 2039280,
            });
          }
          if (url === "https://api.jup.ag/swap/v2/execute") {
            if (verifyPersistedBeforeDelivery) {
              const bytes = JSON.parse(String(init?.body)).signedTransaction;
              const stored = await pool.query(
                `SELECT status FROM ${table("live_quotes")} WHERE signed_transaction=$1`,
                [bytes],
              );
              expect(stored.rows).toEqual([{ status: "submitted" }]);
            }
            executeCalls++;
            deliveredTransactions.push(
              JSON.parse(String(init?.body)).signedTransaction,
            );
            if (sendFailure) throw new Error("fixture timeout");
            if (missingProviderOrder)
              return Response.json({ status: "Failed", code: -1 });
            return Response.json({ status: "Success" });
          }
          // Every network call is intercepted. These are RPC/provider fixtures, not transactions or observations from mainnet.
          const payload = JSON.parse(String(init?.body));
          let result: unknown;
          switch (payload.method) {
            case "getGenesisHash":
              result = wrongNetwork ? "not-mainnet" : MAINNET_GENESIS;
              break;
            case "sendTransaction": {
              rpcDeliveries.push(payload.params[0]);
              const signed = getTransactionDecoder().decode(
                Buffer.from(payload.params[0], "base64"),
              );
              result = bs58.encode(
                new Uint8Array(Object.values(signed.signatures)[0]!),
              );
              break;
            }
            case "getAccountInfo": {
              const asset = ASSETS.find(
                (asset) => asset.mint === payload.params[0],
              );
              result = {
                value: asset
                  ? {
                      owner: TOKEN_PROGRAM,
                      executable: false,
                      data: {
                        parsed: {
                          type: "mint",
                          info: {
                            decimals: asset.decimals,
                            isInitialized: true,
                          },
                        },
                      },
                    }
                  : null,
              };
              break;
            }
            case "getTokenAccountsByOwner":
              if (
                payload.params[1].programId &&
                payload.params[1].programId !== TOKEN_PROGRAM
              ) {
                result = { value: [] };
                break;
              }
              result = {
                value: (payload.params[1].mint
                  ? [payload.params[1].mint]
                  : [mint, USDC_MINT]
                ).map((mintAddress: string) => ({
                  account: {
                    owner: TOKEN_PROGRAM,
                    data: {
                      parsed: {
                        info: {
                          owner: wallet,
                          mint: mintAddress,
                          state: "initialized",
                          tokenAmount: {
                            amount:
                              mintAddress === USDC_MINT
                                ? "100000000"
                                : "2400000000",
                            decimals: 6,
                          },
                        },
                      },
                    },
                  },
                })),
              };
              break;
            case "getBalance":
              result = { value: 1_000_000_000 };
              break;
            case "simulateTransaction":
              simulatedTransactions.push({
                transaction: payload.params[0],
                sigVerify: payload.params[1].sigVerify,
              });
              result = {
                value: {
                  err: null,
                  preBalances: [1_000_000_000],
                  postBalances: [
                    preflightFault === "native" ? 980_000_000 : 997_855_720,
                  ],
                  preTokenBalances:
                    preflightFault === "missing"
                      ? null
                      : [
                          tokenRow(mint, "2400000000"),
                          tokenRow(USDC_MINT, "100000000"),
                          ...(preflightFault === "unrelated"
                            ? [tokenRow("unrelated-mint", "10")]
                            : []),
                        ],
                  postTokenBalances: [
                    tokenRow(mint, "1200000000"),
                    tokenRow(USDC_MINT, "1100000000"),
                    ...(preflightFault === "unrelated"
                      ? [tokenRow("unrelated-mint", "0")]
                      : []),
                  ],
                },
              };
              break;
            case "getBlockHeight":
              result = blockHeight;
              break;
            case "getSignatureStatuses":
              result = {
                value: [
                  chainMode === "unknown"
                    ? null
                    : {
                        confirmationStatus: "confirmed",
                        err:
                          chainMode === "failed"
                            ? { InstructionError: [0, "Custom"] }
                            : null,
                      },
                ],
              };
              break;
            case "getTransaction":
              result = {
                transaction: [lastSigned, "base64"],
                meta: {
                  err: null,
                  preTokenBalances: [
                    tokenRow(mint, "2400000000"),
                    tokenRow(USDC_MINT, "100000000"),
                  ],
                  postTokenBalances: [
                    tokenRow(
                      mint,
                      chainMode === "bad-deltas" ? "1100000000" : "1200000000",
                    ),
                    tokenRow(USDC_MINT, "1100000000"),
                  ],
                },
              };
              break;
            default:
              throw new Error("Unexpected fixture network method");
          }
          return Response.json({ jsonrpc: "2.0", id: 1, result });
        }),
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("leaves triggered wallet runs awaiting approval without paper debits or submissions", async () => {
      const run = await createLiveRun();
      const state = await readState(run.sessionId);
      expect(state.runs[0].status).toBe("awaiting_approval");
      expect(state.runs[0].executionMode).toBe("wallet");
      expect(state.portfolio!.balances["jupiter-exchange-solana"]).toBe(
        "2400000000",
      );
      expect(state.portfolio!.paperUsdcAtomic).toBe("0");
      expect(executeCalls).toBe(0);
    });

    it("requires real imported verified wallet holdings and live observations before activation", async () => {
      const s = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      const state = await command(s.id, {
        type: "createPlan",
        name: "Bad wallet plan",
        basketId: "speculative",
        signalId: "bitcoin",
        operator: "lte",
        threshold: "90000",
        sellBps: 5000,
        executionMode: "wallet",
      });
      await expect(
        command(s.id, { type: "activate", planId: state.plans[0].id }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("binds each quote to its owner and rejects changed message bytes and invalid signatures", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
        slippageBps: 50,
      });
      const other = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      await expect(
        executeLive(other.id, {
          quoteId: quote.quoteId,
          signedTransaction: lastSigned,
        }),
      ).rejects.toMatchObject({ status: 404 });
      const changed = sign(transactionBytes(200));
      await expect(
        executeLive(run.sessionId, {
          quoteId: quote.quoteId,
          signedTransaction: changed,
        }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        executeLive(run.sessionId, {
          quoteId: quote.quoteId,
          signedTransaction: sign(quote.transactionBase64, nacl.sign.keyPair()),
        }),
      ).rejects.toMatchObject({ status: 401 });
      expect(executeCalls).toBe(0);
    });

    it("reconciles chain token deltas once and makes duplicate execute/reconcile requests idempotent", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
        slippageBps: 50,
      });
      let state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: sign(quote.transactionBase64),
      });
      expect(state.runs[0].items[0]).toMatchObject({
        status: "confirmed",
        confirmedInputAtomic: "1200000000",
        confirmedOutputAtomic: "1000000000",
      });
      expect(state.runs[0].status).toBe("confirmed");
      expect(state.plans[0].status).toBe("completed");
      expect(state.portfolio!.balances["jupiter-exchange-solana"]).toBe(
        "1200000000",
      );
      expect(state.portfolio!.paperUsdcAtomic).toBe("0");
      expect(state.portfolio!.balances["usd-coin"]).toBe("1100000000");
      await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: sign(quote.transactionBase64),
      });
      state = await reconcileLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      expect(executeCalls).toBe(1);
      expect(state.portfolio!.balances["jupiter-exchange-solana"]).toBe(
        "1200000000",
      );
      expect(state.portfolio!.balances["usd-coin"]).toBe("1100000000");
    });

    it("keeps every RPC simulation non-executable and commits the signed outbox before delivery", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
        slippageBps: 50,
      });
      verifyPersistedBeforeDelivery = true;
      const signed = sign(quote.transactionBase64);
      await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: signed,
      });
      expect(simulatedTransactions).toHaveLength(2);
      for (const simulation of simulatedTransactions) {
        expect(simulation).toEqual({
          transaction: quote.transactionBase64,
          sigVerify: false,
        });
        const decoded = getTransactionDecoder().decode(
          Buffer.from(simulation.transaction, "base64"),
        );
        expect(
          Object.values(decoded.signatures).every(
            (signature) => !signature || signature.every((byte) => byte === 0),
          ),
        ).toBe(true);
      }
      expect(deliveredTransactions).toEqual([signed]);
    });

    it("rejects a provider's signed quote before passing it to RPC simulation", async () => {
      const run = await createLiveRun();
      signedProviderOrder = true;
      await expect(
        quoteLive(run.sessionId, {
          runId: run.runId,
          itemId: run.itemId,
          slippageBps: 50,
        }),
      ).rejects.toMatchObject({ status: 502 });
      expect(simulatedTransactions).toEqual([]);
      expect(executeCalls).toBe(0);
    });

    it("never exposes an owner's signed transaction when renewed preflight fails", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
        slippageBps: 50,
      });
      preflightFault = "missing";
      const signed = sign(quote.transactionBase64);
      await expect(
        executeLive(run.sessionId, {
          quoteId: quote.quoteId,
          signedTransaction: signed,
        }),
      ).rejects.toMatchObject({ status: 503 });
      expect(simulatedTransactions).toHaveLength(2);
      expect(
        simulatedTransactions.every((value) => value.transaction !== signed),
      ).toBe(true);
      expect(executeCalls).toBe(0);
      expect(rpcDeliveries).toEqual([]);
      const stored = await pool.query(
        `SELECT status,signed_transaction FROM ${table("live_quotes")} WHERE id=$1`,
        [quote.quoteId],
      );
      expect(stored.rows).toEqual([
        { status: "ready", signed_transaction: null },
      ]);
    });

    it("locks uncertain outcomes against retry/cancel/reset until the original signature reconciles", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
        slippageBps: 50,
      });
      sendFailure = true;
      chainMode = "unknown";
      let state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: sign(quote.transactionBase64),
      });
      expect(state.runs[0].items[0].status).toBe("outcome_unknown");
      await expect(
        command(run.sessionId, { type: "cancel", planId: run.planId }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        command(run.sessionId, { type: "reset" }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        quoteLive(run.sessionId, {
          runId: run.runId,
          itemId: run.itemId,
          slippageBps: 50,
        }),
      ).rejects.toMatchObject({ status: 409 });
      await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: sign(quote.transactionBase64),
      });
      expect(executeCalls).toBe(1);
      chainMode = "confirmed";
      state = await reconcileLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      expect(state.runs[0].items[0].status).toBe("confirmed");
    });

    async function dispatchOnly(quoteId: string) {
      await pool.query(
        `UPDATE ${table("live_quotes")} SET next_dispatch_at=CASE WHEN id=$1 THEN now() ELSE now()+interval '1 day' END
         WHERE status IN ('submitted','outcome_unknown')`,
        [quoteId],
      );
    }

    it("recovers a crash after approval commit and settles without another browser request", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      const signed = sign(quote.transactionBase64);
      chainMode = "unknown";
      // The next pool-level query is delivery claiming; approval uses a checked-out
      // transactional client, so its durable commit has already happened.
      const crash = vi
        .spyOn(pool, "query")
        .mockRejectedValueOnce(new Error("process stopped before delivery"));
      await expect(
        executeLive(run.sessionId, {
          quoteId: quote.quoteId,
          signedTransaction: signed,
        }),
      ).rejects.toThrow("process stopped before delivery");
      crash.mockRestore();
      expect(executeCalls).toBe(0);
      const stored = await pool.query(
        `SELECT status,signed_transaction,transaction_signature FROM ${table("live_quotes")} WHERE id=$1`,
        [quote.quoteId],
      );
      expect(stored.rows[0]).toMatchObject({
        status: "submitted",
        signed_transaction: signed,
      });
      expect(stored.rows[0].transaction_signature).toBeTruthy();
      await dispatchOnly(quote.quoteId);
      expect(await processLiveOutbox(1)).toEqual({ processed: 1 });
      expect(deliveredTransactions).toEqual([signed]);
      expect((await readState(run.sessionId)).runs[0].items[0].status).toBe(
        "outcome_unknown",
      );

      // The owner never reconnects. A later worker cycle observes the original
      // signature and debits its reserved input exactly once.
      chainMode = "confirmed";
      await dispatchOnly(quote.quoteId);
      await processLiveOutbox(1);
      const state = await readState(run.sessionId);
      expect(state.runs[0].items[0].status).toBe("confirmed");
      expect(state.portfolio!.balances["jupiter-exchange-solana"]).toBe(
        "1200000000",
      );
      expect(state.portfolio!.reserved["jupiter-exchange-solana"]).toBe("0");
      expect(executeCalls).toBe(1);
    });

    it("leases recovery between workers and only rebroadcasts the original signed bytes", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      const signed = sign(quote.transactionBase64);
      chainMode = "unknown";
      sendFailure = true;
      await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: signed,
      });
      await dispatchOnly(quote.quoteId);
      const outcomes = await Promise.all([
        processLiveOutbox(1),
        processLiveOutbox(1),
      ]);
      expect(outcomes.reduce((sum, value) => sum + value.processed, 0)).toBe(1);
      expect(deliveredTransactions).toEqual([signed, signed]);
      const stored = await pool.query(
        `SELECT dispatch_attempts,dispatch_lease_token,dispatch_lease_until FROM ${table("live_quotes")} WHERE id=$1`,
        [quote.quoteId],
      );
      expect(stored.rows[0]).toMatchObject({
        dispatch_attempts: 2,
        dispatch_lease_token: null,
        dispatch_lease_until: null,
      });
      expect(
        (await readState(run.sessionId)).portfolio!.reserved[
          "jupiter-exchange-solana"
        ],
      ).toBe("1200000000");
    });

    it("retains unknown reservations after blockhash expiry and later settles the same signature", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      chainMode = "unknown";
      sendFailure = true;
      await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: sign(quote.transactionBase64),
      });
      blockHeight = 1201;
      await dispatchOnly(quote.quoteId);
      await processLiveOutbox(1);
      expect(executeCalls).toBe(1);
      expect(
        (await readState(run.sessionId)).portfolio!.reserved[
          "jupiter-exchange-solana"
        ],
      ).toBe("1200000000");
      await expect(
        quoteLive(run.sessionId, { runId: run.runId, itemId: run.itemId }),
      ).rejects.toMatchObject({ status: 409 });
      chainMode = "confirmed";
      await dispatchOnly(quote.quoteId);
      await processLiveOutbox(1);
      expect((await readState(run.sessionId)).runs[0].items[0].status).toBe(
        "confirmed",
      );
      expect(executeCalls).toBe(1);
    });

    it("keeps legacy approved transactions reconcilable when their signed payload was not retained", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      chainMode = "unknown";
      await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: sign(quote.transactionBase64),
      });
      await pool.query(
        `UPDATE ${table("live_quotes")} SET signed_transaction=NULL WHERE id=$1`,
        [quote.quoteId],
      );
      await dispatchOnly(quote.quoteId);
      await processLiveOutbox(1);
      expect(executeCalls).toBe(1);
      chainMode = "confirmed";
      await dispatchOnly(quote.quoteId);
      await processLiveOutbox(1);
      expect((await readState(run.sessionId)).runs[0].items[0].status).toBe(
        "confirmed",
      );
    });

    it("delivers the exact signed transaction through RPC if Jupiter's cached order expires", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      const signed = sign(quote.transactionBase64);
      missingProviderOrder = true;
      const state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: signed,
      });
      expect(deliveredTransactions).toEqual([signed]);
      expect(rpcDeliveries).toEqual([signed]);
      expect(state.runs[0].items[0].status).toBe("confirmed");
    });

    it("does not treat provider success as a fill when chain evidence is inconsistent", async () => {
      const run = await createLiveRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
        slippageBps: 50,
      });
      chainMode = "bad-deltas";
      const state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: sign(quote.transactionBase64),
      });
      expect(state.runs[0].items[0].status).toBe("outcome_unknown");
      expect(state.portfolio!.balances["jupiter-exchange-solana"]).toBe(
        "2400000000",
      );
    });

    it("permits a fresh quote only after definitive onchain failure", async () => {
      const run = await createLiveRun();
      let quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
        slippageBps: 50,
      });
      chainMode = "failed";
      let state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: sign(quote.transactionBase64),
      });
      expect(state.runs[0].items[0].status).toBe("failed");
      expect(state.portfolio!.balances["jupiter-exchange-solana"]).toBe(
        "2400000000",
      );
      quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
        slippageBps: 50,
      });
      chainMode = "confirmed";
      state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: sign(quote.transactionBase64),
      });
      expect(state.runs[0].status).toBe("confirmed");
    });

    it("rejects wrong network, mint, excessive slippage and price impact before signing", async () => {
      const run = await createLiveRun();
      wrongNetwork = true;
      await expect(
        quoteLive(run.sessionId, {
          runId: run.runId,
          itemId: run.itemId,
          slippageBps: 50,
        }),
      ).rejects.toMatchObject({ status: 409 });
      wrongNetwork = false;
      wrongMint = true;
      await expect(
        quoteLive(run.sessionId, {
          runId: run.runId,
          itemId: run.itemId,
          slippageBps: 50,
        }),
      ).rejects.toMatchObject({ status: 502 });
      wrongMint = false;
      highImpact = true;
      await expect(
        quoteLive(run.sessionId, {
          runId: run.runId,
          itemId: run.itemId,
          slippageBps: 50,
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        quoteLive(run.sessionId, {
          runId: run.runId,
          itemId: run.itemId,
          slippageBps: 301,
        }),
      ).rejects.toBeDefined();
      expect(executeCalls).toBe(0);
    });

    it("fails closed on unavailable simulation evidence, unrelated token debits and excessive native costs", async () => {
      const run = await createLiveRun();
      for (const fault of ["missing", "native", "unrelated"] as const) {
        preflightFault = fault;
        await expect(
          quoteLive(run.sessionId, {
            runId: run.runId,
            itemId: run.itemId,
            slippageBps: 50,
          }),
        ).rejects.toMatchObject({ status: fault === "missing" ? 503 : 409 });
      }
      expect(executeCalls).toBe(0);
      expect((await readState(run.sessionId)).runs[0].status).toBe(
        "awaiting_approval",
      );
    });

    it("derives descriptive labels and keeps identical rules distinct by hidden IDs", async () => {
      const s = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      const fields = {
        type: "createPlan",
        basketId: "speculative",
        signalId: "bitcoin",
        operator: "lte",
        threshold: "90000",
        sellBps: 5000,
      };
      const first = await command(s.id, fields);
      const second = await command(s.id, {
        ...fields,
        name: "Legacy client title",
      });
      expect(first.plans[0].id).not.toBe(second.plans[1].id);
      expect(second.plans.map((plan) => plan.name)).toEqual([
        "BTC ≤ $90,000.00 → Sell 50% of Speculative → USDC",
        "BTC ≤ $90,000.00 → Sell 50% of Speculative → USDC",
      ]);
      expect(second.plans[1].executionMode).toBeUndefined();
      expect(second.runs).toHaveLength(0);
    });

    it("marks paper-mutated wallet snapshots and requires reimport before a live activation", async () => {
      const run = await createLiveRun();
      await command(run.sessionId, { type: "cancel", planId: run.planId });
      let state = await readState(run.sessionId);
      const basketId = state.baskets.at(-1)!.id;
      state = await command(run.sessionId, {
        type: "createPlan",
        name: "Paper copy",
        basketId,
        signalId: "bitcoin",
        operator: "lte",
        threshold: "90000",
        sellBps: 5000,
      });
      await command(run.sessionId, {
        type: "activate",
        planId: state.plans.at(-1)!.id,
      });
      await workerTick();
      state = await readState(run.sessionId);
      expect(state.portfolio!.paperModified).toBe(true);
      expect(state.portfolio!.balances["usd-coin"]).toBe("100000000");
      state = await command(run.sessionId, {
        type: "createPlan",
        name: "Live after paper",
        basketId,
        signalId: "bitcoin",
        operator: "lte",
        threshold: "90000",
        sellBps: 5000,
        executionMode: "wallet",
      });
      const livePlanId = state.plans.at(-1)!.id;
      await expect(
        command(run.sessionId, { type: "activate", planId: livePlanId }),
      ).rejects.toMatchObject({ status: 409 });
      state = await importWallet(run.sessionId);
      expect(state.portfolio!.paperModified).toBe(false);
      expect(state.portfolio!.balances["usd-coin"]).toBe("100000000");
      await expect(
        command(run.sessionId, { type: "activate", planId: livePlanId }),
      ).resolves.toBeDefined();
    });

    it("revalidates live source freshness before resuming wallet monitoring", async () => {
      const run = await createLiveRun();
      await command(run.sessionId, { type: "cancel", planId: run.planId });
      let state = await readState(run.sessionId);
      state.prices.bitcoin.priceUsd = "100000";
      await publishMarketSnapshot(state.prices);
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        run.sessionId,
        JSON.stringify(state),
      ]);
      state = await command(run.sessionId, {
        type: "createPlan",
        name: "Resume live",
        basketId: state.baskets.at(-1)!.id,
        signalId: "bitcoin",
        operator: "lte",
        threshold: "90000",
        sellBps: 5000,
        executionMode: "wallet",
      });
      const planId = state.plans.at(-1)!.id;
      await command(run.sessionId, { type: "activate", planId });
      await command(run.sessionId, { type: "pause", planId });
      state = await readState(run.sessionId);
      state.prices.bitcoin.observedAt = new Date(
        Date.now() - 200000,
      ).toISOString();
      await publishMarketSnapshot(state.prices);
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        run.sessionId,
        JSON.stringify(state),
      ]);
      await expect(
        command(run.sessionId, { type: "resume", planId }),
      ).rejects.toMatchObject({ status: 409 });
    });
  },
);
