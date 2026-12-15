import { ZodError } from "zod";
import { AppError } from "./errors";
import { getSession, type SessionContext } from "./session";
import { canonicalOrigin } from "./config";
import { publicLiveResponse } from "./public-live";

const requests = new Map<string, { start: number; count: number }>();
export function checkOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const expected = canonicalOrigin(request);
  if (!origin || origin !== expected)
    throw new AppError(403, "This action must be requested from this app.");
}

export async function readBody(
  request: Request,
  maxBytes = 16384,
): Promise<unknown> {
  if (!request.headers.get("content-type")?.includes("application/json"))
    throw new AppError(415, "Expected application/json.");
  if (Number(request.headers.get("content-length") || 0) > maxBytes)
    throw new AppError(413, "Request body is too large.");
  const reader = request.body?.getReader();
  if (!reader) throw new AppError(400, "Missing request body.");
  let size = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new AppError(413, "Request body is too large.");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new AppError(400, "Invalid JSON body.");
  }
}

export function json(value: unknown, status = 200, session?: SessionContext) {
  return Response.json(value, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(session?.setCookie ? { "Set-Cookie": session.setCookie } : {}),
    },
  });
}

export async function withSession(
  request: Request,
  fn: (session: SessionContext) => Promise<unknown>,
  mutate = false,
) {
  let session: SessionContext | undefined;
  try {
    if (mutate) checkOrigin(request);
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    const now = Date.now();
    const key = ip + ":" + (mutate ? "write" : "read");
    const rate = requests.get(key);
    if (!rate || now - rate.start > 60000)
      requests.set(key, { start: now, count: 1 });
    else if (++rate.count > (mutate ? 120 : 300))
      throw new AppError(429, "Too many requests. Try again shortly.");
    if (requests.size > 10000)
      for (const [k, v] of requests)
        if (now - v.start > 60000) requests.delete(k);
    session = await getSession(request);
    return json(publicLiveResponse(await fn(session)), 200, session);
  } catch (error) {
    if (error instanceof AppError)
      return json({ error: error.message }, error.status, session);
    if (error instanceof ZodError)
      return json(
        { error: error.issues.map((x) => x.message).join(" ") },
        400,
        session,
      );
    console.error(
      "Request failed:",
      error instanceof Error ? error.name : "Unexpected failure",
    );
    return json(
      {
        error:
          "Oskren couldn’t finish that request. Please try again in a moment.",
      },
      503,
      session,
    );
  }
}
