import { withSession, readBody } from "@/server/http";
import { verifyWallet } from "@/server/wallet";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) =>
      verifyWallet(session.id, await readBody(request), session.credentialId),
    true,
  );
}
