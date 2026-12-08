import { withSession, readBody } from "@/server/http";
import { reconcileLive } from "@/server/live";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) => reconcileLive(session.id, await readBody(request)),
    true,
  );
}
