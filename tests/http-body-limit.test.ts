import { afterEach, expect, it, vi } from "vitest";
import { flowGraphSchema } from "../src/core/flow";
const command = vi.hoisted(() =>
  vi.fn(async (_id: string, _body: unknown) => ({ ok: true })),
);
vi.mock("../src/server/commands", () => ({ command }));
vi.mock("../src/server/session", () => ({
  getSession: async () => ({ id: "body-test" }),
}));
import { readBody } from "../src/server/http";
import { POST } from "../src/app/api/command/route";
afterEach(() => {
  vi.unstubAllEnvs();
  command.mockClear();
});
function largeGraphBody() {
  const nodes: unknown[] = [
    { id: "signal", type: "signal", assetId: "bitcoin" },
    {
      id: "condition",
      type: "condition",
      operator: "lte",
      threshold: "100000",
    },
  ];
  const edges = [
    { id: "signal-condition", source: "signal", target: "condition" },
  ];
  for (let i = 0; i < 98; i++) {
    const id = `buy-${i}-` + "x".repeat(28);
    nodes.push({
      id,
      type: "buy",
      assetIds: ["jupiter-exchange-solana", "bonk", "dogwifcoin"],
      budgetUsdc: "10",
      position: { x: 1000 + i * 10, y: 2000 + i * 10 },
    });
    edges.push({ id: `edge-${i}`, source: "condition", target: id });
  }
  const flow = { version: 1, nodes, edges };
  expect(flowGraphSchema.safeParse(flow).success).toBe(true);
  return { type: "createFlowPlan", flow, executionMode: "wallet" };
}
function request(body: string, extraHeaders: Record<string, string> = {}) {
  return new Request("http://localhost/api/command", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost",
      ...extraHeaders,
    },
    body,
  });
}
it("accepts a valid large graph only through the bounded command-route allowance", async () => {
  vi.stubEnv("APP_URL", "http://localhost");
  const body = largeGraphBody();
  const serialized = JSON.stringify(body);
  expect(Buffer.byteLength(serialized)).toBeGreaterThan(16384);
  const response = await POST(request(serialized));
  expect(response.status).toBe(200);
  expect(command).toHaveBeenCalledWith("body-test", body);
});
it("preserves the default 16KiB limit for other request readers even if a client supplies a larger header limit", async () => {
  const serialized = JSON.stringify(largeGraphBody());
  await expect(
    readBody(request(serialized, { "x-max-bytes": "999999" })),
  ).rejects.toMatchObject({ status: 413 });
});
it("rejects command payloads beyond128KiB without invoking command handling", async () => {
  vi.stubEnv("APP_URL", "http://localhost");
  const response = await POST(
    request(JSON.stringify({ padding: "x".repeat(128 * 1024) })),
  );
  expect(response.status).toBe(413);
  expect(command).not.toHaveBeenCalled();
});
