import { withSession, readBody } from "@/server/http";
import { graphVaultCommand, listGraphVaultGroups } from "@/server/graph-vault";
import { z } from "zod";
export const runtime = "nodejs";
export async function GET(request: Request) {
  return withSession(request, (s) =>
    listGraphVaultGroups(
      s.id,
      z
        .enum(["paper", "wallet"])
        .parse(new URL(request.url).searchParams.get("mode") || "wallet"),
    ),
  );
}
export async function POST(request: Request) {
  return withSession(
    request,
    async (s) => graphVaultCommand(s.id, await readBody(request, 400000)),
    true,
  );
}
