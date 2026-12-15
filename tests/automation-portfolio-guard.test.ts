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
import bs58 from "bs58";
import nacl from "tweetnacl";
import { ASSETS, type Asset } from "../src/core";
import { assetIdForMint } from "../src/core/registry";
import {
  automationDefinitionSchema,
  createAutomationRuntime,
  type AutomationRuntime,
} from "../src/core/automation";

const schema = `oskren_portfolio_guard_test_${process.pid}`;
process.env.DB_SCHEMA = schema;
process.env.ALLOW_REPLAY_FIXTURES = "true";
const { migrate, pool, table } = await import("../src/server/db");
const { getSession, readState } = await import("../src/server/session");
const { command } = await import("../src/server/commands");
const { disconnectWallet, importWallet, walletChallenge, verifyWallet } =
  await import("../src/server/wallet");
const { MAINNET_GENESIS } = await import("../src/server/live-policy");
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const target = "jupiter-exchange-solana";
const wallet = bs58.encode(nacl.sign.keyPair().publicKey);

async function owner(connected = true) {
  const session = await getSession(
    new Request("http://localhost:3000/api/state"),
  );
  const state = await readState(session.id);
  state.portfolio!.balances["usd-coin"] = "100000000";
  state.portfolio!.balances[target] = "1234567";
  state.activity.push({
    id: "saved-history",
    at: new Date().toISOString(),
    type: "test",
    message: "Preserved history",
  });
  if (connected) {
    state.walletAddress = wallet;
    state.portfolio!.source = "wallet";
    state.portfolio!.walletAddress = wallet;
    state.walletImport = { id: randomUUID(), address: wallet, status: "ready" };
  }
  await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
    session.id,
    JSON.stringify(state),
  ]);
  return session;
}
async function strategy(
  accountId: string,
  runtime: Partial<AutomationRuntime>,
  mode: "paper" | "wallet" = "paper",
  assetId = target,
  signalId?: string,
  signalType: "price" | "flow_action" = "price",
) {
  const id = randomUUID();
  const definition = automationDefinitionSchema.parse({
    name: "Portfolio protection",
    action: {
      type: "dca",
      direction: "buy",
      assetId,
      installmentAtomic: "10000000",
      budgetAtomic: "30000000",
      intervalSeconds: 60,
    },
    ...(signalId
      ? {
          start: {
            condition:
              signalType === "flow_action"
                ? {
                    type: "flow_action",
                    flow: {
                      version: 1,
                      nodes: [
                        { id: "signal", type: "signal", assetId: signalId },
                        {
                          id: "condition",
                          type: "condition",
                          operator: "gte",
                          threshold: "1",
                        },
                        {
                          id: "buy",
                          type: "buy",
                          assetIds: [assetId],
                          budgetUsdc: "10",
                        },
                      ],
                      edges: [
                        { id: "a", source: "signal", target: "condition" },
                        { id: "b", source: "condition", target: "buy" },
                      ],
                    },
                    actionNodeId: "buy",
                  }
                : {
                    type: "price",
                    assetId: signalId,
                    operator: "gte",
                    threshold: "1",
                  },
          },
        }
      : {}),
  });
  const saved = { ...createAutomationRuntime(id), ...runtime };
  await pool.query(
    `INSERT INTO ${table("automation_strategies")}(id,account_id,definition,runtime,execution_mode) VALUES($1,$2,$3,$4,$5)`,
    [id, accountId, JSON.stringify(definition), JSON.stringify(saved), mode],
  );
  await pool.query(
    `UPDATE ${table("sessions")} SET state=jsonb_set(state,'{hasAutomations}','true'::jsonb) WHERE id=$1`,
    [accountId],
  );
  return { id, definition, runtime: saved };
}
async function snapshot(accountId: string) {
  const state = await readState(accountId);
  return {
    portfolio: state.portfolio,
    walletAddress: state.walletAddress,
    activity: state.activity,
  };
}
async function expectReplacementBlocked(accountId: string) {
  const before = await snapshot(accountId);
  for (const action of [
    () => command(accountId, { type: "reset" }),
    () => disconnectWallet(accountId),
    () => importWallet(accountId),
  ]) {
    await expect(action()).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("Demo strategies"),
    });
    expect(await snapshot(accountId)).toEqual(before);
  }
  expect(fetch).not.toHaveBeenCalled();
}

