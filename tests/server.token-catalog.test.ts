import "dotenv/config";
import bs58 from "bs58";
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ASSETS } from "../src/core/registry";
import type { AppState } from "../src/core/types";
import { createDemoState } from "../src/core/fixtures";
process.env.DB_SCHEMA = `oskren_token_catalog_test_${process.pid}`;
const metadata = vi.hoisted(() => vi.fn());
vi.mock("../src/server/solana-data", () => ({ getSolanaToken: metadata }));
const { pool, migrate, table } = await import("../src/server/db");
const {
  resolveSolanaToken,
  reverifyTokenIdentity,
  loadCatalogAssets,
  mergeCatalogAssets,
  SPL_TOKEN_PROGRAM,
  TOKEN_2022_PROGRAM,
} = await import("../src/server/token-catalog");
const { readWalletTokenBalances, importWallet } =
  await import("../src/server/wallet");
const { getSession, lockedState } = await import("../src/server/session");
const { MAINNET_GENESIS } = await import("../src/server/live-policy");
const owner = bs58.encode(new Uint8Array(32).fill(7)),
  mint = bs58.encode(new Uint8Array(32).fill(8)),
  mint2022 = bs58.encode(new Uint8Array(32).fill(9));
let program = SPL_TOKEN_PROGRAM,
  decimals = 8,
  initialized = true,
  mainnet = MAINNET_GENESIS,
  extensions: unknown[] = [],
  accounts: Record<string, unknown[]> = {};
