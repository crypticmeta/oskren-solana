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
import bs58 from "bs58";
import nacl from "tweetnacl";
import { ASSETS, createReplayPrices } from "../src/core";

process.env.DB_SCHEMA = `exit_engine_wallet_portfolio_test_${process.pid}`;
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, readState } = await import("../src/server/session");
const { walletChallenge, verifyWallet, importWallet, disconnectWallet } =
  await import("../src/server/wallet");
const { command } = await import("../src/server/commands");
const { evaluateSession: evaluateSessionRaw, processQueuedJobs } =
  await import("../src/server/engine");
const { MAINNET_GENESIS, TOKEN_PROGRAM } =
  await import("../src/server/live-policy");
const { POST: disconnectRoute } =
  await import("../src/app/api/wallet/disconnect/route");
const keysA = nacl.sign.keyPair(),
  keysB = nacl.sign.keyPair();
const addressA = bs58.encode(keysA.publicKey),
  addressB = bs58.encode(keysB.publicKey);
const jup = ASSETS.find((asset) => asset.id === "jupiter-exchange-solana")!;
let failure = false;
let empty = false;
let wrongOwner = false;
let native: number = 2_000_000_000;
let responses: (() => Promise<unknown>)[] = [];

const { publishMarketSnapshot } = await import("../src/server/market-snapshot");
async function evaluateSession(
  sessionId: string,
  prices?: import("../src/core").Prices,
  error?: string,
) {
  if (prices || error) await publishMarketSnapshot(prices, error);
  return evaluateSessionRaw(sessionId, prices, error);
}

