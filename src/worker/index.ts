import "dotenv/config";
import { pool, table } from "../server/db";
import { workerTick } from "../server/engine";
import { automationTick } from "../server/automation";
import { processLiveOutbox } from "../server/live";
import { processAutomationExecutions } from "../server/automation-execution";
import { fetchCoinGeckoPrices, collectLiveTokenMints } from "../server/market";
import { publishMarketSnapshot } from "../server/market-snapshot";
import type { Prices } from "../core";
import {
  marketPollIntervalSeconds,
  observationMaxAgeSeconds,
} from "../server/config";

let stopped = false;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    stopped = true;
  });
let prices: Prices | undefined;
let marketError: string | undefined;
let nextMarketFetch = 0;
const pollMs = marketPollIntervalSeconds() * 1000;
observationMaxAgeSeconds();
async function main() {
  console.log(
    "Strategy worker starting. Live wallet strategies use owner-funded execution budgets and authorised vault permissions.",
  );
  const heartbeat = setInterval(() => {
    void pool
      .query(
        `INSERT INTO ${table("worker_status")}(id,last_seen_at) VALUES(1,now()) ON CONFLICT(id) DO UPDATE SET last_seen_at=now()`,
      )
      .catch(() => console.error("Worker heartbeat could not be persisted."));
  }, 5000);
  try {
    while (!stopped) {
      try {
        const live = await pool.query(
          `SELECT 1 FROM ${table("sessions")} WHERE state->'market'->>'mode'='live' LIMIT 1`,
        );
        if (live.rowCount && Date.now() >= nextMarketFetch) {
          nextMarketFetch = Date.now() + pollMs;
          const refreshStartedAt = new Date().toISOString();
          try {
            const mints = await collectLiveTokenMints();
            prices = await fetchCoinGeckoPrices(mints);
            marketError = undefined;
          } catch (error) {
            marketError =
              "Live market prices are temporarily unavailable. Your trades will wait for fresh prices.";
            prices = undefined;
            console.error(
              "CoinGecko refresh failed:",
              error instanceof Error ? error.message : "Market request failed.",
            );
          }
          // Publish once per provider refresh, before evaluating individual plans.
          // Reading an idle workspace never needs its own CoinGecko request or write.
          await publishMarketSnapshot(prices, marketError, refreshStartedAt);
        }
        // Evaluation reads the atomic shared snapshot, including quotes registered during a refresh.
        await workerTick(undefined, undefined, true);
        await automationTick(Date.now(), 100, "wallet");
        await processLiveOutbox(2);
        await processAutomationExecutions(2);
        await pool.query(
          `UPDATE ${table("worker_status")} SET last_evaluated_at=now() WHERE id=1`,
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Worker iteration failed.";
        console.error("Worker iteration failed:", message);
        try {
          await pool.query(
            `INSERT INTO ${table("worker_status")}(id,last_seen_at,error) VALUES(1,now(),$1) ON CONFLICT(id) DO UPDATE SET last_seen_at=now(),error=$1`,
            ["The worker could not finish its latest cycle."],
          );
        } catch {}
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  } finally {
    clearInterval(heartbeat);
    await pool.end();
  }
}
main().catch(() => {
  console.error("Worker stopped unexpectedly.");
  process.exitCode = 1;
});
