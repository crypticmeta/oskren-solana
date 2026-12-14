import { describe, expect, it } from "vitest";
import { AccountRole } from "@solana/kit";
import fixture from "../programs/strategy-vault/fixtures/abi-v1.json";
import {
  buildFreezeInstruction,
  buildInitializeInstruction,
  buildRevokeInstruction,
  buildTradeInstruction,
  buildWithdrawInstruction,
  decodeVaultPolicy,
  deriveTokenAccountAddress,
  deriveVaultAddress,
  encodeInitialize,
  encodeTrade,
  JUPITER_PROGRAM,
  MAX_U64,
  USDC_MINT,
  VAULT_POLICY_SIZE,
  type InitializeVaultInput,
  type TradeVaultInput,
} from "../src/server/vault-protocol";

const input: InitializeVaultInput = {
  ...fixture,
  buyBudget: 100_000_000n,
  maxBuyInput: 1_000_000n,
  sellBudget: 1000n,
  maxSellInput: 100n,
  permissions: { buy: true, sell: true },
};
const trade: TradeVaultInput = {
  programAddress: fixture.programAddress,
  delegate: fixture.delegate,
  vault: fixture.vault,
  baseTokenAccount: fixture.baseTokenAccount,
  assetTokenAccount: fixture.assetTokenAccount,
  direction: "buy",
  amount: 1_000_000n,
  minOut: 100n,
  nonce: 0n,
  validUntilSlot: 150n,
  route: {
    programId: JUPITER_PROGRAM,
    data: Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).toString(
      "base64",
    ),
    accounts: [
      { pubkey: fixture.vault, isSigner: true, isWritable: false },
      { pubkey: fixture.baseTokenAccount, isSigner: false, isWritable: true },
      { pubkey: fixture.assetTokenAccount, isSigner: false, isWritable: true },
    ],
  },
};