function tokens(owner: string, jupAmount = "2000000000") {
  if (empty) return { value: [] };
  return {
    value: ASSETS.filter(
      (asset) => asset.canSell || asset.id === "usd-coin",
    ).map((asset) => ({
      account: {
        owner: TOKEN_PROGRAM,
        data: {
          parsed: {
            info: {
              owner: wrongOwner ? addressB : owner,
              mint: asset.mint,
              state: "initialized",
              tokenAmount: {
                amount: asset.id === jup.id ? jupAmount : "100000000",
                decimals: asset.decimals,
              },
            },
          },
        },
      },
    })),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
async function session() {
  return getSession(new Request("http://localhost:3000/api/state"));
}
async function proof(sessionId: string, keys = keysA) {
  const address = bs58.encode(keys.publicKey);
  const challenge = await walletChallenge(
    sessionId,
    { address },
    "http://localhost:3000",
  );
  return {
    address,
    signature: Buffer.from(
      nacl.sign.detached(
        new TextEncoder().encode(challenge.challengeText),
        keys.secretKey,
      ),
    ).toString("base64"),
  };
}
async function connect(sessionId: string, keys = keysA) {
  return verifyWallet(sessionId, await proof(sessionId, keys));
}

describe.skipIf(!process.env.DATABASE_URL)(
  "verified wallet portfolio lifecycle",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
      await pool.end();
    });
    beforeEach(async () => {
      // Each case represents a different account lifecycle, not another device
      // recovering the same wallet account from the preceding case.
      await pool.query(`TRUNCATE ${table("sessions")} CASCADE`);
      failure = false;
      empty = false;
      wrongOwner = false;
      native = 2_000_000_000;
      responses = [];
      vi.stubEnv("APP_URL", "http://localhost:3000");
      vi.stubEnv("HELIUS_API_KEY", "");
      vi.stubEnv("SOLANA_RPC_URL", "https://rpc.example.test");
      vi.stubEnv("ALLOW_REPLAY_FIXTURES", "false");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, init) => {
          const { method, params } = JSON.parse(String(init?.body));
          if (failure) throw new Error("private-provider-key-must-not-appear");
          if (method === "getGenesisHash")
            return Response.json({ result: MAINNET_GENESIS });
          if (method === "getBalance")
            return Response.json({ result: { value: native } });
          if (method === "getAccountInfo") {
            const asset = ASSETS.find((asset) => asset.mint === params[0]);
            return Response.json({
              result: {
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
              },
            });
          }
          if (
            method === "getTokenAccountsByOwner" &&
            params[1].programId !== TOKEN_PROGRAM
          )
            return Response.json({ result: { value: [] } });
          if (method === "getTokenAccountsByOwner")
            return Response.json({
              result: responses.length
                ? await responses.shift()!()
                : tokens(params[0]),
            });
          throw new Error(
            "No swap or other network request is allowed in these fixtures.",
          );
        }),
      );
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    it("refreshes legacy saved token metadata without altering the wallet snapshot or stored history", async () => {
      const s = await session();
      await connect(s.id);
      const imported = await importWallet(s.id);
      const legacy = structuredClone(imported);
      legacy.assets = legacy.assets.map(
        ({ imageUrl: _imageUrl, ...asset }) => ({
          ...asset,
          canSell: true,
          symbol: "STALE",
        }),
      );
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        s.id,
        JSON.stringify(legacy),
      ]);
      const fresh = await readState(s.id);
      expect(fresh.assets).toEqual(ASSETS);
      expect(fresh.assets.every((asset) => asset.imageUrl)).toBe(true);
      expect(fresh.portfolio).toEqual(imported.portfolio);
      expect(fresh.walletAddress).toBe(imported.walletAddress);
      expect(fresh.activity).toEqual(imported.activity);
      fresh.assets[0].symbol = "LOCAL";
      expect((await readState(s.id)).assets[0].symbol).toBe(ASSETS[0].symbol);
      const stored = (
        await pool.query(`SELECT state FROM ${table("sessions")} WHERE id=$1`, [
          s.id,
        ])
      ).rows[0].state;
      expect(stored.assets[0].symbol).toBe("STALE");
    });

    it("requires exact ownership proof and never imports an unverified wallet", async () => {
      const a = await session(),
        b = await session();
      const signed = await proof(a.id);
      await expect(verifyWallet(b.id, signed)).rejects.toMatchObject({
        status: 401,
      });
      await expect(importWallet(b.id)).rejects.toMatchObject({ status: 401 });
      expect(fetch).not.toHaveBeenCalled();
      const state = await verifyWallet(a.id, signed);
      expect(state.walletAddress).toBe(addressA);
      expect(state.portfolio).toBeNull();
      expect(state.walletImport).toMatchObject({
        address: addressA,
        status: "pending",
        phase: "verified",
      });
      await expect(verifyWallet(a.id, signed)).rejects.toMatchObject({
        status: 401,
      });
    });

    it("imports supported real snapshot quantities, including view-only native SOL, while Demo stays simulated", async () => {
      const s = await session();
      await connect(s.id);
      let state = await importWallet(s.id);
      expect(state.walletImport).toMatchObject({
        status: "ready",
        phase: "reading",
        startedAt: expect.any(String),
      });
      expect(state.portfolio).toMatchObject({
        source: "wallet",
        walletAddress: addressA,
        paperModified: false,
        paperUsdcAtomic: "0",
        balances: {
          solana: "2000000000",
          "jupiter-exchange-solana": "2000000000",
          "usd-coin": "100000000",
        },
      });
      state = await command(s.id, {
        type: "createPlan",
        basketId: "speculative",
        signalId: "bitcoin",
        operator: "lte",
        threshold: "90000",
        sellBps: 5000,
        executionMode: "paper",
      });
      await command(s.id, { type: "activate", planId: state.plans.at(-1)!.id });
      const prices = createReplayPrices();
      for (const price of Object.values(prices)) price.source = "coingecko";
      prices.bitcoin.priceUsd = "80000";
      await evaluateSession(s.id, prices);
      await processQueuedJobs();
      state = await readState(s.id);
      expect(state.runs[0]).toMatchObject({
        status: "simulated",
        executionMode: "paper",
        dataSource: "live",
      });
      expect(state.portfolio!.balances[jup.id]).toBe("1000000000");
      expect(state.portfolio!.balances.solana).toBe("2000000000");
      expect(
        state.runs[0].items.every((item) => !item.transactionSignature),
      ).toBe(true);
      const methods = vi
        .mocked(fetch)
        .mock.calls.map(([, init]) => JSON.parse(String(init?.body)).method);
      expect(
        methods.every((method) =>
          [
            "getGenesisHash",
            "getBalance",
            "getTokenAccountsByOwner",
            "getAccountInfo",
          ].includes(method),
        ),
      ).toBe(true);
    });

    it("keeps an empty wallet genuinely empty without restoring sample quantities", async () => {
      const s = await session();
      await connect(s.id);
      empty = true;
      native = 0;
      const state = await importWallet(s.id);
      expect(state.portfolio?.source).toBe("wallet");
      expect(
        Object.values(state.portfolio!.balances).every(
          (value) => value === "0",
        ),
      ).toBe(true);
      expect(state.walletImport?.status).toBe("ready");
    });

    it("persists a redacted import failure for retry without sample or foreign-wallet fallback", async () => {
      const s = await session();
      await connect(s.id);
      failure = true;
      await expect(importWallet(s.id)).rejects.toMatchObject({ status: 502 });
      let state = await readState(s.id);
      expect(state.walletAddress).toBe(addressA);
      expect(state.portfolio).toBeNull();
      expect(state.walletImport).toMatchObject({
        status: "error",
        phase: "reading",
        startedAt: expect.any(String),
      });
      expect(state.walletImport?.error).not.toContain("private-provider-key");
      failure = false;
      state = await importWallet(s.id);
      expect(state.walletImport?.status).toBe("ready");
      expect(state.walletImport?.error).toBeUndefined();
    });

    it("preserves a same-wallet simulation copy through reauthentication and explicit import failure", async () => {
      const s = await session();
      await connect(s.id);
      let state = await importWallet(s.id);
      state.portfolio!.paperModified = true;
      state.portfolio!.paperUsdcAtomic = "123";
      state.portfolio!.balances[jup.id] = "321";
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        s.id,
        JSON.stringify(state),
      ]);
      const copy = structuredClone(state.portfolio);
      state = await connect(s.id);
      expect(state.portfolio).toEqual(copy);
      expect(state.walletImport?.status).toBe("ready");
      failure = true;
      await expect(importWallet(s.id)).rejects.toMatchObject({ status: 502 });
      state = await readState(s.id);
      expect(state.portfolio).toEqual(copy);
      expect(state.walletImport?.status).toBe("error");
      const draft = await command(s.id, {
        type: "createPlan",
        basketId: "speculative",
        signalId: "bitcoin",
        operator: "lte",
        threshold: "90000",
        sellBps: 5000,
      });
      await expect(
        command(s.id, { type: "activate", planId: draft.plans.at(-1)!.id }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("rejects malformed native balances and a supported token belonging to another owner", async () => {
      const s = await session();
      await connect(s.id);
      native = Number.MAX_SAFE_INTEGER + 1;
      await expect(importWallet(s.id)).rejects.toMatchObject({ status: 502 });
      expect((await readState(s.id)).portfolio).toBeNull();
      native = 2_000_000_000;
      wrongOwner = true;
      await expect(importWallet(s.id)).rejects.toMatchObject({ status: 502 });
      expect((await readState(s.id)).walletImport?.status).toBe("error");
    });

    it("keeps an older account import isolated when this device switches wallets", async () => {
      const s = await session();
      await connect(s.id);
      const wait = deferred<unknown>(),
        entered = deferred<void>();
      responses.push(async () => {
        entered.resolve();
        return wait.promise;
      });
      const importing = importWallet(s.id);
      await entered.promise;
      let state = await connect(s.id, keysB);
      expect(state.ownerId).not.toBe(s.id);
      expect(state.portfolio).toBeNull();
      const secondId = state.ownerId;
      state = await importWallet(secondId);
      expect(state.walletImport?.status).toBe("ready");
      const ready = structuredClone(state);
      wait.resolve(tokens(addressA, "999"));
      const old = await importing;
      expect(old.walletAddress).toBe(addressA);
      state = await readState(secondId);
      expect(state.walletAddress).toBe(addressB);
      expect(state.portfolio).toEqual(ready.portfolio);
      expect(state.walletImport).toEqual(ready.walletImport);
    });

    it("allows only the newest same-wallet import to replace the snapshot", async () => {
      const s = await session();
      await connect(s.id);
      const wait = deferred<unknown>(),
        entered = deferred<void>();
      responses.push(async () => {
        entered.resolve();
        return wait.promise;
      });
      const importing = importWallet(s.id);
      const rejected = expect(importing).rejects.toMatchObject({ status: 409 });
      await entered.promise;
      const pending = await readState(s.id);
      expect(pending.walletImport).toMatchObject({
        status: "pending",
        phase: "reading",
        startedAt: expect.any(String),
      });
      const requestsBeforeDuplicate = vi.mocked(fetch).mock.calls.length;
      await expect(importWallet(s.id)).rejects.toMatchObject({
        status: 409,
        message:
          "Wallet balances are already loading. Check wallet status before trying again.",
      });
      expect(vi.mocked(fetch).mock.calls.length).toBe(requestsBeforeDuplicate);
      pending.walletImport!.startedAt = new Date(
        Date.now() - 60_001,
      ).toISOString();
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        s.id,
        JSON.stringify(pending),
      ]);
      const newest = await importWallet(s.id);
      wait.resolve(tokens(addressA, "999"));
      await rejected;
      const state = await readState(s.id);
      expect(state.portfolio).toEqual(newest.portfolio);
      expect(state.walletImport).toEqual(newest.walletImport);
    });

    it("disconnects without deleting history and prevents a delayed import from reconnecting itself", async () => {
      const s = await session();
      await connect(s.id);
      const wait = deferred<unknown>(),
        entered = deferred<void>();
      responses.push(async () => {
        entered.resolve();
        return wait.promise;
      });
      const importing = importWallet(s.id);
      const rejected = expect(importing).rejects.toMatchObject({ status: 409 });
      await entered.promise;
      let state = await disconnectWallet(s.id);
      expect(state.walletAddress).toBeUndefined();
      expect(state.walletImport).toBeUndefined();
      expect(state.portfolio?.source).toBe("replay");
      wait.resolve(tokens(addressA));
      await rejected;
      state = await readState(s.id);
      expect(state.walletAddress).toBeUndefined();
      expect(state.portfolio?.source).toBe("replay");
      expect(
        state.activity.some((value) => value.type === "wallet.disconnected"),
      ).toBe(true);
      await expect(importWallet(s.id)).rejects.toMatchObject({ status: 401 });
    });

    it("preserves unfinished allocations when switching devices to another wallet and blocks destructive snapshot changes", async () => {
      const s = await session();
      await connect(s.id);
      await importWallet(s.id);
      let state = await command(s.id, {
        type: "createPlan",
        basketId: "speculative",
        signalId: "bitcoin",
        operator: "lte",
        threshold: "90000",
        sellBps: 5000,
      });
      await command(s.id, { type: "activate", planId: state.plans.at(-1)!.id });
      state = await readState(s.id);
      const copy = structuredClone(state.portfolio);
      const other = await connect(s.id, keysB);
      expect(other.ownerId).not.toBe(s.id);
      expect(other.walletAddress).toBe(addressB);
      await expect(importWallet(s.id)).rejects.toMatchObject({ status: 409 });
      await expect(disconnectWallet(s.id)).rejects.toMatchObject({
        status: 409,
      });
      expect((await readState(s.id)).portfolio).toEqual(copy);
      expect((await readState(s.id)).walletAddress).toBe(addressA);
    });

    it("keeps disconnect origin-protected and rejects extra payload fields", async () => {
      const s = await session();
      await connect(s.id);
      const headers = {
        "Content-Type": "application/json",
        Cookie: s.setCookie!.split(";")[0],
      };
      const rejected = await disconnectRoute(
        new Request("http://localhost:3000/api/wallet/disconnect", {
          method: "POST",
          headers: { ...headers, Origin: "https://other.example" },
          body: "{}",
        }),
      );
      expect(rejected.status).toBe(403);
      const extra = await disconnectRoute(
        new Request("http://localhost:3000/api/wallet/disconnect", {
          method: "POST",
          headers: { ...headers, Origin: "http://localhost:3000" },
          body: JSON.stringify({ address: addressB }),
        }),
      );
      expect(extra.status).toBe(400);
      expect((await readState(s.id)).walletAddress).toBe(addressA);
    });
  },
);
