import { withSession, readBody } from "@/server/http";
import {
  executionBudgetState,
  executionBudgetCommand,
} from "@/server/execution-budget-api";
export const runtime = "nodejs";
export async function GET(r: Request) {
  return withSession(r, (s) => executionBudgetState(s.id));
}
export async function POST(r: Request) {
  return withSession(
    r,
    async (s) => executionBudgetCommand(s.id, await readBody(r)),
    true,
  );
}
