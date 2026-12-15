import { withSession, readBody } from "@/server/http";
import { command } from "@/server/commands";
import { readState } from "@/server/session";
import {
  requireLivePlanOperation,
  requirePublicLiveInput,
} from "@/server/public-live";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) => {
      const input = await readBody(request, 128 * 1024);
      requirePublicLiveInput(input);
      if (
        input &&
        typeof input === "object" &&
        ("planId" in input || "runId" in input)
      )
        requireLivePlanOperation(await readState(session.id), input);
      if (
        input &&
        typeof input === "object" &&
        "type" in input &&
        input.type === "createPlan" &&
        !("executionMode" in input)
      )
        return command(session.id, { ...input, executionMode: "wallet" });
      return command(session.id, input);
    },
    true,
  );
}
