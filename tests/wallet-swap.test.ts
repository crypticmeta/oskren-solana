import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  address,
  getCompiledTransactionMessageEncoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getTransactionEncoder,
  type Transaction,
} from "@solana/kit";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { randomUUID } from "node:crypto";
import {
  unsignedVaultTransaction,
  createTokenAccount,
  transferChecked,
} from "../src/server/vault-transport";
import {
  buildInitializeInstruction,
  deriveVaultAddress,
  deriveTokenAccountAddress,
  USDC_MINT,
  MAX_U64,
} from "../src/server/vault-protocol";
import {
  decodeSwapTransaction,
  verifySignedSwap,
} from "../src/server/live-transaction";

vi.mock("../src/server/wallet", () => ({
  solanaRpc: vi.fn(async () => ({
    value: {
      blockhash: "11111111111111111111111111111111",
      lastValidBlockHeight: 100,
    },
  })),
}));

const registry = vi.hoisted(() => ({ wallets: [] as Wallet[] }));
vi.mock("@wallet-standard/app", () => ({
  getWallets: () => ({ get: () => registry.wallets }),
}));
import {
  signSwapTransaction,
  signSwapTransactions,
  resolveConnectedWallet,
  describeWalletTransactionChange,
} from "../src/client/wallet";

function fixture() {
  const keys = nacl.sign.keyPair();
  const owner = bs58.encode(keys.publicKey);
  const account: WalletAccount = {
    address: owner,
    publicKey: keys.publicKey,
    chains: ["solana:mainnet"],
    features: ["solana:signMessage", "solana:signTransaction"],
  };
  const message = getCompiledTransactionMessageEncoder().encode({
    version: 0,
    header: {
      numSignerAccounts: 1,
      numReadonlySignerAccounts: 0,
      numReadonlyNonSignerAccounts: 1,
    },
    staticAccounts: [
      address(owner),
      address("11111111111111111111111111111111"),
    ],
    lifetimeToken: bs58.encode(new Uint8Array(32).fill(3)),
    instructions: [
      {
        programAddressIndex: 1,
        accountIndices: [0],
        data: new Uint8Array([1]),
      },
    ],
    addressTableLookups: [],
  });
  const transaction = Buffer.from(
    getTransactionEncoder().encode({
      messageBytes: message,
      signatures: { [owner]: null },
    } as Transaction),
  ).toString("base64");
  const sign = vi.fn(
    async ({ transaction: bytes }: { transaction: Uint8Array }) => {
      const decoded = getTransactionDecoder().decode(bytes);
      return [
        {
          signedTransaction: new Uint8Array(
            getTransactionEncoder().encode({
              ...decoded,
              signatures: {
                [owner]: nacl.sign.detached(
                  new Uint8Array(decoded.messageBytes),
                  keys.secretKey,
                ),
              },
            } as Transaction),
          ),
        },
      ];
    },
  );
  const wallet: Wallet = {
    version: "1.0.0",
    name: "Fixture signer",
    icon: "data:image/png;base64,AA==",
    accounts: [account],
    chains: ["solana:mainnet"],
    features: {
      "standard:connect": {
        version: "1.0.0",
        connect: vi.fn(async () => ({ accounts: [account] })),
      },
      "solana:signMessage": { version: "1.1.0", signMessage: vi.fn() },
      "solana:signTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: [0],
        signTransaction: sign,
      },
    },
  };
  registry.wallets = [wallet];
  return { wallet, owner, transaction, sign };
}
beforeEach(() => {
  vi.stubGlobal("window", {});
  registry.wallets = [];
});
afterEach(() => vi.unstubAllGlobals());

