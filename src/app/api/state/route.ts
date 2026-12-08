import { withSession } from "@/server/http";
import { readState } from "@/server/session";
export const runtime = "nodejs";
export async function GET(request: Request) {
  return withSession(request, (session) => readState(session.id));
}
