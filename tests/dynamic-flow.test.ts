import "dotenv/config";
import bs58 from "bs58";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createReplayPrices } from "../src/core";
import type { FlowGraph } from "../src/core/flow";
process.env.DB_SCHEMA = `oskren_dynamic_flow_test_${process.pid}`;
process.env.ALLOW_REPLAY_FIXTURES = "false";
const boundary = vi.hoisted(() => ({
  rpc: vi.fn(),
  metadata: vi.fn(),
  prices: vi.fn(),
}));
vi.mock("../src/server/wallet", async (original) => ({
  ...(await original<typeof import("../src/server/wallet")>()),
  solanaRpc: boundary.rpc,
}));
vi.mock("../src/server/solana-data", () => ({
  getSolanaToken: boundary.metadata,
  fetchSolanaTokenPrices: boundary.prices,
}));
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, readState, lockedState } =
  await import("../src/server/session");
const { command, commandSchema } = await import("../src/server/commands");
const { evaluateSession, processQueuedJobs } =
  await import("../src/server/engine");
const { publishMarketSnapshot } = await import("../src/server/market-snapshot");
const { MAINNET_GENESIS } = await import("../src/server/live-policy");
const { SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM } =
  await import("../src/server/token-catalog");
const mint = bs58.encode(new Uint8Array(32).fill(71));
const unsupportedMint = bs58.encode(new Uint8Array(32).fill(72));
const unknownMint = bs58.encode(new Uint8Array(32).fill(73));
const assetId = `solana:${mint}`;
function prices() {
  const now = new Date().toISOString();
  return {
    ...Object.fromEntries(
      Object.entries(createReplayPrices()).map(([id, p]) => [
        id,
        { ...p, source: "coingecko" as const },
      ]),
    ),
    [assetId]: {
      assetId,
      priceUsd: "2",
      observedAt: now,
      fetchedAt: now,
      source: "coingecko" as const,
    },
  };
}
function graph(target = assetId): FlowGraph {
  return {
    version: 1,
    nodes: [
      { id: "signal", type: "signal", assetId },
      { id: "condition", type: "condition", operator: "gte", threshold: "1" },
      { id: "buy", type: "buy", assetIds: [target], budgetUsdc: "10.000001" },
    ],
    edges: [
      { id: "s-c", source: "signal", target: "condition" },
      { id: "c-b", source: "condition", target: "buy" },
    ],
  };
}
async function session() {
  return getSession(new Request("http://localhost:3000/api/state"));
}
async function registered() {
  const current = await session();
  await command(current.id, { type: "registerToken", mint });
  return current;
}
describe.skipIf(!process.env.DATABASE_URL)(
  "dynamic token flow end to end without transaction signing",
  () => {
    beforeAll(async () => {
      await migrate();
      await publishMarketSnapshot(prices());
    });
    afterAll(async () => {
      await pool.query(
        `DROP SCHEMA ${table("sessions").split(".")[0]} CASCADE`,
      );
      await pool.end();
    });
    beforeEach(() => {
      boundary.rpc
        .mockReset()
        .mockImplementation(async (method: string, params: unknown[]) => {
          if (method === "getGenesisHash") return MAINNET_GENESIS;
          if (method === "getAccountInfo")
            return {
              value: {
                owner:
                  params[0] === unsupportedMint
                    ? TOKEN_2022_PROGRAM
                    : SPL_TOKEN_PROGRAM,
                executable: false,
                data: {
                  parsed: {
                    type: "mint",
                    info: {
                      isInitialized: true,
                      decimals: 8,
                      extensions:
                        params[0] === unsupportedMint
                          ? [{ extension: "transferHook" }]
                          : [],
                    },
                  },
                },
              },
            };
          throw new Error(`Unexpected RPC method ${method}`);
        });
      boundary.metadata
        .mockReset()
        .mockImplementation(async (value: string) => ({
          mint: value,
          name: "Independent token",
          symbol: "DYN",
          decimals: 1,
          imageUrl: "https://assets.geckoterminal.com/dyn.png",
        }));
      boundary.prices.mockReset().mockImplementation(async () => prices());
    });
    it("registers authoritative identity, reloads persisted catalog, buys and settles using a fresh dynamic signal", async () => {
      const current = await registered();
      let state = await readState(current.id);
      const asset = state.assets.find((item) => item.id === assetId)!;
      expect(asset).toMatchObject({
        id: assetId,
        mint,
        decimals: 8,
        canSell: true,
        name: "Independent token",
      });
      expect(state.prices[assetId]?.priceUsd).toBe("2");
      // Persisted display metadata is not an authority for token precision or identity.
      await lockedState(current.id, async (value) => {
        value.assets = value.assets.map((item) =>
          item.id === assetId
            ? { ...item, decimals: 1, symbol: "FORGED" }
            : item,
        );
      });
      state = await readState(current.id);
      expect(state.assets.find((item) => item.id === assetId)).toMatchObject({
        decimals: 8,
        symbol: "DYN",
      });
      state = await command(current.id, {
        type: "createFlowPlan",
        flow: graph(),
        executionMode: "paper",
      });
      const planId = state.plans[0].id;
      expect(state.plans[0].flow).toEqual(graph());
      expect(state.plans[0].name).toContain("DYN");
      state = await command(current.id, { type: "activate", planId });
      expect(state.portfolio!.reserved["usd-coin"]).toBe("10000001");
      await publishMarketSnapshot(prices());
      await evaluateSession(current.id, prices());
      await processQueuedJobs();
      state = await readState(current.id);
      expect(state.runs).toHaveLength(1);
      expect(state.runs[0]).toMatchObject({
        actionNodeId: "buy",
        status: "simulated",
      });
      expect(state.runs[0].items[0]).toMatchObject({
        assetId,
        status: "simulated",
        receivedAtomic: "500000050",
      });
      expect(state.portfolio!.balances[assetId]).toBe("500000050");
      expect(state.portfolio!.reserved["usd-coin"]).toBe("0");
      expect(state.plans[0].status).toBe("completed");
      await evaluateSession(current.id, prices());
      await processQueuedJobs();
      expect((await readState(current.id)).runs).toHaveLength(1);
      expect(
        boundary.rpc.mock.calls.every(([method]) =>
          ["getGenesisHash", "getAccountInfo"].includes(method),
        ),
      ).toBe(true);
    });
    it("rehydrates shared token identities in another workspace without accepting labels or rechecking RPC", async () => {
      await registered();
      const other = await session();
      boundary.rpc.mockClear();
      const state = await command(other.id, {
        type: "loadTokens",
        assetIds: [assetId],
      });
      expect(state.assets.find((asset) => asset.id === assetId)?.symbol).toBe(
        "DYN",
      );
      expect(boundary.rpc).not.toHaveBeenCalled();
      expect(state.plans).toHaveLength(0);
      expect(
        commandSchema.safeParse({
          type: "loadTokens",
          assetIds: [assetId],
          name: "Forged",
        }).success,
      ).toBe(false);
    });
    it("rejects forged client capabilities and never invokes RPC for an invalid register command", async () => {
      const current = await session();
      expect(
        commandSchema.safeParse({
          type: "registerToken",
          mint,
          decimals: 1,
          canSell: true,
        }).success,
      ).toBe(false);
      await expect(
        command(current.id, {
          type: "registerToken",
          mint,
          asset: { id: assetId, decimals: 1 },
        }),
      ).rejects.toThrow();
      expect(boundary.rpc).not.toHaveBeenCalled();
    });
    it("rejects an unregistered mint and noncanonical aliases instead of accepting shadow fields", async () => {
      const current = await session();
      const missing = graph(`solana:${unknownMint}`);
      missing.nodes[0] = {
        id: "signal",
        type: "signal",
        assetId: `solana:${unknownMint}`,
      };
      await expect(
        command(current.id, {
          type: "createFlowPlan",
          flow: missing,
          executionMode: "paper",
        }),
      ).rejects.toThrow("Select the signal token");
      const aliased = graph(`solana:${mint}`);
      aliased.nodes[0] = {
        id: "signal",
        type: "signal",
        assetId: `solana:${mint} `,
      };
      expect(
        commandSchema.safeParse({
          type: "createFlowPlan",
          flow: aliased,
          executionMode: "paper",
        }).success,
      ).toBe(false);
      expect((await readState(current.id)).plans).toHaveLength(0);
    });
    it("prevents USDC self-trades and Token2022 transfer semantics from becoming trade targets", async () => {
      const current = await registered();
      await expect(
        command(current.id, {
          type: "createFlowPlan",
          flow: graph("usd-coin"),
          executionMode: "paper",
        }),
      ).rejects.toThrow();
      await command(current.id, {
        type: "registerToken",
        mint: unsupportedMint,
      });
      const state = await readState(current.id);
      expect(
        state.assets.find((item) => item.mint === unsupportedMint)?.canSell,
      ).toBe(false);
      await expect(
        command(current.id, {
          type: "createFlowPlan",
          flow: graph(`solana:${unsupportedMint}`),
          executionMode: "paper",
        }),
      ).rejects.toThrow("not available for trading");
      expect((await readState(current.id)).plans).toHaveLength(0);
    });
    it("retains wallet-specific transfer restrictions at activation and rolls back reservations", async () => {
      const current = await registered();
      let state = await command(current.id, {
        type: "createFlowPlan",
        flow: graph(),
        executionMode: "paper",
      });
      const planId = state.plans[0].id;
      await lockedState(current.id, async (value) => {
        value.portfolio!.tokenRestrictions = {
          [assetId]: "This wallet token account is frozen.",
        };
      });
      await expect(
        command(current.id, { type: "activate", planId }),
      ).rejects.toThrow("frozen");
      state = await readState(current.id);
      expect(state.portfolio!.reserved).toEqual({});
      expect(state.plans[0].status).toBe("draft");
      expect(state.assets.find((item) => item.id === assetId)?.canSell).toBe(
        true,
      );
    });
  },
);
