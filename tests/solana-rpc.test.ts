import { afterEach, describe, expect, it, vi } from "vitest";
import { solanaRpc } from "../src/server/wallet";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("optional Helius RPC boundary", () => {
  it("sends the existing JSON-RPC request through the configured Helius endpoint", async () => {
    vi.stubEnv("HELIUS_API_KEY", "  test&key/+  ");
    vi.stubEnv("SOLANA_RPC_URL", "https://custom-rpc.example");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ result: "mainnet" }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(solanaRpc("getGenesisHash", [])).resolves.toBe("mainnet");
    const [url, request] = fetchMock.mock.calls[0];
    expect(url.origin).toBe("https://mainnet.helius-rpc.com");
    expect(url.searchParams.get("api-key")).toBe("test&key/+");
    expect(JSON.parse(request.body)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "getGenesisHash",
      params: [],
    });
    expect(request.cache).toBe("no-store");
  });

  it.each(["transport", "http", "json", "rpc"])(
    "keeps the key and provider details out of %s failure messages",
    async (failure) => {
      const key = "helius-redaction-sentinel";
      vi.stubEnv("HELIUS_API_KEY", key);
      const fetchMock = vi.fn();
      if (failure === "transport") {
        fetchMock.mockRejectedValue(
          new Error(
            `Request failed: https://mainnet.helius-rpc.com/?api-key=${key}`,
          ),
        );
      } else if (failure === "http") {
        fetchMock.mockResolvedValue(new Response(key, { status: 401 }));
      } else if (failure === "json") {
        fetchMock.mockResolvedValue(new Response(key));
      } else {
        fetchMock.mockResolvedValue(Response.json({ error: { message: key } }));
      }
      vi.stubGlobal("fetch", fetchMock);

      const error = await solanaRpc("getGenesisHash", []).catch(
        (error: Error) => error,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/Solana network data/);
      expect(error.message).not.toContain(key);
      expect(error.message).not.toContain("helius-rpc.com");
    },
  );
});
