import { describe, it, expect, vi } from "vitest";
import { address, getCompiledTransactionMessageDecoder } from "@solana/kit";
vi.mock("../src/server/wallet", () => ({
  solanaRpc: vi.fn(async () => ({
    value: {
      blockhash: "11111111111111111111111111111111",
      lastValidBlockHeight: 100,
    },
  })),
}));
import { unsignedVaultTransaction } from "../src/server/vault-transport";
const payer = "EwfdHgCJcnbFhBBpjWgajHQF5oC6rGEaf1Uie5c1g34h";
const compute = address("ComputeBudget111111111111111111111111111111");
const memo = {
  programAddress: address("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
  data: new Uint8Array([1, 2, 3]),
};
describe("Explicit wallet funding compute policy", () => {
  it("prepares zero-priority bounded compute instructions before unchanged funding instructions", async () => {
    const built = await unsignedVaultTransaction(payer, [memo]);
    const m = getCompiledTransactionMessageDecoder().decode(
      built.transaction.messageBytes,
    );
    if (m.version !== 0) throw Error("v0 expected");
    expect(m.instructions).toHaveLength(3);
    expect(m.staticAccounts[m.instructions[0].programAddressIndex]).toBe(
      compute,
    );
    expect(m.instructions[0].data?.[0]).toBe(2);
    expect(Buffer.from(m.instructions[0].data!).readUInt32LE(1)).toBe(1400000);
    expect(m.instructions[1].data?.[0]).toBe(3);
    expect(Buffer.from(m.instructions[1].data!).readBigUInt64LE(1)).toBe(0n);
    expect(m.staticAccounts[m.instructions[2].programAddressIndex]).toBe(
      memo.programAddress,
    );
    expect([...m.instructions[2].data!]).toEqual([1, 2, 3]);
  });
  it("preserves an existing explicit executor compute limit without duplication", async () => {
    const data = Buffer.alloc(5);
    data[0] = 2;
    data.writeUInt32LE(200000, 1);
    const built = await unsignedVaultTransaction(payer, [
      { programAddress: compute, data },
      memo,
    ]);
    const m = getCompiledTransactionMessageDecoder().decode(
      built.transaction.messageBytes,
    );
    if (m.version !== 0) throw Error("v0 expected");
    expect(m.instructions).toHaveLength(2);
    expect([...m.instructions[0].data!]).toEqual([...data]);
  });
});
