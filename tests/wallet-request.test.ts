import { describe, expect, it, vi } from "vitest";
import type { AppState } from "../src/core/types";
import {
  runWalletRequest,
  walletOperationOutcome,
  walletOperationCanRetry,
  WalletRequestRejected,
  WalletRequestUncertain,
  type WalletOperation,
} from "../src/client/wallet-request";
import { walletRecoveryAction } from "../src/client/wallet";
const state = (changes: Partial<AppState> = {}) =>
  ({
    walletAddress: "a",
    walletImport: { id: "new", address: "a", status: "ready" },
    portfolio: { id: "new-snapshot", source: "wallet", walletAddress: "a" },
    ...changes,
  }) as AppState;
const operation: WalletOperation = {
  action: "import",
  address: "a",
  baselineImportId: "old",
  baselinePortfolioId: "old-snapshot",
};
const transportFailure = async () => {
  throw new TypeError("Failed to fetch");
};
describe("bounded wallet request recovery", () => {
  it("accepts an authoritative new import after a lost response", async () => {
    const recovered = state();
    const onRecovered = vi.fn();
    await expect(
      runWalletRequest({
        operation,
        mutate: transportFailure,
        read: async () => recovered,
        onRecovered,
      }),
    ).resolves.toBe(recovered);
    expect(onRecovered).toHaveBeenCalledWith(recovered);
  });
  it.each([
    state({ walletImport: { id: "old", address: "a", status: "ready" } }),
    state({
      portfolio: {
        id: "old-snapshot",
        source: "wallet",
        walletAddress: "a",
      } as AppState["portfolio"],
    }),
    state({ walletAddress: "b" }),
    state({ walletImport: { id: "new", address: "a", status: "pending" } }),
  ])(
    "does not call an old, pending or unrelated snapshot completed",
    async (recovered) => {
      await expect(
        runWalletRequest({
          operation,
          mutate: transportFailure,
          read: async () => recovered,
          onRecovered: () => {},
        }),
      ).rejects.toBeInstanceOf(WalletRequestUncertain);
      expect(walletOperationOutcome(operation, recovered)).toBe("unknown");
    },
  );
  it("distinguishes a persisted import failure from an unsettled request", () => {
    expect(
      walletOperationOutcome(
        operation,
        state({ walletImport: { id: "new", address: "a", status: "error" } }),
      ),
    ).toBe("failed");
    expect(
      walletOperationOutcome(
        operation,
        state({ walletImport: { id: "old", address: "a", status: "error" } }),
      ),
    ).toBe("unknown");
  });
  it("never turns an explicit server refusal into success from a snapshot", async () => {
    const refusal = new WalletRequestRejected(
      "Live market data is required before importing wallet balances.",
    );
    await expect(
      runWalletRequest({
        operation,
        mutate: async () => {
          throw refusal;
        },
        read: async () => state(),
        onRecovered: () => {},
      }),
    ).rejects.toBe(refusal);
    expect(walletRecoveryAction(refusal).kind).toBe("market");
  });
  it.each([
    [{ action: "verify", address: "a" }, state()],
    [{ action: "disconnect" }, state({ walletAddress: undefined })],
  ] as const)(
    "recovers authoritative authentication and disconnect completion",
    async (op, recovered) => {
      await expect(
        runWalletRequest({
          operation: op,
          mutate: transportFailure,
          read: async () => recovered,
          onRecovered: () => {},
        }),
      ).resolves.toBe(recovered);
    },
  );
  it("provides finite abort signals to pending mutation and recovery reads", async () => {
    const abortWait = (signal: AbortSignal) =>
      new Promise<AppState>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    const request = runWalletRequest({
      operation,
      mutate: abortWait,
      read: abortWait,
      onRecovered: () => {},
      mutationTimeoutMs: 5,
      recoveryTimeoutMs: 5,
    });
    const keepAlive = setTimeout(() => {}, 100);
    try {
      await expect(request).rejects.toBeInstanceOf(WalletRequestUncertain);
    } finally {
      clearTimeout(keepAlive);
    }
  });
  it("keeps uncertain outcomes read-only until checked", () => {
    const error = new WalletRequestUncertain(
      operation,
      undefined,
      new Error("offline"),
    );
    expect(walletRecoveryAction(error).kind).toBe("check");
    expect(error.outcome(state())).toBe("completed");
    expect(error.isCompleted(state())).toBe(true);
  });
});

it("does not use an old same-address snapshot as proof of new verification", async () => {
  const operation: WalletOperation = {
    action: "verify",
    address: "a",
    baselineImportId: "old",
  };
  const recovered = state({
    walletImport: { id: "old", address: "a", status: "ready" },
  });
  await expect(
    runWalletRequest({
      operation,
      mutate: transportFailure,
      read: async () => recovered,
      onRecovered: () => {},
    }),
  ).rejects.toBeInstanceOf(WalletRequestUncertain);
  expect(walletOperationOutcome(operation, recovered)).toBe("unknown");
  expect(
    walletOperationOutcome(
      operation,
      state({ walletImport: { id: "new", address: "b", status: "pending" } }),
    ),
  ).toBe("unknown");
  for (const status of ["pending", "ready", "error"] as const)
    expect(
      walletOperationOutcome(
        operation,
        state({ walletImport: { id: "new", address: "a", status } }),
      ),
    ).toBe("completed");
});

describe("explicit retry after an uncertain import lease expires", () => {
  const now = Date.UTC(2026, 11, 6);
  const expired = state({
    walletImport: {
      id: "new",
      address: "a",
      status: "pending",
      phase: "reading",
      startedAt: new Date(now - 60_000).toISOString(),
    },
  });
  it("permits an expired new same-address read without declaring failure", () => {
    expect(walletOperationCanRetry(operation, expired, now)).toBe(true);
    expect(walletOperationOutcome(operation, expired)).toBe("unknown");
    expect(walletOperationCanRetry(operation, expired, now - 1)).toBe(false);
  });
  it("refuses unrelated, unproven and non-reading outcomes", () => {
    const reading = expired.walletImport!;
    for (const recovered of [
      state({ walletAddress: "b", walletImport: reading }),
      state({ walletImport: { ...reading, address: "b" } }),
      state({ walletImport: { ...reading, id: "old" } }),
      state({ walletImport: { ...reading, startedAt: undefined } }),
      state({ walletImport: { ...reading, startedAt: "invalid" } }),
      state({
        walletImport: {
          ...reading,
          startedAt: new Date(now + 1).toISOString(),
        },
      }),
      state({
        walletImport: { ...reading, startedAt: new Date(0).toISOString() },
      }),
      state({ walletImport: { ...reading, phase: "verified" } }),
      state({ walletImport: { ...reading, status: "ready" } }),
    ])
      expect(walletOperationCanRetry(operation, recovered, now)).toBe(false);
    expect(
      walletOperationCanRetry({ ...operation, action: "verify" }, expired, now),
    ).toBe(false);
    expect(
      walletOperationCanRetry(
        { ...operation, action: "disconnect" },
        expired,
        now,
      ),
    ).toBe(false);
  });
});