describe("Wallet Standard swap approval", () => {
  it("signs exactly the quoted transaction on mainnet without broadcasting", async () => {
    const { wallet, owner, transaction, sign } = fixture();
    const result = await signSwapTransaction(wallet, transaction, owner);
    expect(result.address).toBe(owner);
    expect(sign).toHaveBeenCalledWith({
      account: wallet.accounts[0],
      chain: "solana:mainnet",
      transaction: Uint8Array.from(Buffer.from(transaction, "base64")),
    });
    const decoded = getTransactionDecoder().decode(
      Buffer.from(result.signedTransaction, "base64"),
    );
    const signature = Object.values(decoded.signatures)[0]!;
    expect(
      nacl.sign.detached.verify(
        new Uint8Array(decoded.messageBytes),
        new Uint8Array(signature),
        bs58.decode(owner),
      ),
    ).toBe(true);
  });
  it("rejects a different verified account before opening wallet approval", async () => {
    const { wallet, transaction, sign } = fixture();
    await expect(
      signSwapTransaction(
        wallet,
        transaction,
        bs58.encode(nacl.sign.keyPair().publicKey),
      ),
    ).rejects.toThrow("verified wallet account");
    expect(sign).not.toHaveBeenCalled();
  });
  it("rejects wallet changes to the quoted message", async () => {
    const { wallet, owner, transaction, sign } = fixture();
    sign.mockImplementationOnce(async () => {
      const other = fixture();
      return [
        {
          signedTransaction: Uint8Array.from(
            Buffer.from(other.transaction, "base64"),
          ),
        },
      ];
    });
    await expect(
      signSwapTransaction(wallet, transaction, owner),
    ).rejects.toThrow("changed the swap transaction");
  });
  it("reconnects the exact verified account after a page reload before requesting its signature", async () => {
    const { wallet, owner, transaction, sign } = fixture();
    const account = wallet.accounts[0];
    Object.defineProperty(wallet, "accounts", {
      value: [],
      configurable: true,
    });
    const connect = (
      wallet.features["standard:connect"] as {
        connect: ReturnType<typeof vi.fn>;
      }
    ).connect;
    connect.mockImplementationOnce(async () => {
      Object.defineProperty(wallet, "accounts", {
        value: [account],
        configurable: true,
      });
      return { accounts: [account] };
    });
    const result = await signSwapTransaction(wallet, transaction, owner);
    expect(result.address).toBe(owner);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("rejects a disconnected account after approval", async () => {
    const { wallet, owner, transaction, sign } = fixture();
    const original = sign.getMockImplementation()!;
    sign.mockImplementationOnce(async (input) => {
      const result = await original(input);
      Object.defineProperty(wallet, "accounts", { value: [] });
      return result;
    });
    await expect(
      signSwapTransaction(wallet, transaction, owner),
    ).rejects.toThrow("account changed");
  });
});

describe("Graph funding batch approval", () => {
  it("requests the complete batch in one wallet call", async () => {
    const { wallet, owner, transaction, sign } = fixture();
    const original = sign.getMockImplementation()!;
    sign.mockImplementationOnce(async (...inputs: any[]) => {
      const results = [];
      for (const input of inputs) results.push(...(await original(input)));
      return results;
    });
    const results = await signSwapTransactions(
      wallet,
      [transaction, transaction],
      owner,
    );
    expect(results).toHaveLength(2);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(sign.mock.calls[0]).toHaveLength(2);
  });
  it("rejects partial batch approval", async () => {
    const { wallet, owner, transaction } = fixture();
    await expect(
      signSwapTransactions(wallet, [transaction, transaction], owner),
    ).rejects.toThrow("every funding transaction");
  });
  it("validates every transaction before wallet approval", async () => {
    const { wallet, owner, transaction, sign } = fixture();
    await expect(
      signSwapTransactions(wallet, [transaction, "!invalid!"], owner),
    ).rejects.toThrow("invalid");
    expect(sign).not.toHaveBeenCalled();
  });
  it("rejects a changed second signed transaction", async () => {
    const { wallet, owner, transaction, sign } = fixture();
    const original = sign.getMockImplementation()!;
    const other = fixture();
    registry.wallets = [wallet];
    sign.mockImplementationOnce(async (input) => [
      ...(await original(input)),
      {
        signedTransaction: Uint8Array.from(
          Buffer.from(other.transaction, "base64"),
        ),
      },
    ]);
    await expect(
      signSwapTransactions(wallet, [transaction, transaction], owner),
    ).rejects.toThrow("changed the swap transaction");
  });
});

describe("Connected signing provider resolution", () => {
  it("roundtrips the current seven-instruction CARS activation through client signing and exact server verification without broadcast", async () => {
    const { wallet, owner } = fixture();
    const mint = "CARSsxWPkpQWvfyRBwfGMGvysJBHdHGfE46X5MNgmeta";
    const delegate = "5UAhGptDC6GvRWxqzvHaEV3rkpZd3CKQGoeeuYU5Fa5";
    const programAddress = "TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk";
    const id = randomUUID();
    const vault = await deriveVaultAddress({ programAddress, owner, id });
    const base = await deriveTokenAccountAddress({
      owner: vault.address,
      mint: USDC_MINT,
    });
    const token = await deriveTokenAccountAddress({
      owner: vault.address,
      mint,
    });
    const source = await deriveTokenAccountAddress({ owner, mint: USDC_MINT });
    const reserve = Buffer.alloc(12);
    reserve.writeUInt32LE(2);
    reserve.writeBigUInt64LE(1_000_000n, 4);
    const prepared = await unsignedVaultTransaction(owner, [
      await buildInitializeInstruction({
        programAddress,
        owner,
        delegate,
        id,
        assetMint: mint,
        policyHash: new Uint8Array(32),
        buyBudget: 10_000_000n,
        maxBuyInput: 10_000_000n,
        sellBudget: MAX_U64,
        maxSellInput: MAX_U64,
        permissions: { buy: true, sell: true },
      }),
      createTokenAccount(owner, vault.address, USDC_MINT, base),
      createTokenAccount(owner, vault.address, mint, token),
      transferChecked(source, USDC_MINT, base, owner, 10_000_000n, 6),
      {
        programAddress: address("11111111111111111111111111111111"),
        accounts: [
          { address: address(owner), role: 3 },
          { address: address(delegate), role: 1 },
        ],
        data: reserve,
      },
    ]);
    const decoded = decodeSwapTransaction(prepared.transactionBase64, owner);
    expect(decoded.message.instructions).toHaveLength(7);
    const approved = await signSwapTransaction(
      wallet,
      prepared.transactionBase64,
      owner,
    );
    expect(
      verifySignedSwap(
        prepared.transactionBase64,
        approved.signedTransaction,
        owner,
        decoded.messageHash,
      ),
    ).toBeTruthy();
    const signed = decodeSwapTransaction(approved.signedTransaction, owner);
    expect(signed.messageBytes.equals(decoded.messageBytes)).toBe(true);
    expect(signed.messageHash).toBe(decoded.messageHash);
  });
  it("uses only the exact connected verified owner, irrespective of registry order", () => {
    const first = fixture(),
      correct = fixture();
    const descriptors = [first, correct].map(({ wallet }) => ({
      wallet,
      name: wallet.name,
      icon: wallet.icon,
    }));
    expect(resolveConnectedWallet(descriptors, correct.owner)?.wallet).toBe(
      correct.wallet,
    );
    expect(resolveConnectedWallet(descriptors, undefined)).toBeUndefined();
    expect(
      resolveConnectedWallet(
        descriptors,
        bs58.encode(nacl.sign.keyPair().publicKey),
      ),
    ).toBeUndefined();
  });
  it("rejects a claimed owner with inconsistent public key or wrong chain", () => {
    const { wallet, owner } = fixture();
    const a = wallet.accounts[0];
    Object.defineProperty(wallet, "accounts", {
      value: [{ ...a, publicKey: nacl.sign.keyPair().publicKey }],
    });
    expect(
      resolveConnectedWallet(
        [{ wallet, name: wallet.name, icon: wallet.icon }],
        owner,
      ),
    ).toBeUndefined();
  });
  it("classifies Phantom-style compute budget additions without accepting changed messages", async () => {
    const { wallet, owner, transaction, sign } = fixture();
    const original = getTransactionDecoder().decode(
      Buffer.from(transaction, "base64"),
    );
    const decoded = getCompiledTransactionMessageDecoder().decode(
      original.messageBytes,
    );
    if (decoded.version !== 0) throw Error("fixture");
    const message = getCompiledTransactionMessageEncoder().encode({
      ...decoded,
      header: {
        ...decoded.header,
        numReadonlyNonSignerAccounts:
          decoded.header.numReadonlyNonSignerAccounts + 1,
      },
      staticAccounts: [
        ...decoded.staticAccounts,
        address("ComputeBudget111111111111111111111111111111"),
      ],
      instructions: [
        {
          programAddressIndex: decoded.staticAccounts.length,
          data: new Uint8Array([2, 160, 134, 1, 0]),
        },
        ...decoded.instructions,
      ],
    });
    expect(
      describeWalletTransactionChange(
        new Uint8Array(original.messageBytes),
        new Uint8Array(message),
      ),
    ).toContain("compute-budget");
    sign.mockResolvedValueOnce([
      {
        signedTransaction: new Uint8Array(
          getTransactionEncoder().encode({
            ...original,
            messageBytes: message,
          } as Transaction),
        ),
      },
    ]);
    await expect(
      signSwapTransaction(wallet, transaction, owner),
    ).rejects.toThrow("changed the swap transaction");
  });
});
