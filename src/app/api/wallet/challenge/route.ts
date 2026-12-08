import { withSession, readBody } from "@/server/http";
import { walletChallenge } from "@/server/wallet";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) =>
      walletChallenge(
        session.id,
        await readBody(request),
        request.headers.get("origin")!,
      ),
    true,
  );
}
