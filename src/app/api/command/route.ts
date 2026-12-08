import { withSession, readBody } from "@/server/http";
import { command } from "@/server/commands";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) => command(session.id, await readBody(request, 128 * 1024)),
    true,
  );
}
