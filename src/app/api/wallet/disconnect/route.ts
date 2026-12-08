import { withSession, readBody } from "../../../../server/http";
import { disconnectWallet } from "../../../../server/wallet";
import { z } from "zod";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return withSession(
    request,
    async (session) => {
      z.object({})
        .strict()
        .parse(await readBody(request));
      return disconnectWallet(session.id);
    },
    true,
  );
}
