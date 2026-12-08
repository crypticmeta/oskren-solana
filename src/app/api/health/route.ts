import { pool, table } from "@/server/db";
import { json } from "@/server/http";
export const runtime = "nodejs";
export async function GET() {
  try {
    const result = await pool.query(
      `SELECT last_seen_at,error FROM ${table("worker_status")} WHERE id=1`,
    );
    const workerReady = Boolean(
      result.rowCount &&
      !result.rows[0].error &&
      Date.now() - result.rows[0].last_seen_at.getTime() < 15000,
    );
    return json(
      {
        database: "ready",
        worker: workerReady ? "ready" : "unavailable",
        mode: "paper-and-wallet-approved",
      },
      workerReady ? 200 : 503,
    );
  } catch {
    return json(
      {
        database: "unavailable",
        worker: "unknown",
        mode: "paper-and-wallet-approved",
      },
      503,
    );
  }
}
