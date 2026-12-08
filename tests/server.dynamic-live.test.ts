import "dotenv/config";
import { randomUUID } from "node:crypto";
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import {
  address,
  getCompiledTransactionMessageEncoder,
  getTransactionEncoder,
  getTransactionDecoder,
  type Transaction,
} from "@solana/kit";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { createReplayPrices, type Plan, type ExitRun } from "../src/core";
process.env.DB_SCHEMA = `oskren_dynamic_live_test_${process.pid}`;
const metadata = vi.hoisted(() => vi.fn());
vi.mock("../src/server/solana-data", () => ({ getSolanaToken: metadata }));
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, lockedState, readState } =
  await import("../src/server/session");
const { resolveSolanaToken, SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM } =
  await import("../src/server/token-catalog");
const { quoteLive, executeLive } = await import("../src/server/live");
const { MAINNET_GENESIS, USDC_MINT } =
  await import("../src/server/live-policy");
// Generated fixture keys and mint never leave this mocked provider boundary.
const keys = nacl.sign.keyPair(),
  wallet = bs58.encode(keys.publicKey),
  mint = bs58.encode(new Uint8Array(32).fill(42));
let mintDecimals = 8,
  mintProgram = SPL_TOKEN_PROGRAM,
  frozen = false,
  orders = 0,
  submissions = 0;