function account(
  mint: string,
  amount: string,
  program = SPL_TOKEN_PROGRAM,
  state = "initialized",
  accountDecimals = 8,
) {
  return {
    account: {
      owner: program,
      data: {
        parsed: {
          type: "account",
          info: {
            owner,
            mint,
            state,
            tokenAmount: { amount, decimals: accountDecimals },
          },
        },
      },
    },
  };
}
describe.skipIf(!process.env.DATABASE_URL)(
  "verified dynamic Solana token catalog and imports",
  () => {
    beforeAll(() => migrate());
    afterAll(async () => {
      await pool.query(
        `DROP SCHEMA ${table("sessions").split(".")[0]} CASCADE`,
      );
      await pool.end();
    });
    beforeEach(() => {
      program = SPL_TOKEN_PROGRAM;
      decimals = 8;
      initialized = true;
      mainnet = MAINNET_GENESIS;
      extensions = [];
      accounts = {};
      metadata.mockReset().mockImplementation(async (value: string) => ({
        mint: value,
        name: "Dynamic token",
        symbol: "DYN",
        imageUrl: "https://assets.geckoterminal.com/token.png",
        decimals: 1,
        coingeckoId: "dynamic-token",
      }));
      vi.stubEnv("SOLANA_RPC_URL", "https://rpc.example.test");
      vi.stubEnv("HELIUS_API_KEY", "");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, init) => {
          const { method, params } = JSON.parse(String(init?.body));
          if (method === "getGenesisHash")
            return Response.json({ result: mainnet });
          if (method === "getAccountInfo")
            return Response.json({
              result: {
                value: {
                  owner: params[0] === mint2022 ? TOKEN_2022_PROGRAM : program,
                  executable: false,
                  data: {
                    parsed: {
                      type: "mint",
                      info: {
                        decimals,
                        isInitialized: initialized,
                        extensions,
                      },
                    },
                  },
                },
              },
            });
          if (method === "getTokenAccountsByOwner")
            return Response.json({
              result: { value: accounts[params[1].programId] || [] },
            });
          if (method === "getBalance")
            return Response.json({ result: { value: 1000000000 } });
          throw new Error(
            "No provider transaction is allowed in catalog tests",
          );
        }),
      );
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });
    it("verifies canonical mint identity and ignores API-provided decimals", async () => {
      const asset = await resolveSolanaToken(mint);
      expect(asset.id).toBe(`solana:${mint}`);
      expect(asset.decimals).toBe(8);
      expect(asset.tokenProgram).toBe(SPL_TOKEN_PROGRAM);
      expect(asset.imageUrl).toContain("geckoterminal");
      expect(asset.canSell).toBe(true);
      expect((await loadCatalogAssets([asset.id]))[0]).toEqual(asset);
      await expect(resolveSolanaToken(mint + " ")).rejects.toThrow(
        "complete Solana",
      );
    });
    it("keeps wrapped SOL distinct from native SOL through registration and catalog reload", async () => {
      const wrappedMint = "So11111111111111111111111111111111111111112";
      decimals = 9;
      metadata.mockResolvedValue({
        mint: wrappedMint,
        name: "Wrapped SOL",
        symbol: "SOL",
        decimals: 9,
      });
      const asset = await resolveSolanaToken(wrappedMint);
      expect(asset).toMatchObject({
        id: `solana:${wrappedMint}`,
        mint: wrappedMint,
        symbol: "WSOL",
        name: "Wrapped SOL",
        canSell: true,
        decimals: 9,
      });
      expect((await loadCatalogAssets([asset.id]))[0].symbol).toBe("WSOL");
    });
    it("rejects wrong network, nonmint accounts, and unsupported decimals", async () => {
      mainnet = "wrong";
      await expect(resolveSolanaToken(mint)).rejects.toThrow("mainnet");
      mainnet = MAINNET_GENESIS;
      initialized = false;
      await expect(resolveSolanaToken(mint)).rejects.toThrow("initialized");
      initialized = true;
      decimals = 19;
      await expect(resolveSolanaToken(mint)).rejects.toThrow("initialized");
    });
    it("keeps verified balances discoverable when public metadata fails, then refreshes metadata on retry", async () => {
      metadata.mockRejectedValueOnce(
        new Error("provider-secret-never-exposed"),
      );
      const first = await resolveSolanaToken(mint);
      expect(first.name).toMatch(/^Token /);
      expect(first.imageUrl).toBeUndefined();
      const next = await resolveSolanaToken(mint);
      expect(next.name).toBe("Dynamic token");
      expect((await loadCatalogAssets([next.id]))[0].name).toBe(
        "Dynamic token",
      );
    });
    it("retains Token2022 extension metadata without advertising unverified execution support", async () => {
      extensions = [
        {
          extension: "transferFeeConfig",
          state: { untrusted: "not persisted" },
        },
      ];
      const asset = await resolveSolanaToken(mint2022);
      expect(asset.canSell).toBe(false);
      expect(asset.tokenExtensions).toEqual(["transferFeeConfig"]);
    });
    it("does not let unsafe optional metadata erase a verified mint", async () => {
      metadata.mockResolvedValue({
        mint,
        name: "DYN",
        symbol: "DYN",
        imageUrl: "http://127.0.0.1/private",
        coingeckoId: "x".repeat(500),
      });
      const asset = await resolveSolanaToken(mint);
      expect(asset.imageUrl).toBeUndefined();
      expect(asset.decimals).toBe(8);
      expect(asset.coingeckoId?.length).toBe(160);
    });
    it("aggregates all owned mints across both programs and keeps frozen restrictions wallet-specific", async () => {
      accounts[SPL_TOKEN_PROGRAM] = [
        account(mint, "10"),
        account(mint, "20", SPL_TOKEN_PROGRAM, "frozen"),
      ];
      accounts[TOKEN_2022_PROGRAM] = [
        account(mint2022, "5", TOKEN_2022_PROGRAM),
      ];
      const result = await readWalletTokenBalances(owner);
      expect(result.balances[`solana:${mint}`]).toBe("30");
      expect(result.balances[`solana:${mint2022}`]).toBe("5");
      expect(result.balances.solana).toBe("1000000000");
      expect(result.assets.find((asset) => asset.mint === mint)?.canSell).toBe(
        true,
      );
      expect(result.tokenRestrictions[`solana:${mint}`]).toContain("frozen");
      expect(result.unsupported).toBe(2);
    });
    it("rejects disagreement between account decimals and authoritative mint without inventing balances", async () => {
      accounts[SPL_TOKEN_PROGRAM] = [
        account(mint, "10", SPL_TOKEN_PROGRAM, "initialized", 6),
      ];
      await expect(readWalletTokenBalances(owner)).rejects.toThrow(
        "verified decimals",
      );
    });
    it("reverifies mint identity without metadata or upserts and detects changed transfer semantics", async () => {
      const asset = await resolveSolanaToken(mint);
      metadata.mockClear();
      await expect(reverifyTokenIdentity(asset)).resolves.toBeUndefined();
      expect(metadata).not.toHaveBeenCalled();
      extensions = [{ extension: "transferHook" }];
      await expect(reverifyTokenIdentity(asset)).rejects.toThrow(
        "extensions changed",
      );
      extensions = [];
      decimals = 9;
      await expect(reverifyTokenIdentity(asset)).rejects.toThrow("identity");
    });
    it("merges newly discovered metadata without deleting seeded or previously selected assets", async () => {
      const asset = await resolveSolanaToken(mint);
      const state = createDemoState("catalog");
      await mergeCatalogAssets(state, [asset.id]);
      expect(state.assets.some((item) => item.id === "bitcoin")).toBe(true);
      expect(state.assets.some((item) => item.id === asset.id)).toBe(true);
      await mergeCatalogAssets(state, []);
      expect(state.assets.some((item) => item.id === asset.id)).toBe(true);
    });
    it("uses a supplied transaction client without exhausting the eight-connection pool", async () => {
      const sessions = await Promise.all(
        Array.from({ length: 8 }, () =>
          getSession(new Request("http://localhost:3000/api/state")),
        ),
      );
      await Promise.all(
        sessions.map((session) =>
          lockedState(session.id, async (state, db) => {
            const asset = await resolveSolanaToken(mint, db);
            await mergeCatalogAssets(state, [asset.id], db);
            expect(state.assets.some((row) => row.id === asset.id)).toBe(true);
          }),
        ),
      );
    });
    it("commits dynamically owned tokens and restrictions under the verified import epoch", async () => {
      const session = await getSession(
        new Request("http://localhost:3000/api/state"),
      );
      await lockedState(session.id, async (state) => {
        state.walletAddress = owner;
        state.walletImport = {
          id: "verified-fixture",
          address: owner,
          status: "pending",
          phase: "verified",
        };
        state.market.mode = "live";
      });
      accounts[SPL_TOKEN_PROGRAM] = [account(mint, "42")];
      const state = await importWallet(session.id);
      expect(state.portfolio!.balances[`solana:${mint}`]).toBe("42");
      expect(state.assets.some((asset) => asset.id === `solana:${mint}`)).toBe(
        true,
      );
      expect(state.walletImport!.status).toBe("ready");
    });
  },
);
