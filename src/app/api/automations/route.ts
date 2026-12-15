import { z } from "zod";
import { withSession, readBody } from "@/server/http";
import { automationCommand, listAutomations } from "@/server/automation";
import { requirePublicLiveInput } from "@/server/public-live";
import { AppError } from "@/server/errors";
export const runtime = "nodejs";
export async function GET(request: Request) {
  return withSession(request, (session) => {
    const mode = z
      .enum(["paper", "wallet"])
      .optional()
      .parse(new URL(request.url).searchParams.get("mode") ?? undefined);
    if (mode === "paper")
      throw new AppError(410, "Simulation is no longer available.");
    return listAutomations(session.id, undefined, "wallet");
  });
}
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) => {
      const input = await readBody(request, 65536);
      requirePublicLiveInput(input);
      // Bind id-only historical links to the public Live partition too.
      return automationCommand(
        session.id,
        input && typeof input === "object"
          ? { ...input, mode: "wallet" }
          : input,
      );
    },
    true,
  );
}