let order = {
  inputMint: mint,
  outputMint: USDC_MINT,
  amount: "50000000",
  out: "25000000",
};
function unsigned() {
  const message = getCompiledTransactionMessageEncoder().encode({
    version: 0,
    header: {
      numSignerAccounts: 1,
      numReadonlySignerAccounts: 0,
      numReadonlyNonSignerAccounts: 1,
    },
    staticAccounts: [address(wallet), address(SPL_TOKEN_PROGRAM)],
    lifetimeToken: bs58.encode(new Uint8Array(32).fill(1)),
    instructions: [
      {
        programAddressIndex: 1,
        accountIndices: [0],
        data: new Uint8Array([1]),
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
function signed(value: string) {
  const tx = getTransactionDecoder().decode(Buffer.from(value, "base64"));
  return Buffer.from(
    getTransactionEncoder().encode({
      ...tx,
      signatures: {
        [wallet]: nacl.sign.detached(
          new Uint8Array(tx.messageBytes),
          keys.secretKey,
        ),
      },
    } as Transaction),
  ).toString("base64");
}
function row(token: string, amount: string) {
  return {
    owner: wallet,
    mint: token,
    accountIndex: token === mint ? 1 : 2,
    uiTokenAmount: { amount, decimals: token === mint ? 8 : 6 },
  };
}
async function prepared() {
  const asset = await resolveSolanaToken(mint);
  const session = await getSession(
    new Request("http://localhost:3000/api/state"),
  );
  const planId = randomUUID(),
    runId = randomUUID(),
    itemId = randomUUID(),
    now = new Date().toISOString();
  await lockedState(session.id, async (state) => {
    state.assets.push(asset);
    state.walletAddress = wallet;
    state.walletImport = { id: randomUUID(), address: wallet, status: "ready" };
    state.market = { mode: "live", updatedAt: now };
    state.prices = createReplayPrices();
    for (const p of Object.values(state.prices)) p.source = "coingecko";
    state.portfolio = {
      id: randomUUID(),
      snapshotAt: now,
      source: "wallet",
      walletAddress: wallet,
      paperModified: false,
      balances: { [asset.id]: "100000000", "usd-coin": "0" },
      reserved: { [asset.id]: "50000000" },
      paperUsdcAtomic: "0",
    };
    const plan: Plan = {
      id: planId,
      name: "Dynamic eight-decimal fixture",
      signalId: "bitcoin",
      operator: "lte",
      threshold: "100000",
      direction: "exit",
      executionMode: "wallet",
      basketId: "dynamic-fixture",
      basketVersion: 1,
      sellBps: 5000,
      status: "triggered",
      createdAt: now,
      updatedAt: now,
      allocations: [
        {
          assetId: asset.id,
          allocatedAtomic: "100000000",
          saleAtomic: "50000000",
        },
      ],
      runId,
    };
    const run: ExitRun = {
      id: runId,
      planId,
      executionMode: "wallet",
      walletAddress: wallet,
      direction: "exit",
      status: "awaiting_approval",
      trigger: {
        outcome: "true",
        reason: "Synthetic fixture only",
        evaluatedAt: now,
      },
      createdAt: now,
      updatedAt: now,
      items: [
        {
          id: itemId,
          assetId: asset.id,
          quantityAtomic: "50000000",
          status: "awaiting_approval",
          attempts: [],
        },
      ],
    };
    state.plans.push(plan);
    state.runs.push(run);
  });
  return { sessionId: session.id, runId, itemId, assetId: asset.id };
}
describe.skipIf(!process.env.DATABASE_URL)(
  "dynamic classic SPL eight-decimal live guards — synthetic providers only",
  () => {
    beforeAll(() => migrate());
    afterAll(async () => {
      await pool.query(
        `DROP SCHEMA ${table("sessions").split(".")[0]} CASCADE`,
      );
      await pool.end();
    });
    beforeEach(() => {
      mintDecimals = 8;
      mintProgram = SPL_TOKEN_PROGRAM;
      frozen = false;
      orders = 0;
      submissions = 0;
      metadata.mockReset().mockResolvedValue({
        mint,
        name: "Eight decimal test token",
        symbol: "DYN8",
      });
      vi.stubEnv("SOLANA_RPC_URL", "https://rpc.example.test");
      vi.stubEnv("HELIUS_API_KEY", "");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input, init) => {
          const url = String(input);
          if (url.startsWith("https://api.jup.ag/swap/v2/order")) {
            orders++;
            const params = new URL(url).searchParams;
            order = {
              inputMint: params.get("inputMint")!,
              outputMint: params.get("outputMint")!,
              amount: params.get("amount")!,
              out: "25000000",
            };
            return Response.json({
              inputMint: order.inputMint,
              outputMint: order.outputMint,
              inAmount: order.amount,
              outAmount: order.out,
              otherAmountThreshold: "24875000",
              taker: wallet,
              swapMode: "ExactIn",
              slippageBps: 50,
              signatureFeePayer: wallet,
              gasless: false,
              router: "metis",
              transactionVersion: 0,
              transaction: unsigned(),
              lastValidBlockHeight: "1200",
              requestId: "synthetic-dynamic-order",
              priceImpact: 0.1,
              feeBps: 10,
              signatureFeeLamports: 5000,
              prioritizationFeeLamports: 100000,
              rentFeeLamports: 0,
            });
          }
          if (url === "https://api.jup.ag/swap/v2/execute") {
            submissions++;
            return Response.json({ status: "Success" });
          }
          if (url !== "https://rpc.example.test/")
            throw new Error("Unmocked external request is forbidden");
          const { method, params } = JSON.parse(String(init?.body));
          let result: unknown;
          if (method === "getGenesisHash") result = MAINNET_GENESIS;
          else if (method === "getAccountInfo")
            result = {
              value: {
                owner: params[0] === mint ? mintProgram : SPL_TOKEN_PROGRAM,
                executable: false,
                data: {
                  parsed: {
                    type: "mint",
                    info: {
                      decimals: params[0] === mint ? mintDecimals : 6,
                      isInitialized: true,
                    },
                  },
                },
              },
            };
          else if (method === "getBalance") result = { value: 1000000000 };
          else if (method === "getTokenAccountsByOwner")
            result = {
              value: [
                {
                  account: {
                    owner: SPL_TOKEN_PROGRAM,
                    data: {
                      parsed: {
                        type: "account",
                        info: {
                          owner: wallet,
                          mint: params[1].mint,
                          state: frozen ? "frozen" : "initialized",
                          tokenAmount: {
                            amount: "100000000",
                            decimals: params[1].mint === mint ? 8 : 6,
                          },
                        },
                      },
                    },
                  },
                },
              ],
            };
          else if (method === "getBlockHeight") result = 1000;
          else if (method === "simulateTransaction")
            result = {
              value: {
                err: null,
                preBalances: [1000000000],
                postBalances: [999895000],
                preTokenBalances: [
                  row(order.inputMint, "100000000"),
                  row(order.outputMint, "0"),
                ],
                postTokenBalances: [
                  row(
                    order.inputMint,
                    (100000000n - BigInt(order.amount)).toString(),
                  ),
                  row(order.outputMint, order.out),
                ],
              },
            };
          else if (method === "getSignatureStatuses")
            result = { value: [null] };
          else throw new Error("Unmocked RPC method is forbidden");
          return Response.json({ result });
        }),
      );
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });
    it("quotes the exact eight-decimal frozen amount and records uncertainty instead of a fabricated provider fill", async () => {
      const fixture = await prepared();
      const quote = await quoteLive(fixture.sessionId, {
        runId: fixture.runId,
        itemId: fixture.itemId,
      });
      expect(quote.inputMint).toBe(mint);
      expect(quote.inputAmount).toBe("50000000");
      expect(quote.outputAssetId).toBe("usd-coin");
      const state = await executeLive(fixture.sessionId, {
        quoteId: quote.quoteId,
        signedTransaction: signed(quote.transactionBase64),
      });
      expect(submissions).toBe(1);
      expect(state.runs[0].items[0].status).toBe("outcome_unknown");
      expect(state.portfolio!.balances[fixture.assetId]).toBe("100000000");
      expect(state.portfolio!.reserved[fixture.assetId]).toBe("50000000");
    });
    it.each(["decimals", "program", "frozen"])(
      "rejects changed %s before requesting a quote",
      async (fault) => {
        const fixture = await prepared();
        if (fault === "decimals") mintDecimals = 9;
        if (fault === "program") mintProgram = TOKEN_2022_PROGRAM;
        if (fault === "frozen") frozen = true;
        await expect(
          quoteLive(fixture.sessionId, {
            runId: fixture.runId,
            itemId: fixture.itemId,
          }),
        ).rejects.toThrow();
        expect(orders).toBe(0);
        expect(submissions).toBe(0);
      },
    );
    it.each(["decimals", "program", "frozen"])(
      "rechecks %s after the quote and refuses submission",
      async (fault) => {
        const fixture = await prepared();
        const quote = await quoteLive(fixture.sessionId, {
          runId: fixture.runId,
          itemId: fixture.itemId,
        });
        if (fault === "decimals") mintDecimals = 9;
        if (fault === "program") mintProgram = TOKEN_2022_PROGRAM;
        if (fault === "frozen") frozen = true;
        await expect(
          executeLive(fixture.sessionId, {
            quoteId: quote.quoteId,
            signedTransaction: signed(quote.transactionBase64),
          }),
        ).rejects.toThrow();
        expect(submissions).toBe(0);
        const state = await readState(fixture.sessionId);
        expect(state.runs[0].items[0].status).toBe("awaiting_approval");
        expect(state.portfolio!.reserved[fixture.assetId]).toBe("50000000");
      },
    );
  },
);
