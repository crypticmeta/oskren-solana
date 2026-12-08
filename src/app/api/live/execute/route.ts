import { withSession, readBody } from "@/server/http";
import { executeLive } from "@/server/live";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) => executeLive(session.id, await readBody(request)),
    true,
  );
}
