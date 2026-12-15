import { z } from "zod";
import { withSession, readBody } from "@/server/http";
import { automationCommand, listAutomations } from "@/server/automation";
export const runtime = "nodejs";
export async function GET(request: Request) {
  return withSession(request, (session) => {
    const mode = z
      .enum(["paper", "wallet"])
      .optional()
      .parse(new URL(request.url).searchParams.get("mode") ?? undefined);
    return listAutomations(session.id, undefined, mode);
  });
}
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) =>
      automationCommand(session.id, await readBody(request, 65536)),
    true,
  );
}
