import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { createReplayPrices } from "../src/core";

process.env.ALLOW_REPLAY_FIXTURES = "true";
process.env.DB_SCHEMA = `exit_engine_test_${process.pid}`;
const { pool, migrate, table } = await import("../src/server/db");
const { getSession, readState } = await import("../src/server/session");
const { command } = await import("../src/server/commands");
const { evaluateSession, processQueuedJobs, workerTick } =
  await import("../src/server/engine");
const { walletChallenge, verifyWallet, importWallet } =
  await import("../src/server/wallet");
const { checkOrigin, readBody } = await import("../src/server/http");

async function session() {
  return getSession(new Request("http://localhost:3000/api/state"));
}
async function plan(sessionId: string) {
  const state = await command(sessionId, {
    type: "createPlan",
    name: "BTC risk exit",
    basketId: "speculative",
    signalId: "bitcoin",
    operator: "lte",
    threshold: "90000",
    sellBps: 5000,
  });
  const id = state.plans.at(-1)!.id;
  await command(sessionId, { type: "activate", planId: id });
  return id;
}

describe.skipIf(!process.env.DATABASE_URL)(
  "PostgreSQL paper engine integration",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
      await pool.end();
    });

    it("isolates anonymous portfolios and rejects cross-session object references", async () => {
      const a = await session(),
        b = await session();
      const first = await getSession(
        new Request("http://localhost:3000/api/state", {
          headers: { cookie: a.setCookie!.split(";")[0] },
        }),
      );
      expect(first.id).toBe(a.id);
      const id = await plan(a.id);
      await expect(
        command(b.id, { type: "cancel", planId: id }),
      ).rejects.toMatchObject({ status: 404 });
      expect((await readState(b.id)).plans).toHaveLength(0);
    });

    it("commits a durable job with a one-shot trigger and settles once across concurrent workers", async () => {
      const s = await session();
      const id = await plan(s.id);
      const initial = (await readState(s.id)).portfolio!;
      await command(s.id, { type: "replayTick", scenario: "trigger" });
      await Promise.all([evaluateSession(s.id), evaluateSession(s.id)]);
      let state = await readState(s.id);
      expect(state.runs).toHaveLength(1);
      expect(state.plans.find((p) => p.id === id)!.status).toBe("triggered");
      expect(
        (
          await pool.query(
            `SELECT status FROM ${table("exit_jobs")} WHERE session_id=$1`,
            [s.id],
          )
        ).rows[0].status,
      ).toBe("queued");
      await Promise.all([processQueuedJobs(), processQueuedJobs()]);
      state = await readState(s.id);
      expect(state.runs[0].status).toBe("simulated");
      expect(state.portfolio!.balances["jupiter-exchange-solana"]).toBe(
        (BigInt(initial.balances["jupiter-exchange-solana"]) / 2n).toString(),
      );
      expect(BigInt(state.portfolio!.paperUsdcAtomic)).toBeGreaterThan(0n);
      expect(state.runs[0].items.every((i) => i.attempts.length === 1)).toBe(
        true,
      );
      const before = JSON.stringify(state.portfolio);
      await workerTick();
      expect(JSON.stringify((await readState(s.id)).portfolio)).toBe(before);
    });

    it("retains failed reservations and retries only unfinished items", async () => {
      const s = await session();
      await plan(s.id);
      await command(s.id, { type: "replayTick", scenario: "partial" });
      await workerTick();
      let state = await readState(s.id);
      const run = state.runs[0];
      expect(run.status).toBe("partial");
      const finished = run.items
        .filter((i) => i.status === "simulated")
        .map((i) => i.id);
      const failed = run.items.find((i) => i.status === "failed")!;
      expect(BigInt(state.portfolio!.reserved[failed.assetId])).toBeGreaterThan(
        0n,
      );
      await command(s.id, { type: "replayTick", scenario: "recover" });
      await command(s.id, { type: "retry", runId: run.id });
      await workerTick();
      state = await readState(s.id);
      expect(state.runs[0].status).toBe("simulated");
      expect(
        state.runs[0].items
          .filter((i) => finished.includes(i.id))
          .every((i) => i.attempts.length === 1),
      ).toBe(true);
      expect(
        state.runs[0].items.find((i) => i.id === failed.id)!.attempts,
      ).toHaveLength(2);
      expect(
        Object.values(state.portfolio!.reserved).every((v) => v === "0"),
      ).toBe(true);
    });

    it("cancels committed unsent jobs and releases reservations without a fill", async () => {
      const s = await session();
      const id = await plan(s.id);
      const balances = (await readState(s.id)).portfolio!.balances;
      await command(s.id, { type: "replayTick", scenario: "trigger" });
      await evaluateSession(s.id);
      await command(s.id, { type: "cancel", planId: id });
      await processQueuedJobs();
      const state = await readState(s.id);
      expect(state.runs[0].status).toBe("cancelled");
      expect(state.portfolio!.balances).toEqual(balances);
      expect(
        Object.values(state.portfolio!.reserved).every((v) => v === "0"),
      ).toBe(true);
    });

    it("does not allow missing or stale observations to trigger a sale", async () => {
      const s = await session();
      await plan(s.id);
      const state = await readState(s.id);
      state.prices.bitcoin.observedAt = new Date(
        Date.now() - 180000,
      ).toISOString();
      await pool.query(`UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`, [
        s.id,
        JSON.stringify(state),
      ]);
      await evaluateSession(s.id);
      const after = await readState(s.id);
      expect(after.plans[0].lastEvaluation!.outcome).toBe("unknown");
      expect(after.runs).toHaveLength(0);
    });

    it("restores sample balances on reset while retaining fills and cancelling unfinished items", async () => {
      const s = await session();
      await plan(s.id);
      await command(s.id, { type: "replayTick", scenario: "partial" });
      await workerTick();
      const before = await readState(s.id);
      const finished = before.runs[0].items.filter(
        (i) => i.status === "simulated",
      );
      const after = await command(s.id, { type: "reset" });
      expect(after.runs[0].status).toBe("cancelled");
      expect(
        after.runs[0].items.filter((i) => i.status === "simulated"),
      ).toEqual(finished);
      expect(after.plans[0].status).toBe("cancelled");
      expect(after.activity.some((e) => e.type === "exit.partial")).toBe(true);
      expect(after.portfolio!.reserved).toEqual({});
      expect(after.portfolio!.paperUsdcAtomic).toBe("0");
      expect(after.walletAddress).toBeUndefined();
    });

    it("continues account-owned jobs beyond legacy browser expiry", async () => {
      const old = await session();
      await plan(old.id);
      await command(old.id, { type: "replayTick", scenario: "trigger" });
      await evaluateSession(old.id);
      await pool.query(
        `UPDATE ${table("sessions")} SET expires_at=now()-interval '1 second' WHERE id=$1`,
        [old.id],
      );
      const fresh = await session();
      await plan(fresh.id);
      await command(fresh.id, { type: "replayTick", scenario: "trigger" });
      await workerTick();
      expect((await readState(fresh.id)).runs[0].status).toBe("simulated");
      expect(
        (
          await pool.query(
            `SELECT status FROM ${table("exit_jobs")} WHERE session_id=$1`,
            [old.id],
          )
        ).rows[0].status,
      ).toBe("done");
      expect((await readState(old.id)).runs[0].status).toBe("simulated");
    });

    it("verifies exact wallet challenges and prevents signature replay", async () => {
      const s = await session();
      const keys = nacl.sign.keyPair();
      const address = bs58.encode(keys.publicKey);
      const challenge = await walletChallenge(
        s.id,
        { address },
        "http://localhost:3000",
      );
      const signature = Buffer.from(
        nacl.sign.detached(
          new TextEncoder().encode(challenge.challengeText),
          keys.secretKey,
        ),
      ).toString("base64");
      const state = await verifyWallet(s.id, { address, signature });
      expect(state.walletAddress).toBe(address);
      await expect(
        verifyWallet(s.id, { address, signature }),
      ).rejects.toMatchObject({ status: 401 });
      const another = await session();
      await expect(
        verifyWallet(another.id, { address, signature }),
      ).rejects.toMatchObject({ status: 401 });
    });

    it("blocks cross-origin writes and oversized request bodies", async () => {
      expect(() =>
        checkOrigin(
          new Request("http://localhost:3000/api/command", {
            headers: { origin: "https://attacker.example" },
          }),
        ),
      ).toThrow();
      expect(() =>
        checkOrigin(new Request("http://localhost:3000/api/command")),
      ).toThrow();
      await expect(
        readBody(
          new Request("http://localhost:3000/api/command", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "x".repeat(17000) }),
          }),
        ),
      ).rejects.toMatchObject({ status: 413 });
    });

    it("rejects a second unsettled plan and unsupported target assets", async () => {
      const s = await session();
      await plan(s.id);
      let state = await command(s.id, {
        type: "createPlan",
        name: "Other exit",
        basketId: "speculative",
        signalId: "solana",
        operator: "lte",
        threshold: "100",
        sellBps: 2500,
      });
      await expect(
        command(s.id, { type: "activate", planId: state.plans.at(-1)!.id }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        command(s.id, {
          type: "createBasket",
          name: "Bad",
          assetIds: ["bitcoin"],
        }),
      ).rejects.toBeDefined();
    });

    it("uses the configured origin even when a request has a forged host", () => {
      const previous = process.env.APP_URL;
      process.env.APP_URL = "https://trusted.example";
      try {
        expect(() =>
          checkOrigin(
            new Request("https://forged.example/api/command", {
              headers: { origin: "https://forged.example" },
            }),
          ),
        ).toThrow();
        expect(() =>
          checkOrigin(
            new Request("https://internal.example/api/command", {
              headers: { origin: "https://trusted.example" },
            }),
          ),
        ).not.toThrow();
      } finally {
        if (previous === undefined) delete process.env.APP_URL;
        else process.env.APP_URL = previous;
      }
    });

    it("applies a stricter configured freshness limit to paper valuations", async () => {
      const previous = process.env.MAX_OBSERVATION_AGE_SECONDS;
      process.env.MAX_OBSERVATION_AGE_SECONDS = "30";
      try {
        const s = await session();
        await plan(s.id);
        await command(s.id, { type: "replayTick", scenario: "trigger" });
        const state = await readState(s.id);
        state.prices.bonk.observedAt = new Date(
          Date.now() - 45000,
        ).toISOString();
        await pool.query(
          `UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`,
          [s.id, JSON.stringify(state)],
        );
        await workerTick();
        const result = await readState(s.id);
        expect(result.runs[0].status).toBe("partial");
        expect(
          result.runs[0].items.find((i) => i.assetId === "bonk")!.status,
        ).toBe("failed");
      } finally {
        if (previous === undefined)
          delete process.env.MAX_OBSERVATION_AGE_SECONDS;
        else process.env.MAX_OBSERVATION_AGE_SECONDS = previous;
      }
    });

    it("does not expose malformed RPC configuration in errors or change the current portfolio", async () => {
      const previous = process.env.SOLANA_RPC_URL;
      const previousHelius = process.env.HELIUS_API_KEY;
      delete process.env.HELIUS_API_KEY;
      process.env.SOLANA_RPC_URL = "https://:redaction-sentinel";
      try {
        const s = await session();
        const state = await readState(s.id);
        state.walletAddress = bs58.encode(nacl.sign.keyPair().publicKey);
        state.market.mode = "live";
        await pool.query(
          `UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`,
          [s.id, JSON.stringify(state)],
        );
        await expect(importWallet(s.id)).rejects.toMatchObject({
          status: 503,
          message: "Oskren couldn’t connect to Solana. Please try again later.",
        });
        expect((await readState(s.id)).portfolio).toBeNull();
        expect((await readState(s.id)).walletImport?.status).toBe("error");
      } finally {
        if (previous === undefined) delete process.env.SOLANA_RPC_URL;
        else process.env.SOLANA_RPC_URL = previous;
        if (previousHelius === undefined) delete process.env.HELIUS_API_KEY;
        else process.env.HELIUS_API_KEY = previousHelius;
      }
    });

    it("preserves recorded replay provenance through a live switch and reset without backfilling legacy runs", async () => {
      const oldKey = process.env.COINGECKO_API_KEY;
      process.env.COINGECKO_API_KEY = "integration-test-no-network";
      try {
        const s = await session();
        await plan(s.id);
        await command(s.id, { type: "replayTick", scenario: "trigger" });
        const observations = (await readState(s.id)).prices;
        await evaluateSession(s.id);
        await processQueuedJobs();
        let state = await readState(s.id);
        const completed = state.runs[0];
        expect(completed.dataSource).toBe("replay");
        for (const item of completed.items) {
          expect(item.attempts[0]).toMatchObject({
            dataSource: "replay",
            tokenObservedAt: observations[item.assetId].observedAt,
            usdcObservedAt: observations["usd-coin"].observedAt,
          });
        }
        await command(s.id, { type: "setMarketMode", mode: "live" });
        state = await command(s.id, { type: "reset" });
        expect(state.runs[0]).toEqual(completed);
        delete state.runs[0].dataSource;
        for (const item of state.runs[0].items)
          for (const attempt of item.attempts) {
            delete attempt.dataSource;
            delete attempt.tokenObservedAt;
            delete attempt.usdcObservedAt;
          }
        await pool.query(
          `UPDATE ${table("sessions")} SET state=$2 WHERE id=$1`,
          [s.id, JSON.stringify(state)],
        );
        state = await command(s.id, { type: "reset" });
        expect(state.runs[0].dataSource).toBeUndefined();
        expect(
          state.runs[0].items.every((i) =>
            i.attempts.every(
              (a) =>
                a.dataSource === undefined && a.tokenObservedAt === undefined,
            ),
          ),
        ).toBe(true);
      } finally {
        if (oldKey === undefined) delete process.env.COINGECKO_API_KEY;
        else process.env.COINGECKO_API_KEY = oldKey;
      }
    });

    it("clears old observations at a source switch and forbids changing source with unsettled work", async () => {
      const oldKey = process.env.COINGECKO_API_KEY;
      process.env.COINGECKO_API_KEY = "integration-test-no-network";
      try {
        const s = await session();
        let state = await command(s.id, {
          type: "setMarketMode",
          mode: "live",
        });
        expect(state.prices).toEqual({});
        expect(state.market.mode).toBe("live");
        const id = await plan(s.id);
        await evaluateSession(s.id);
        state = await readState(s.id);
        expect(state.plans[0].lastEvaluation!.outcome).toBe("unknown");
        expect(state.runs).toHaveLength(0);
        await expect(
          command(s.id, { type: "setMarketMode", mode: "replay" }),
        ).rejects.toMatchObject({ status: 409 });
        const livePrices = createReplayPrices();
        for (const observation of Object.values(livePrices))
          observation.source = "coingecko";
        livePrices.bitcoin.priceUsd = "80000";
        await evaluateSession(s.id, livePrices);
        state = await readState(s.id);
        expect(state.runs).toHaveLength(1);
        expect(
          Object.values(state.prices).every((p) => p.source === "coingecko"),
        ).toBe(true);
        await command(s.id, { type: "cancel", planId: id });
        state = await command(s.id, { type: "setMarketMode", mode: "replay" });
        expect(
          Object.values(state.prices).every((p) => p.source === "replay"),
        ).toBe(true);
        expect(state.portfolio!.source).toBe("replay");
      } finally {
        if (oldKey === undefined) delete process.env.COINGECKO_API_KEY;
        else process.env.COINGECKO_API_KEY = oldKey;
      }
    });
  },
);
