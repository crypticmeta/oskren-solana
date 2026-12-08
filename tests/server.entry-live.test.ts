import "dotenv/config";
import { randomUUID } from "node:crypto";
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
import {
  ASSETS,
  createReplayPrices,
  type ExitRun,
  type Plan,
} from "../src/core";

process.env.DB_SCHEMA = `oskren_entry_live_test_${process.pid}`;
const { publishMarketSnapshot } = await import("../src/server/market-snapshot");
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, readState } = await import("../src/server/session");
const { command } = await import("../src/server/commands");
const { workerTick } = await import("../src/server/engine");
const { quoteLive, executeLive, reconcileLive } =
  await import("../src/server/live");
const { USDC_MINT, TOKEN_PROGRAM } = await import("../src/server/live-policy");

const keys = nacl.sign.keyPair();
const wallet = bs58.encode(keys.publicKey);
const jupId = "jupiter-exchange-solana";
const jupMint = ASSETS.find((asset) => asset.id === jupId)!.mint!;
let availableUsdc = 100_000_000n;
let outputAmount = "50000000";
let executeCalls = 0;
let orderCalls = 0;
let sequence = 0;
let chainMode: "confirmed" | "unknown" | "failed" | "bad-output" | "unrelated" =
  "confirmed";
let preflightFault: "none" | "input" | "output" | "unrelated" | "native" =
  "none";
let wrongOutput = false;
let genesisHash = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
let lastOrder: {
  inputMint: string;
  outputMint: string;
  amount: string;
  outAmount: string;
  unsigned: string;
  signed: string;
};

function transactionBytes() {
  const marker = ++sequence;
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
function sign(unsigned: string) {
  const decoded = getTransactionDecoder().decode(
    Buffer.from(unsigned, "base64"),
  );
  const signature = nacl.sign.detached(
    new Uint8Array(decoded.messageBytes),
    keys.secretKey,
  );
  return Buffer.from(
    getTransactionEncoder().encode({
      ...decoded,
      signatures: { [wallet]: signature },
    } as Transaction),
  ).toString("base64");
}
function tokenRow(mint: string, amount: string) {
  return {
    owner: wallet,
    mint,
    accountIndex: mint === USDC_MINT ? 1 : 2,
    uiTokenAmount: {
      amount,
      decimals: ASSETS.find((asset) => asset.mint === mint)?.decimals || 6,
    },
  };
}
function deltas(fault: typeof preflightFault | "bad-output" = "none") {
  const debit = BigInt(lastOrder.amount) + (fault === "input" ? 1n : 0n);
  const output =
    fault === "output" || fault === "bad-output" ? "1" : lastOrder.outAmount;
  return {
    preTokenBalances: [
      tokenRow(lastOrder.inputMint, availableUsdc.toString()),
      tokenRow(lastOrder.outputMint, "0"),
      ...(fault === "unrelated" ? [tokenRow("unrelated-mint", "10")] : []),
    ],
    postTokenBalances: [
      tokenRow(lastOrder.inputMint, (availableUsdc - debit).toString()),
      tokenRow(lastOrder.outputMint, output),
      ...(fault === "unrelated" ? [tokenRow("unrelated-mint", "0")] : []),
    ],
  };
}

async function entryRun(targets = [jupId], amount = "25000000") {
  const session = await getSession(
    new Request("http://localhost:3000/api/state"),
  );
  const state = await readState(session.id);
  const now = new Date().toISOString();
  state.walletAddress = wallet;
  state.walletImport = { id: randomUUID(), address: wallet, status: "ready" };
  state.market = { mode: "live", updatedAt: now };
  state.prices = createReplayPrices();
  for (const observation of Object.values(state.prices))
    observation.source = "coingecko";
  state.portfolio = {
    id: randomUUID(),
    snapshotAt: now,
    source: "wallet",
    walletAddress: wallet,
    paperModified: false,
    balances: { "usd-coin": availableUsdc.toString() },
    reserved: {
      "usd-coin": (BigInt(amount) * BigInt(targets.length)).toString(),
    },
    paperUsdcAtomic: "0",
  };
  const runId = randomUUID();
  const plan: Plan = {
    id: randomUUID(),
    name: "Synthetic entry fixture",
    basketId: "entry-fixture",
    basketVersion: 1,
    direction: "entry",
    budgetUsdc: (
      Number(BigInt(amount) * BigInt(targets.length)) / 1e6
    ).toString(),
    executionMode: "wallet",
    signalId: "bitcoin",
    operator: "lte",
    threshold: "90000",
    sellBps: 5000,
    status: "triggered",
    createdAt: now,
    updatedAt: now,
    runId,
    allocations: targets.map((assetId) => ({
      assetId,
      inputAssetId: "usd-coin",
      allocatedAtomic: amount,
      saleAtomic: amount,
    })),
  };
  const run: ExitRun = {
    id: runId,
    planId: plan.id,
    direction: "entry",
    executionMode: "wallet",
    dataSource: "live",
    walletAddress: wallet,
    status: "awaiting_approval",
    createdAt: now,
    updatedAt: now,
    trigger: {
      outcome: "true",
      reason: "Synthetic trigger fixture",
      evaluatedAt: now,
    },
    items: targets.map((assetId) => ({
      id: randomUUID(),
      assetId,
      inputAssetId: "usd-coin",
      quantityAtomic: amount,
      status: "awaiting_approval",
      attempts: [],
    })),
  };
  state.plans = [plan];
  state.runs = [run];
  await publishMarketSnapshot(state.prices);
  await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
    session.id,
    JSON.stringify(state),
  ]);
  return {
    sessionId: session.id,
    runId,
    itemId: run.items[0].id,
    secondItemId: run.items[1]?.id,
  };
}

