import { withSession, readBody } from "@/server/http";
import { vaultCommand } from "@/server/automation-execution";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) => vaultCommand(session.id, await readBody(request)),
    true,
  );
}
