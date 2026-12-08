import { describe, expect, it } from "vitest";
import {
  walletImportIsReading,
  WALLET_IMPORT_PENDING_MS,
} from "../src/core/wallet-import";
import { walletRecoveryAction } from "../src/client/wallet";
describe("wallet import reading lease", () => {
  const now = Date.UTC(2026, 11, 6);
  const reading = {
    status: "pending",
    phase: "reading" as const,
    startedAt: new Date(now).toISOString(),
  };
  it("blocks duplicate reads only during the active reading interval", () => {
    expect(walletImportIsReading(reading, now)).toBe(true);
    expect(
      walletImportIsReading(reading, now + WALLET_IMPORT_PENDING_MS - 1),
    ).toBe(true);
    expect(walletImportIsReading(reading, now + WALLET_IMPORT_PENDING_MS)).toBe(
      false,
    );
  });
  it("allows verified-only, legacy, invalid, future and completed imports to recover", () => {
    for (const value of [
      undefined,
      { status: "pending" },
      { ...reading, phase: "verified" as const },
      { ...reading, startedAt: "invalid" },
      { ...reading, startedAt: new Date(now + 1).toISOString() },
      { ...reading, status: "ready" },
      { ...reading, status: "error" },
    ])
      expect(walletImportIsReading(value, now)).toBe(false);
  });
  it("routes an active import refusal to a status check instead of a duplicate mutation", () => {
    expect(
      walletRecoveryAction(
        new Error(
          "Wallet balances are already loading. Check wallet status before trying again.",
        ),
      ),
    ).toMatchObject({ kind: "check" });
  });
});
