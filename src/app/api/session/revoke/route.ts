import { z } from "zod";
import { readBody, withSession } from "@/server/http";
import { canonicalOrigin } from "@/server/config";
import { revokeAllCredentials, revokeCredential } from "@/server/session";

export const runtime = "nodejs";
const inputSchema = z
  .object({ allDevices: z.boolean().default(false) })
  .strict();

/** Signing out revokes access only; owner-authorised strategies keep running. */
export async function POST(request: Request) {
  return withSession(
    request,
    async (session) => {
      const { allDevices } = inputSchema.parse(await readBody(request));
      if (allDevices) await revokeAllCredentials(session.id);
      else await revokeCredential(session.id, session.credentialId);
      session.setCookie = `exit_engine_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${canonicalOrigin(request).startsWith("https:") ? "; Secure" : ""}`;
      return { signedOut: true, strategiesContinue: true };
    },
    true,
  );
}
