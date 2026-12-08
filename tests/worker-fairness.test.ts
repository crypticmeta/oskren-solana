import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createReplayState } from "../src/core";

process.env.DB_SCHEMA = `exit_engine_fairness_test_${process.pid}`;
const { pool, migrate, table } = await import("../src/server/db");
const { workerTick } = await import("../src/server/engine");

describe.skipIf(!process.env.DATABASE_URL)("bounded worker scheduling", () => {
  beforeAll(async () => {
    await migrate();
  });
  afterAll(async () => {
    await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
    await pool.end();
  });

  it("evaluates every active plan across multiple batches when sessions exceed 500", async () => {
    const sessions = Array.from({ length: 501 }, (_, index) => {
      const id = `fair-session-${index}`;
      const state = createReplayState(id);
      state.plans.push({
        id: `fair-plan-${index}`,
        name: "Awaiting price condition",
        basketId: "speculative",
        basketVersion: 1,
        signalId: "bitcoin",
        operator: "lte",
        threshold: "1",
        sellBps: 5000,
        status: "active",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        allocations: [],
      });
      return {
        id,
        token_hash: `synthetic-fairness-token-${index}`,
        state,
        // Distinct old timestamps make selection order deterministic.
        updated_at: new Date(Date.UTC(2000, 0, 1) + index).toISOString(),
      };
    });
    await pool.query(
      `INSERT INTO ${table("sessions")}(id,token_hash,state,updated_at)
       SELECT id,token_hash,state,updated_at FROM jsonb_to_recordset($1::jsonb)
       AS rows(id text,token_hash text,state jsonb,updated_at timestamptz)`,
      [JSON.stringify(sessions)],
    );
    const evaluated = async () =>
      Number(
        (
          await pool.query(
            `SELECT count(*) FROM ${table("sessions")}
       WHERE state->'plans'->0->'lastEvaluation' IS NOT NULL`,
          )
        ).rows[0].count,
      );

    await workerTick();
    expect(await evaluated()).toBe(500);
    await workerTick();
    expect(await evaluated()).toBe(501);
  });

  it("evaluates one active plan immediately among many older idle workspaces without rewriting the idle rows", async () => {
    // Isolate this regression from the earlier 501-active fairness fixture.
    await pool.query(`TRUNCATE ${table("sessions")} CASCADE`);
    const before = new Date("2000-01-01T00:00:00.000Z").toISOString();
    const idle = Array.from({ length: 1200 }, (_, index) => {
      const id = `idle-${index}`;
      const state = createReplayState(id);
      if (index % 3 === 1)
        state.plans.push({
          id: `paused-${index}`,
          name: "Paused rule",
          basketId: "speculative",
          basketVersion: 1,
          signalId: "bitcoin",
          operator: "lte",
          threshold: "1",
          sellBps: 5000,
          status: "paused",
          createdAt: before,
          updatedAt: before,
          allocations: [],
        });
      return {
        id,
        token_hash: `idle-token-${index}`,
        state,
        updated_at: before,
      };
    });
    const active = createReplayState("only-active");
    const freshPrices = structuredClone(active.prices);
    for (const observation of Object.values(freshPrices))
      observation.source = "coingecko";
    active.market = { mode: "live", updatedAt: null };
    active.prices = {};
    active.plans.push({
      id: "only-active-plan",
      name: "Awaiting price",
      basketId: "speculative",
      basketVersion: 1,
      signalId: "bitcoin",
      operator: "lte",
      threshold: "1",
      sellBps: 5000,
      status: "active",
      createdAt: before,
      updatedAt: before,
      allocations: [],
    });
    await pool.query(
      `INSERT INTO ${table("sessions")}(id,token_hash,state,updated_at)
       SELECT id,token_hash,state,updated_at FROM jsonb_to_recordset($1::jsonb)
       AS rows(id text,token_hash text,state jsonb,updated_at timestamptz)`,
      [
        JSON.stringify([
          ...idle,
          {
            id: "only-active",
            token_hash: "only-active-token",
            state: active,
            updated_at: new Date().toISOString(),
          },
        ]),
      ],
    );
    await workerTick(freshPrices);
    const result = await pool.query(
      `SELECT state FROM ${table("sessions")} WHERE id='only-active'`,
    );
    expect(result.rows[0].state.plans[0].lastEvaluation).toBeDefined();
    expect(result.rows[0].state.plans[0].lastEvaluation.outcome).toBe("false");
    expect(result.rows[0].state.prices.bitcoin.source).toBe("coingecko");
    expect(result.rows[0].state.market.updatedAt).toBe(
      freshPrices.bitcoin.fetchedAt,
    );
    const untouched = await pool.query(
      `SELECT count(*) FILTER (WHERE updated_at=$1::timestamptz) AS unchanged,
       count(*) FILTER (WHERE state->'plans'->0->'lastEvaluation' IS NOT NULL) AS evaluated
       FROM ${table("sessions")} WHERE id LIKE 'idle-%'`,
      [before],
    );
    expect(Number(untouched.rows[0].unchanged)).toBe(1200);
    expect(Number(untouched.rows[0].evaluated)).toBe(0);
    const activeAfterFirst = await pool.query(
      `SELECT updated_at FROM ${table("sessions")} WHERE id='only-active'`,
    );
    expect(
      new Date(activeAfterFirst.rows[0].updated_at).getTime(),
    ).toBeGreaterThan(Date.parse(before));
  });
});
