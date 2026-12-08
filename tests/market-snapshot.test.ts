import "dotenv/config";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  ASSETS,
  createDemoState,
  createReplayPrices,
  createReplayState,
} from "../src/core";
process.env.DB_SCHEMA = `exit_engine_shared_market_test_${process.pid}`;
process.env.ALLOW_REPLAY_FIXTURES = "false";
const { migrate, pool, table } = await import("../src/server/db");
const { getSession, readState, lockedState } =
  await import("../src/server/session");
const { publishMarketSnapshot } = await import("../src/server/market-snapshot");
const { command } = await import("../src/server/commands");
const { requireLiveSignal, MAINNET_GENESIS, TOKEN_PROGRAM } =
  await import("../src/server/live-policy");
function prices(ageMs = 0) {
  const p = createReplayPrices(Date.now() - ageMs);
  for (const observation of Object.values(p)) observation.source = "coingecko";
  return p;
}
async function session() {
  return getSession(new Request("http://localhost:3000/api/state"));
}
describe.skipIf(!process.env.DATABASE_URL)(
  "shared live market snapshot",
  () => {
    beforeAll(() => migrate());
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
      await pool.end();
    });
    it("starts empty instead of falling back to old session quotes and upgrades an existing heartbeat table additively", async () => {
      const s = await session();
      const old = createDemoState(s.id);
      old.prices = prices(600000);
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        s.id,
        JSON.stringify(old),
      ]);
      await pool.query(
        `INSERT INTO ${table("worker_status")}(id,last_seen_at,error) VALUES(1,now(),'preserved') ON CONFLICT(id) DO UPDATE SET error='preserved'`,
      );
      // Match the pre-cache schema and retain the existing heartbeat row.
      await pool.query(
        `ALTER TABLE ${table("worker_status")} DROP COLUMN market_prices, DROP COLUMN market_error, DROP COLUMN market_fetched_at`,
      );
      await migrate();
      const current = await readState(s.id);
      expect(current.prices).toEqual({});
      expect(current.market.updatedAt).toBeNull();
      expect(current.portfolio).toEqual(old.portfolio);
      expect(
        (
          await pool.query(
            `SELECT error FROM ${table("worker_status")} WHERE id=1`,
          )
        ).rows[0].error,
      ).toBe("preserved");
    });
    it("returns the latest shared quotes with 19,000 untouched empty sessions and never reads a provider", async () => {
      const empty = createDemoState("synthetic-empty");
      await pool.query(
        `INSERT INTO ${table("sessions")}(id,token_hash,state,updated_at) SELECT 'empty-'||n,'empty-token-'||n,$1::jsonb,now()-interval '1 day' FROM generate_series(1,19000) n`,
        [JSON.stringify(empty)],
      );
      const s = await session();
      const p = prices();
      await publishMarketSnapshot(p);
      vi.stubGlobal(
        "fetch",
        vi.fn(() => {
          throw Error("Reads must use the snapshot");
        }),
      );
      const state = await readState(s.id);
      expect(state.prices).toEqual(p);
      expect(state.market.updatedAt).toBe(p.bitcoin.fetchedAt);
      expect(fetch).not.toHaveBeenCalled();
      expect(
        Number(
          (
            await pool.query(
              `SELECT count(*) FROM ${table("sessions")} WHERE id LIKE 'empty-%' AND updated_at<now()-interval '12 hours'`,
            )
          ).rows[0].count,
        ),
      ).toBe(19000);
      state.prices.bitcoin.priceUsd = "1";
      expect((await readState(s.id)).prices.bitcoin.priceUsd).toBe(
        p.bitcoin.priceUsd,
      );
    });
    it("uses shared fresh quotes for Live activation after the wallet session has been idle", async () => {
      const s = await session();
      const stale = createDemoState(s.id);
      stale.prices = prices(600000);
      stale.walletAddress = "11111111111111111111111111111111";
      stale.portfolio!.source = "wallet";
      stale.portfolio!.walletAddress = stale.walletAddress;
      await pool.query(
        `UPDATE ${table("sessions")} SET state=$2,updated_at=now()-interval '1 day' WHERE id=$1`,
        [s.id, JSON.stringify(stale)],
      );
      await publishMarketSnapshot(prices());
      vi.stubEnv("HELIUS_API_KEY", "");
      vi.stubEnv("SOLANA_RPC_URL", "https://rpc.example.test");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url, init) => {
          const { method, params } = JSON.parse(String(init?.body));
          if (method === "getGenesisHash")
            return Response.json({ result: MAINNET_GENESIS });
          if (method === "getBalance")
            return Response.json({ result: { value: 1000000000 } });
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
                            isInitialized: true,
                            decimals: asset.decimals,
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
              result: {
                value: ASSETS.filter((a) => a.canSell).map((a) => ({
                  account: {
                    owner: TOKEN_PROGRAM,
                    data: {
                      parsed: {
                        info: {
                          owner: stale.walletAddress,
                          mint: a.mint,
                          state: "initialized",
                          tokenAmount: {
                            amount: "1000000000",
                            decimals: a.decimals,
                          },
                        },
                      },
                    },
                  },
                })),
              },
            });
          throw Error("No execution permitted");
        }),
      );
      const draft = await command(s.id, {
        type: "createPlan",
        basketId: "token:bonk",
        signalId: "bitcoin",
        operator: "lte",
        threshold: "100000",
        sellBps: 2500,
        executionMode: "wallet",
      });
      const activated = await command(s.id, {
        type: "activate",
        planId: draft.plans.at(-1)!.id,
      });
      expect(activated.plans.at(-1)!.status).toBe("active");
      expect(activated.portfolio!.paperModified).toBeUndefined();
    });
    it("fails closed on provider error or old observations and recovers only from a fresh publish", async () => {
      const s = await session();
      await publishMarketSnapshot(
        undefined,
        "private provider detail must not surface",
      );
      let state = await readState(s.id);
      expect(state.prices).toEqual({});
      expect(state.market.error).toContain("temporarily unavailable");
      expect(state.market.error).not.toContain("private");
      await publishMarketSnapshot(prices(121000));
      await expect(
        lockedState(s.id, async (state) => requireLiveSignal(state, "bitcoin")),
      ).rejects.toMatchObject({ status: 409 });
      await publishMarketSnapshot(prices());
      state = await readState(s.id);
      expect(state.market.error).toBeUndefined();
      await lockedState(s.id, async (state) =>
        requireLiveSignal(state, "bitcoin"),
      );
      await publishMarketSnapshot(createReplayPrices());
      state = await readState(s.id);
      expect(state.prices).toEqual({});
      expect(state.market.error).toBeTruthy();
    });
    it("leaves explicit replay fixtures and past fill evidence unchanged", async () => {
      const s = await session();
      const fixture = createReplayState(s.id);
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        s.id,
        JSON.stringify(fixture),
      ]);
      await publishMarketSnapshot(prices());
      const state = await readState(s.id);
      expect(state.prices).toEqual(fixture.prices);
      expect(state.market).toMatchObject(fixture.market);
      expect(state.portfolio).toEqual(fixture.portfolio);
      expect(state.runs).toEqual(fixture.runs);
      await lockedState(s.id, async (state) => {
        expect(state.prices).toEqual(fixture.prices);
      });
    });
    it("preserves a justregistered dynamic quote during overlapping publish but clears it on explicit outage", async () => {
      const started = new Date(Date.now() - 2000).toISOString();
      const id = "solana:verified-dynamic";
      const quote = {
        assetId: id,
        priceUsd: "1",
        source: "coingecko" as const,
        observedAt: new Date().toISOString(),
        fetchedAt: new Date().toISOString(),
      };
      await publishMarketSnapshot({ [id]: quote });
      await publishMarketSnapshot(prices(), undefined, started);
      let row = (
        await pool.query(
          `SELECT market_prices FROM ${table("worker_status")} WHERE id=1`,
        )
      ).rows[0];
      expect(row.market_prices[id]).toEqual(quote);
      await publishMarketSnapshot(undefined, "provider unavailable", started);
      row = (
        await pool.query(
          `SELECT market_prices FROM ${table("worker_status")} WHERE id=1`,
        )
      ).rows[0];
      expect(row.market_prices).toEqual({});
    });
  },
);
