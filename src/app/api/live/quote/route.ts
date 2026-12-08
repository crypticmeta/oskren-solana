import { withSession, readBody } from "@/server/http";
import { quoteLive } from "@/server/live";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) => quoteLive(session.id, await readBody(request)),
    true,
  );
}