describe("strategy vault v1 cross-language protocol", () => {
  it("derives the fixed Rust-compatible PDA and classic token accounts", async () => {
    expect(await deriveVaultAddress(input)).toEqual({
      address: fixture.vault,
      bump: fixture.bump,
    });
    expect(
      await deriveTokenAccountAddress({
        owner: fixture.vault,
        mint: USDC_MINT,
      }),
    ).toBe(fixture.baseTokenAccount);
    expect(
      await deriveTokenAccountAddress({
        owner: fixture.vault,
        mint: fixture.assetMint,
      }),
    ).toBe(fixture.assetTokenAccount);
  });
  it("decodes the shared Rust wire fixture with nonexpiring, bounded permissions", () => {
    const bytes = Buffer.from(fixture.stateHex, "hex");
    expect(bytes).toHaveLength(VAULT_POLICY_SIZE);
    const policy = decodeVaultPolicy(bytes);
    expect(policy).toMatchObject({
      owner: fixture.owner,
      delegate: fixture.delegate,
      id: fixture.id,
      policyHash: fixture.policyHash,
      assetMint: fixture.assetMint,
      baseTokenAccount: fixture.baseTokenAccount,
      assetTokenAccount: fixture.assetTokenAccount,
      buyBudget: 100_000_000n,
      buySpent: 0n,
      maxBuyInput: 1_000_000n,
      sellBudget: 1000n,
      sellSpent: 0n,
      maxSellInput: 100n,
      expiresAt: 0n,
      nextNonce: 0n,
      permissions: { buy: true, sell: true },
      revoked: false,
      frozen: false,
    });
  });
  it("encodes the fixed initialization ABI and requires the owner payer signature", async () => {
    expect(Buffer.from(encodeInitialize(input)).toString("hex")).toBe(
      fixture.initializeHex,
    );
    expect(encodeInitialize(input)).toHaveLength(170);
    const instruction = await buildInitializeInstruction(input);
    expect(instruction.programAddress).toBe(fixture.programAddress);
    expect(instruction.accounts?.[0]).toEqual({
      address: fixture.owner,
      role: AccountRole.WRITABLE_SIGNER,
    });
    expect(instruction.accounts?.[1].address).toBe(fixture.vault);
  });
  it("requests only the executor signature outside CPI and carries the vault CPI signature explicitly", () => {
    const instruction = buildTradeInstruction(trade);
    expect(instruction.accounts?.[0]).toEqual({
      address: fixture.delegate,
      role: AccountRole.READONLY_SIGNER,
    });
    expect(instruction.accounts?.[5]).toEqual({
      address: fixture.vault,
      role: AccountRole.READONLY,
    });
    const bytes = Buffer.from(instruction.data!);
    expect(bytes.readBigUInt64LE(2)).toBe(1_000_000n);
    expect(bytes.readBigUInt64LE(10)).toBe(100n);
    expect(bytes.readUInt16LE(34)).toBe(3);
    expect([...bytes.subarray(36, 39)]).toEqual([2, 1, 1]);
  });
  it("accepts the current provider's exact-in V2 route families", () => {
    for (const discriminator of [
      [187, 100, 250, 204, 49, 196, 175, 20],
      [209, 152, 83, 147, 124, 254, 216, 233],
    ]) {
      expect(() =>
        encodeTrade({
          ...trade,
          route: {
            ...trade.route,
            data: Buffer.from(discriminator).toString("base64"),
          },
        }),
      ).not.toThrow();
    }
    expect(() =>
      encodeTrade({
        ...trade,
        route: { ...trade.route, data: Buffer.alloc(8, 42).toString("base64") },
      }),
    ).toThrow("Unsupported Jupiter");
  });
  it("does not allow another route program or forwarding the executor signature", () => {
    expect(() =>
      encodeTrade({
        ...trade,
        route: { ...trade.route, programId: fixture.programAddress },
      }),
    ).toThrow("Unsupported");
    expect(() =>
      buildTradeInstruction({
        ...trade,
        route: {
          ...trade.route,
          accounts: [
            { pubkey: fixture.delegate, isSigner: true, isWritable: false },
          ],
        },
      }),
    ).toThrow("Only the strategy vault");
    expect(() =>
      buildTradeInstruction({
        ...trade,
        route: {
          ...trade.route,
          accounts: [
            { pubkey: fixture.vault, isSigner: true, isWritable: true },
          ],
        },
      }),
    ).toThrow("must not write");
  });
  it("rejects invalid IDs, amounts, permissions and malformed policy data", () => {
    expect(() => encodeInitialize({ ...input, id: "not-a-uuid" })).toThrow(
      "UUID",
    );
    expect(() =>
      encodeInitialize({ ...input, buyBudget: MAX_U64 + 1n }),
    ).toThrow("u64");
    expect(() =>
      encodeInitialize({ ...input, maxBuyInput: 100_000_001n }),
    ).toThrow("cap");
    expect(() =>
      encodeInitialize({ ...input, permissions: { buy: false, sell: false } }),
    ).toThrow("permission");
    expect(() => decodeVaultPolicy(Buffer.alloc(VAULT_POLICY_SIZE))).toThrow(
      "Unrecognised",
    );
    expect(() =>
      decodeVaultPolicy(Buffer.from(fixture.stateHex, "hex").subarray(1)),
    ).toThrow("Unrecognised");
  });
  it("builds owner controls and withdrawals to the owner's canonical account", async () => {
    const controls = {
      programAddress: fixture.programAddress,
      owner: fixture.owner,
      vault: fixture.vault,
    };
    expect([
      ...buildFreezeInstruction({ ...controls, frozen: true }).data!,
    ]).toEqual([2, 1]);
    expect([...buildRevokeInstruction(controls).data!]).toEqual([3]);
    const withdrawal = await buildWithdrawInstruction({
      ...controls,
      assetMint: fixture.assetMint,
      direction: "buy",
      amount: 100n,
    });
    expect(withdrawal.accounts?.[2].address).toBe(fixture.baseTokenAccount);
    expect(withdrawal.accounts?.[3].address).toBe(
      await deriveTokenAccountAddress({
        owner: fixture.owner,
        mint: USDC_MINT,
      }),
    );
    expect(Buffer.from(withdrawal.data!).readBigUInt64LE(2)).toBe(100n);
  });
});