describe.skipIf(!process.env.DATABASE_URL)(
  "wallet-approved USDC entry swaps",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
      await pool.end();
    });
    beforeEach(() => {
      availableUsdc = 100_000_000n;
      outputAmount = "50000000";
      executeCalls = 0;
      orderCalls = 0;
      chainMode = "confirmed";
      preflightFault = "none";
      wrongOutput = false;
      genesisHash = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
      // All provider and RPC requests are intercepted. Nothing is broadcast.
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.startsWith("https://api.jup.ag/swap/v2/order")) {
            orderCalls++;
            const params = new URL(url).searchParams;
            const unsigned = transactionBytes();
            lastOrder = {
              inputMint: params.get("inputMint")!,
              outputMint: params.get("outputMint")!,
              amount: params.get("amount")!,
              outAmount: outputAmount,
              unsigned,
              signed: sign(unsigned),
            };
            return Response.json({
              inputMint: lastOrder.inputMint,
              outputMint: wrongOutput ? USDC_MINT : lastOrder.outputMint,
              inAmount: lastOrder.amount,
              outAmount: outputAmount,
              otherAmountThreshold: (
                (BigInt(outputAmount) * 9950n) /
                10000n
              ).toString(),
              taker: wallet,
              swapMode: "ExactIn",
              slippageBps: 50,
              signatureFeePayer: wallet,
              gasless: false,
              router: "metis",
              transactionVersion: 0,
              transaction: unsigned,
              lastValidBlockHeight: "1200",
              requestId: "entry-fixture-" + sequence,
              priceImpact: 0.1,
              feeBps: 10,
              signatureFeeLamports: 5000,
              prioritizationFeeLamports: 100000,
              rentFeeLamports: 2039280,
            });
          }
          if (url === "https://api.jup.ag/swap/v2/execute") {
            executeCalls++;
            return Response.json({ status: "Success" });
          }
          const payload = JSON.parse(String(init?.body));
          let result: unknown;
          switch (payload.method) {
            case "getGenesisHash":
              result = genesisHash;
              break;
            case "getBalance":
              result = { value: 1_000_000_000 };
              break;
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
                  : [USDC_MINT]
                ).map((mint: string) => ({
                  account: {
                    owner: TOKEN_PROGRAM,
                    data: {
                      parsed: {
                        info: {
                          owner: wallet,
                          mint,
                          state: "initialized",
                          tokenAmount: {
                            amount: availableUsdc.toString(),
                            decimals: 6,
                          },
                        },
                      },
                    },
                  },
                })),
              };
              break;
            case "getBlockHeight":
              result = 1000;
              break;
            case "simulateTransaction":
              result = {
                value: {
                  err: null,
                  preBalances: [1_000_000_000],
                  postBalances: [
                    preflightFault === "native" ? 980_000_000 : 997_855_720,
                  ],
                  ...deltas(preflightFault),
                },
              };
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
                transaction: [lastOrder.signed, "base64"],
                meta: {
                  err: null,
                  ...deltas(
                    chainMode === "bad-output"
                      ? "bad-output"
                      : chainMode === "unrelated"
                        ? "unrelated"
                        : "none",
                  ),
                },
              };
              break;
            default:
              throw new Error("Unexpected fixture request");
          }
          return Response.json({ jsonrpc: "2.0", id: 1, result });
        }),
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("accepts the complete mainnet genesis hash returned by an RPC provider", async () => {
      // Deliberately literal: importing the implementation constant here hid a
      // previous comparison against CAIP-2's truncated reference.
      genesisHash = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
      const run = await entryRun();
      await expect(
        quoteLive(run.sessionId, { runId: run.runId, itemId: run.itemId }),
      ).resolves.toMatchObject({ inputMint: USDC_MINT, outputMint: jupMint });
    });

    it.each([
      ["truncated CAIP reference", "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"],
      ["Devnet", "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"],
    ])(
      "rejects the %s value as RPC mainnet identity",
      async (_label, returnedHash) => {
        genesisHash = returnedHash;
        const run = await entryRun();
        await expect(
          quoteLive(run.sessionId, { runId: run.runId, itemId: run.itemId }),
        ).rejects.toMatchObject({ status: 409 });
        expect(orderCalls).toBe(0);
        expect(executeCalls).toBe(0);
      },
    );

    it("approves and reconciles both frozen directions for one same-token rule without repeating either swap", async () => {
      const fixture = await entryRun();
      let state = await readState(fixture.sessionId);
      const plan = state.plans[0];
      const run = state.runs[0];
      plan.direction = "both";
      plan.entryBasketId = plan.basketId;
      plan.entryBasketVersion = 1;
      run.direction = "both";
      plan.allocations[0].direction = "entry";
      run.items[0].direction = "entry";
      const buyId = run.items[0].id;
      plan.allocations.unshift({
        assetId: jupId,
        direction: "exit",
        allocatedAtomic: "100000000",
        saleAtomic: "25000000",
      });
      run.items.unshift({
        id: randomUUID(),
        assetId: jupId,
        direction: "exit",
        quantityAtomic: "25000000",
        status: "awaiting_approval",
        attempts: [],
      });
      state.portfolio!.balances[jupId] = "100000000";
      state.portfolio!.reserved[jupId] = "25000000";
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        fixture.sessionId,
        JSON.stringify(state),
      ]);
      for (const item of run.items) {
        const quote = await quoteLive(fixture.sessionId, {
          runId: run.id,
          itemId: item.id,
        });
        expect(quote.direction).toBe(item.direction);
        expect(quote.inputMint).toBe(item.id === buyId ? USDC_MINT : jupMint);
        expect(executeCalls).toBe(item.id === buyId ? 1 : 0);
        state = await executeLive(fixture.sessionId, {
          quoteId: quote.quoteId,
          signedTransaction: lastOrder.signed,
        });
        await executeLive(fixture.sessionId, {
          quoteId: quote.quoteId,
          signedTransaction: lastOrder.signed,
        });
      }
      expect(executeCalls).toBe(2);
      expect(state.plans).toHaveLength(1);
      expect(state.runs).toHaveLength(1);
      expect(state.runs[0].status).toBe("confirmed");
      expect(
        state.runs[0].items.every((item) => item.status === "confirmed"),
      ).toBe(true);
      expect(state.portfolio!.balances[jupId]).toBe("125000000");
      expect(state.portfolio!.balances["usd-coin"]).toBe("125000000");
      expect(state.portfolio!.reserved[jupId]).toBe("0");
      expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
      await expect(
        quoteLive(fixture.sessionId, { runId: run.id, itemId: buyId }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("binds USDC input and frozen target, and credits actual target tokens once after confirmation", async () => {
      const run = await entryRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      expect(quote).toMatchObject({
        direction: "entry",
        inputAssetId: "usd-coin",
        outputAssetId: jupId,
        inputMint: USDC_MINT,
        outputMint: jupMint,
        inputAmount: "25000000",
        outAmount: "50000000",
      });
      expect(executeCalls).toBe(0);
      let state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: lastOrder.signed,
      });
      expect(state.portfolio!.balances).toMatchObject({
        "usd-coin": "75000000",
        [jupId]: "50000000",
      });
      expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
      expect(state.portfolio!.paperUsdcAtomic).toBe("0");
      expect(state.runs[0].items[0]).toMatchObject({
        status: "confirmed",
        confirmedInputAtomic: "25000000",
        confirmedOutputAtomic: "50000000",
        receivedAtomic: "50000000",
      });
      expect(state.runs[0].items[0].proceedsUsdcAtomic).toBeUndefined();
      expect(state.runs[0].items[0].attempts.at(-1)).toMatchObject({
        spentUsdcAtomic: "25000000",
        receivedAtomic: "50000000",
      });
      await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: lastOrder.signed,
      });
      state = await reconcileLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      expect(executeCalls).toBe(1);
      expect(state.portfolio!.balances[jupId]).toBe("50000000");
    });

    it("spends each basket share from one USDC reservation without reserving or debiting target holdings", async () => {
      const run = await entryRun([jupId, "bonk"]);
      let quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      let state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: lastOrder.signed,
      });
      expect(state.portfolio!.reserved).toEqual({ "usd-coin": "25000000" });
      expect(state.runs[0].items[1].status).toBe("awaiting_approval");
      quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.secondItemId,
      });
      expect(quote.outputAssetId).toBe("bonk");
      state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: lastOrder.signed,
      });
      expect(state.portfolio!.balances).toMatchObject({
        "usd-coin": "50000000",
        [jupId]: "50000000",
        bonk: "50000000",
      });
      expect(state.portfolio!.reserved).toEqual({ "usd-coin": "0" });
      expect(state.runs[0].status).toBe("confirmed");
      expect(executeCalls).toBe(2);
    });

    it("caps entry by USDC input rather than target token atomic output", async () => {
      outputAmount = "25000000000";
      const run = await entryRun();
      await expect(
        quoteLive(run.sessionId, { runId: run.runId, itemId: run.itemId }),
      ).resolves.toMatchObject({
        inputAmount: "25000000",
        outAmount: outputAmount,
      });
      availableUsdc = 20_000_000_000n;
      const excessive = await entryRun([jupId], "10000000001");
      const before = orderCalls;
      await expect(
        quoteLive(excessive.sessionId, {
          runId: excessive.runId,
          itemId: excessive.itemId,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(orderCalls).toBe(before);
    });

    it("rechecks fresh real USDC before submission without spending a target balance or broadcasting", async () => {
      const run = await entryRun();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      availableUsdc = 1n;
      await expect(
        executeLive(run.sessionId, {
          quoteId: quote.quoteId,
          signedTransaction: lastOrder.signed,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(executeCalls).toBe(0);
      expect(
        (await readState(run.sessionId)).portfolio!.reserved["usd-coin"],
      ).toBe("25000000");
    });

    it("keeps uncertain basket entry submissions locked and preserves USDC until the original signature reconciles", async () => {
      const run = await entryRun([jupId, "bonk"]);
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      chainMode = "unknown";
      let state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: lastOrder.signed,
      });
      expect(state.portfolio!.balances["usd-coin"]).toBe("100000000");
      expect(state.portfolio!.reserved["usd-coin"]).toBe("50000000");
      expect(state.runs[0].items[0].status).toBe("outcome_unknown");
      await expect(
        quoteLive(run.sessionId, {
          runId: run.runId,
          itemId: run.secondItemId,
        }),
      ).rejects.toMatchObject({ status: 409 });
      await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: lastOrder.signed,
      });
      expect(executeCalls).toBe(1);
      chainMode = "confirmed";
      state = await reconcileLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      expect(state.portfolio!.reserved["usd-coin"]).toBe("25000000");
      expect(state.portfolio!.balances[jupId]).toBe("50000000");
    });

    it("requires a definitive failure before requesting a replacement quote", async () => {
      const run = await entryRun();
      let quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      chainMode = "failed";
      let state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: lastOrder.signed,
      });
      expect(state.portfolio!.balances["usd-coin"]).toBe("100000000");
      expect(state.portfolio!.reserved["usd-coin"]).toBe("25000000");
      expect(state.runs[0].items[0].status).toBe("failed");
      quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      chainMode = "confirmed";
      state = await executeLive(run.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: lastOrder.signed,
      });
      expect(state.portfolio!.balances["usd-coin"]).toBe("75000000");
      expect(state.portfolio!.balances[jupId]).toBe("50000000");
    });

    it("rejects incorrect output mint, extra input debit, insufficient output, unrelated debits and excessive SOL before sending", async () => {
      const run = await entryRun();
      wrongOutput = true;
      await expect(
        quoteLive(run.sessionId, { runId: run.runId, itemId: run.itemId }),
      ).rejects.toMatchObject({ status: 502 });
      wrongOutput = false;
      for (const fault of ["input", "output", "unrelated", "native"] as const) {
        preflightFault = fault;
        await expect(
          quoteLive(run.sessionId, { runId: run.runId, itemId: run.itemId }),
        ).rejects.toMatchObject({ status: 409 });
      }
      expect(executeCalls).toBe(0);
    });

    it("does not credit entry tokens when confirmed chain output or unrelated-token evidence disagrees", async () => {
      for (const outcome of ["bad-output", "unrelated"] as const) {
        chainMode = "confirmed";
        const run = await entryRun();
        const quote = await quoteLive(run.sessionId, {
          runId: run.runId,
          itemId: run.itemId,
        });
        chainMode = outcome;
        const state = await executeLive(run.sessionId, {
          quoteId: quote.quoteId,
          signedTransaction: lastOrder.signed,
        });
        expect(state.runs[0].items[0].status).toBe("outcome_unknown");
        expect(state.portfolio!.balances["usd-coin"]).toBe("100000000");
        expect(state.portfolio!.balances[jupId]).toBeUndefined();
        expect(state.portfolio!.reserved["usd-coin"]).toBe("25000000");
      }
    });

    it.each(["asset", "basket"] as const)(
      "freezes and executes a real-wallet %s Entry through the command and worker boundaries",
      async (targetType) => {
        const seeded = await entryRun();
        let state = await readState(seeded.sessionId);
        state.plans = [];
        state.runs = [];
        state.portfolio!.reserved = {};
        state.prices.bitcoin.priceUsd = "80000";
        state.baskets = [
          {
            id: "entry-targets",
            name: "Entry targets",
            version: 1,
            assetIds: [jupId, "bonk", "dogwifcoin"],
            createdAt: new Date().toISOString(),
          },
        ];
        await publishMarketSnapshot(state.prices);
        await pool.query(
          `UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`,
          [seeded.sessionId, JSON.stringify(state)],
        );
        state = await command(seeded.sessionId, {
          type: "createPlan",
          basketId: targetType === "asset" ? "token:" + jupId : "entry-targets",
          direction: "entry",
          budgetUsdc: "30",
          executionMode: "wallet",
          signalId: "bitcoin",
          operator: "lte",
          threshold: "90000",
          sellBps: 5000,
        });
        const planId = state.plans[0].id;
        state = await command(seeded.sessionId, { type: "activate", planId });
        expect(state.plans[0].allocations).toHaveLength(
          targetType === "asset" ? 1 : 3,
        );
        expect(
          state.plans[0].allocations.every(
            (allocation) => allocation.inputAssetId === "usd-coin",
          ),
        ).toBe(true);
        expect(state.portfolio!.reserved["usd-coin"]).toBe("30000000");
        expect(executeCalls).toBe(0);
        await workerTick();
        state = await readState(seeded.sessionId);
        const run = state.runs[0];
        expect(run.direction).toBe("entry");
        expect(
          run.items.every(
            (item) =>
              item.status === "awaiting_approval" &&
              item.inputAssetId === "usd-coin",
          ),
        ).toBe(true);
        const item = run.items[0];
        const quote = await quoteLive(seeded.sessionId, {
          runId: run.id,
          itemId: item.id,
        });
        state = await executeLive(seeded.sessionId, {
          quoteId: quote.quoteId,
          signedTransaction: lastOrder.signed,
        });
        expect(state.runs[0].items[0].status).toBe("confirmed");
        expect(state.portfolio!.balances["usd-coin"]).toBe(
          (100_000_000n - BigInt(item.quantityAtomic)).toString(),
        );
        expect(state.portfolio!.reserved["usd-coin"]).toBe(
          (30_000_000n - BigInt(item.quantityAtomic)).toString(),
        );
        expect(executeCalls).toBe(1);
      },
    );

    it("cannot accept client-selected mints or submit a stored quote that no longer matches the frozen input", async () => {
      const run = await entryRun();
      await expect(
        quoteLive(run.sessionId, {
          runId: run.runId,
          itemId: run.itemId,
          outputMint: USDC_MINT,
        }),
      ).rejects.toBeDefined();
      const quote = await quoteLive(run.sessionId, {
        runId: run.runId,
        itemId: run.itemId,
      });
      await pool.query(
        `UPDATE ${table("live_quotes")} SET payload=jsonb_set(payload,'{inputAmount}','"25000001"'::jsonb) WHERE id=$1`,
        [quote.quoteId],
      );
      await expect(
        executeLive(run.sessionId, {
          quoteId: quote.quoteId,
          signedTransaction: lastOrder.signed,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(executeCalls).toBe(0);
    });
  },
);