describe.skipIf(!process.env.DATABASE_URL)(
  "automation portfolio replacement protection",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    beforeEach(async () => {
      await pool.query(`TRUNCATE ${table("sessions")} CASCADE`);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("Unexpected provider call in portfolio guard test");
        }),
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
      await pool.end();
    });

    it.each(["armed", "running", "paused"] as const)(
      "does not reset, disconnect or import over a %s Demo strategy",
      async (status) => {
        const account = await owner();
        await strategy(account.id, { status });
        await expectReplacementBlocked(account.id);
      },
    );
    it.each(["completed", "stopped"] as const)(
      "preserves acquired Demo holdings after a strategy is %s",
      async (status) => {
        const account = await owner();
        await strategy(account.id, { status, positionAtomic: "1234567" });
        await expectReplacementBlocked(account.id);
      },
    );
    it("preserves a stopped strategy's pending intent until its outcome is resolved", async () => {
      const account = await owner();
      await strategy(account.id, {
        status: "stopped",
        pendingIntent: {
          id: "pending-unresolved",
          kind: "buy",
          assetId: target,
          inputAtomic: "10000000",
          reason: "installment",
          slot: 0,
          cycle: 1,
          dueAt: new Date().toISOString(),
        },
      });
      await expectReplacementBlocked(account.id);
    });
    it("does not let first wallet login replace a busy anonymous Demo portfolio", async () => {
      const account = await owner(false);
      await strategy(account.id, { status: "armed" });
      const before = await snapshot(account.id),
        keys = nacl.sign.keyPair(),
        address = bs58.encode(keys.publicKey);
      const challenge = await walletChallenge(
        account.id,
        { address },
        "http://localhost:3000",
      );
      const signature = Buffer.from(
        nacl.sign.detached(
          new TextEncoder().encode(challenge.challengeText),
          keys.secretKey,
        ),
      ).toString("base64");
      await expect(
        verifyWallet(account.id, { address, signature }, account.credentialId),
      ).rejects.toMatchObject({ status: 409 });
      expect(await snapshot(account.id)).toEqual(before);
      expect(
        (
          await pool.query(
            `SELECT 1 FROM ${table("wallet_accounts")} WHERE wallet_address=$1`,
            [address],
          )
        ).rowCount,
      ).toBe(0);
    });
    it("allows Demo reset and disconnect while preserving an independent Live vault strategy", async () => {
      const account = await owner();
      const live = await strategy(
        account.id,
        { status: "running", positionAtomic: "1234567" },
        "wallet",
      );
      await expect(
        command(account.id, { type: "reset" }),
      ).resolves.toBeDefined();
      await expect(disconnectWallet(account.id)).resolves.toBeDefined();
      const row = (
        await pool.query(
          `SELECT definition,runtime,execution_mode FROM ${table("automation_strategies")} WHERE id=$1`,
          [live.id],
        )
      ).rows[0];
      expect(row).toEqual({
        definition: live.definition,
        runtime: live.runtime,
        execution_mode: "wallet",
      });
      expect(
        (await readState(account.id)).activity.some(
          (event) => event.id === "saved-history",
        ),
      ).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    });
    it.each(["price", "flow_action"] as const)(
      "rehydrates independent %s signal and target assets after the saved asset list is reset",
      async (signalType) => {
        const account = await owner();
        const assets: Asset[] = Array.from({ length: 2 }, (_, index) => {
          const mint = bs58.encode(nacl.sign.keyPair().publicKey);
          return {
            id: assetIdForMint(mint),
            mint,
            symbol: `DYN${index}`,
            name: `Verified dynamic ${index}`,
            decimals: 6,
            canSell: true,
            tokenProgram: TOKEN_PROGRAM,
            tokenExtensions: [],
            verifiedAt: new Date().toISOString(),
          };
        });
        for (const asset of assets)
          await pool.query(
            `INSERT INTO ${table("token_assets")}(id,mint,asset) VALUES($1,$2,$3)`,
            [asset.id, asset.mint, JSON.stringify(asset)],
          );
        await strategy(
          account.id,
          { status: "running" },
          "wallet",
          assets[0].id,
          assets[1].id,
          signalType,
        );
        const state = await readState(account.id);
        state.assets = ASSETS.map((asset) => ({ ...asset }));
        await pool.query(
          `UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`,
          [account.id, JSON.stringify(state)],
        );
        const restored = await readState(account.id);
        expect(
          restored.assets.filter((asset) =>
            assets.some((expected) => expected.id === asset.id),
          ),
        ).toEqual(assets);
        await command(account.id, { type: "reset" });
        const afterReset = await readState(account.id);
        expect(
          assets.every((asset) =>
            afterReset.assets.some((actual) => actual.id === asset.id),
          ),
        ).toBe(true);
        expect(fetch).not.toHaveBeenCalled();
      },
    );
    it("rechecks Demo ownership before a delayed wallet refresh commits", async () => {
      const account = await owner();
      const state = await readState(account.id);
      state.market.mode = "live";
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        account.id,
        JSON.stringify(state),
      ]);
      const before = structuredClone(state.portfolio);
      let unblock!: () => void, entered!: () => void;
      const gate = new Promise<void>((resolve) => {
          unblock = resolve;
        }),
        started = new Promise<void>((resolve) => {
          entered = resolve;
        });
      let tokenCalls = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, init) => {
          const { method } = JSON.parse(String(init?.body));
          if (method === "getGenesisHash")
            return Response.json({ result: MAINNET_GENESIS });
          if (method === "getBalance")
            return Response.json({ result: { value: 2_000_000_000 } });
          if (method === "getTokenAccountsByOwner") {
            if (tokenCalls++ === 0) {
              entered();
              await gate;
            }
            return Response.json({ result: { value: [] } });
          }
          throw new Error("Unexpected import RPC method");
        }),
      );
      const importing = importWallet(account.id);
      const rejection = expect(importing).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining("Demo strategies"),
      });
      await started;
      await strategy(account.id, { status: "armed" });
      unblock();
      await rejection;
      expect((await readState(account.id)).portfolio).toEqual(before);
    });
  },
);
