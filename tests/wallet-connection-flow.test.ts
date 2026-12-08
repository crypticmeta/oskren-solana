import { describe, expect, it, vi } from "vitest";
import {
  runWalletConnection,
  WalletConnectionCancelled,
} from "../src/client/wallet-connection-flow";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  let active = true;
  const flow = {
    isCurrent: () => active,
    onStage: vi.fn(),
    verifiedAddress: undefined as string | undefined,
    hasUnsettled: false,
    connect: vi.fn(async () => "account-a"),
    challenge: vi.fn(async () => "one-use challenge for account-a"),
    sign: vi.fn(async () => ({ address: "account-a", signature: "proof" })),
    verify: vi.fn(async () => undefined),
    importBalances: vi.fn(async () => undefined),
    refresh: vi.fn(async () => ({ walletAddress: "account-a" })),
  };
  return {
    flow,
    cancel: () => {
      active = false;
    },
  };
}

describe("wallet connection lifecycle", () => {
  it("verifies the selected account before importing balances", async () => {
    const { flow } = fixture();
    await expect(runWalletConnection(flow)).resolves.toBe("connected");
    expect(flow.challenge).toHaveBeenCalledWith("account-a");
    expect(flow.sign).toHaveBeenCalledWith(
      "one-use challenge for account-a",
      "account-a",
    );
    expect(flow.verify).toHaveBeenCalledWith({
      address: "account-a",
      signature: "proof",
    });
    expect(flow.verify.mock.invocationCallOrder[0]).toBeLessThan(
      flow.importBalances.mock.invocationCallOrder[0],
    );
    expect(flow.onStage.mock.calls.flat()).toEqual([
      "connecting",
      "preparing",
      "signing",
      "verifying",
      "importing",
    ]);
  });

  it("does not request a signature or verify after a cancelled provider connection", async () => {
    const { flow, cancel } = fixture();
    const connection = deferred<string>();
    flow.connect.mockReturnValue(connection.promise);
    const result = runWalletConnection(flow);
    cancel();
    connection.resolve("account-a");
    await expect(result).rejects.toBeInstanceOf(WalletConnectionCancelled);
    expect(flow.challenge).not.toHaveBeenCalled();
    expect(flow.sign).not.toHaveBeenCalled();
    expect(flow.verify).not.toHaveBeenCalled();
  });

  it("does not open a signature prompt after the challenge request was abandoned", async () => {
    const { flow, cancel } = fixture();
    const challenge = deferred<string>();
    flow.challenge.mockImplementation(async () => {
      cancel();
      return challenge.promise;
    });
    const result = runWalletConnection(flow);
    await Promise.resolve();
    challenge.resolve("challenge");
    await expect(result).rejects.toBeInstanceOf(WalletConnectionCancelled);
    expect(flow.sign).not.toHaveBeenCalled();
    expect(flow.verify).not.toHaveBeenCalled();
  });

  it("ignores a late signature from an abandoned attempt", async () => {
    const { flow, cancel } = fixture();
    flow.sign.mockImplementation(async () => {
      cancel();
      return { address: "account-a", signature: "late-proof" };
    });
    await expect(runWalletConnection(flow)).rejects.toBeInstanceOf(
      WalletConnectionCancelled,
    );
    expect(flow.verify).not.toHaveBeenCalled();
    expect(flow.importBalances).not.toHaveBeenCalled();
  });

  it("rejects an account change before sending any verification proof", async () => {
    const { flow } = fixture();
    flow.sign.mockResolvedValue({ address: "account-b", signature: "proof" });
    await expect(runWalletConnection(flow)).rejects.toThrow("account changed");
    expect(flow.verify).not.toHaveBeenCalled();
    expect(flow.importBalances).not.toHaveBeenCalled();
  });

  it("reconnects the verified account without replacing an unsettled snapshot", async () => {
    const { flow } = fixture();
    flow.verifiedAddress = "account-a";
    flow.hasUnsettled = true;
    await expect(runWalletConnection(flow)).resolves.toBe("reconnected");
    expect(flow.refresh).toHaveBeenCalledOnce();
    expect(flow.challenge).not.toHaveBeenCalled();
    expect(flow.sign).not.toHaveBeenCalled();
    expect(flow.verify).not.toHaveBeenCalled();
    expect(flow.importBalances).not.toHaveBeenCalled();
  });

  it("keeps verification complete when balance import fails, so import can be retried separately", async () => {
    const { flow } = fixture();
    flow.importBalances.mockRejectedValue(new Error("RPC unavailable"));
    await expect(runWalletConnection(flow)).rejects.toThrow("RPC unavailable");
    expect(flow.verify).toHaveBeenCalledOnce();
    expect(flow.onStage).toHaveBeenLastCalledWith("importing");
  });
});

it("prepares a challenge before asking the user to sign", async () => {
  const { flow } = fixture();
  const challenge = deferred<string>();
  flow.challenge.mockReturnValue(challenge.promise);
  const result = runWalletConnection(flow);
  await Promise.resolve();
  expect(flow.onStage).toHaveBeenLastCalledWith("preparing");
  expect(flow.sign).not.toHaveBeenCalled();
  challenge.resolve("challenge");
  await result;
});
it("rejects a failed or changed-account strict reconnect", async () => {
  const { flow } = fixture();
  flow.verifiedAddress = "account-a";
  flow.hasUnsettled = true;
  flow.refresh.mockRejectedValueOnce(new Error("offline"));
  await expect(runWalletConnection(flow)).rejects.toThrow("offline");
  expect(flow.onStage).toHaveBeenLastCalledWith("reconnecting");
  flow.refresh.mockResolvedValueOnce({ walletAddress: "account-b" });
  await expect(runWalletConnection(flow)).rejects.toThrow("account changed");
  expect(flow.verify).not.toHaveBeenCalled();
  expect(flow.importBalances).not.toHaveBeenCalled();
});
