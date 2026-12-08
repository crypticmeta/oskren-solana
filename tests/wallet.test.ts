import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import bs58 from "bs58";

const registry = vi.hoisted(() => ({
  wallets: [] as Wallet[],
  listeners: new Map<string, Set<() => void>>(),
  calls: 0,
}));

vi.mock("@wallet-standard/app", () => ({
  getWallets: () => {
    registry.calls += 1;
    return {
      get: () => registry.wallets,
      on: (event: string, callback: () => void) => {
        const listeners = registry.listeners.get(event) ?? new Set();
        listeners.add(callback);
        registry.listeners.set(event, listeners);
        return () => listeners.delete(callback);
      },
    };
  },
}));

import {
  connectAndSign,
  connectWallet,
  detectWallets,
  subscribeWallets,
  hasWalletAccount,
  walletConnectionError,
  walletIconSource,
} from "../src/client/wallet";

function makeWallet() {
  const publicKey = new Uint8Array(32).fill(7);
  const account: WalletAccount = {
    address: bs58.encode(publicKey),
    publicKey,
    chains: ["solana:mainnet"],
    features: ["solana:signMessage"],
  };
  const wallet: Wallet = {
    version: "1.0.0",
    name: "Test Wallet",
    icon: "data:image/png;base64,AA==",
    chains: ["solana:mainnet"],
    accounts: [account],
    features: {
      "standard:connect": {
        version: "1.0.0",
        connect: vi.fn(async () => ({ accounts: [account] })),
      },
      "solana:signMessage": {
        version: "1.1.0",
        signMessage: vi.fn(async ({ message }: { message: Uint8Array }) => [
          {
            signedMessage: message,
            signature: new Uint8Array(64).fill(9),
          },
        ]),
      },
    },
  };
  registry.wallets = [wallet];
  return {
    wallet,
    account,
    sign: wallet.features["solana:signMessage"] as {
      signMessage: ReturnType<typeof vi.fn>;
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("window", {});
  registry.wallets = [];
  registry.listeners.clear();
  registry.calls = 0;
});

afterEach(() => vi.unstubAllGlobals());

describe("Wallet Standard authentication", () => {
  it("keeps only compatible detected wallets, prioritizing familiar providers without hiding others", () => {
    const { wallet } = makeWallet();
    const named = (name: string): Wallet => ({ ...wallet, name });
    registry.wallets = [
      named("Zerion"),
      named("Backpack"),
      { ...named("Ethereum-only"), chains: ["eip155:1"] },
      named("Solflare"),
      {
        ...named("No message signing"),
        features: { "standard:connect": wallet.features["standard:connect"] },
      },
      named("Phantom"),
      named("MPCVault"),
    ];
    expect(detectWallets().map(({ name }) => name)).toEqual([
      "Phantom",
      "Solflare",
      "Backpack",
      "MPCVault",
      "Zerion",
    ]);
  });

  it("allows standard inline wallet artwork without fetching a remote icon", () => {
    for (const mime of ["svg+xml", "png", "webp", "gif"]) {
      const icon = `data:image/${mime};base64,AA==`;
      expect(walletIconSource(icon)).toBe(icon);
    }
    for (const icon of [
      undefined,
      null,
      "",
      "https://wallet.example/logo.png",
      "javascript:alert(1)",
      "data:text/html;base64,AA==",
      "data:image/svg+xml,%3Csvg%3E",
      "data:image/png;base64,AA=",
      "data:image/png;base64,AA== extra",
      "data:image/png;base64,AB==",
      `data:image/png;base64,${"A".repeat(256 * 1024)}`,
    ])
      expect(walletIconSource(icon)).toBeUndefined();
  });

  it("shows actionable wallet recovery copy without exposing arbitrary provider payloads", () => {
    expect(
      walletConnectionError({
        code: 4001,
        message: "private provider payload",
      }),
    ).toContain("Request declined");
    expect(walletConnectionError({ code: -32002 })).toContain("already open");
    expect(walletConnectionError(new Error("Wallet is locked"))).toContain(
      "Unlock your wallet",
    );
    expect(
      walletConnectionError(
        new Error("The wallet account changed during sign-in"),
        "signing",
      ),
    ).toContain("original Solana account");
    expect(
      walletConnectionError(
        new Error("The wallet returned an invalid sign-in signature"),
        "signing",
      ),
    ).toContain("another compatible wallet");
    expect(
      walletConnectionError(new Error("Failed to fetch"), "verifying"),
    ).toContain("Check your connection");
    const privateError = new Error(
      "provider debugging output: signed proof and private rpc query",
    );
    expect(walletConnectionError(privateError, "verifying")).toBe(
      "Oskren could not verify this sign-in. Connect again to request a fresh message.",
    );
    expect(walletConnectionError(privateError, "importing")).toContain(
      "wallet is verified",
    );
    expect(walletConnectionError(privateError, "disconnecting")).toContain(
      "could not be disconnected",
    );
  });

  it("ignores a provider's absent event method while retaining discovery and cleanup", () => {
    const { wallet } = makeWallet();
    registry.wallets = [
      {
        ...wallet,
        features: {
          ...wallet.features,
          "standard:events": { version: "1.0.0" },
        },
      },
    ];
    const update = vi.fn();
    const unsubscribe = subscribeWallets(update);
    expect(update).toHaveBeenCalledWith([
      expect.objectContaining({ name: "Test Wallet" }),
    ]);
    unsubscribe();
    expect(registry.listeners.get("register")?.size).toBe(0);
  });

  it("does not claim a timed-out or interrupted server operation was rolled back", () => {
    for (const name of ["TimeoutError", "AbortError"]) {
      const cause = new DOMException("private request details", name);
      const verification = walletConnectionError(cause, "verifying");
      expect(verification).toContain("Check your wallet status");
      expect(verification).not.toMatch(
        /failed|cancelled|private request details/,
      );
      const importing = walletConnectionError(cause, "importing");
      expect(importing).toContain("Your wallet is verified");
      expect(importing).toContain("refresh if needed");
      expect(importing).not.toContain("private request details");
      const disconnection = walletConnectionError(cause, "disconnecting");
      expect(disconnection).toContain(
        "Check whether your wallet is still connected",
      );
      expect(disconnection).not.toMatch(/disconnected|private request details/);
      expect(walletConnectionError(cause, "signing")).toContain(
        "Open your wallet to check the request",
      );
    }
    expect(
      walletConnectionError(new DOMException("", "TimeoutError"), "verifying"),
    ).toContain("timed out");
    expect(
      walletConnectionError(new DOMException("", "AbortError"), "verifying"),
    ).toContain("was interrupted");
  });

  it("hides a verified snapshot when the provider disconnects or changes account, and cleans account listeners", () => {
    const { wallet, account } = makeWallet();
    let accounts: readonly WalletAccount[] = [account];
    const listeners = new Set<() => void>();
    const provider: Wallet = {
      ...wallet,
      get accounts() {
        return accounts;
      },
      features: {
        ...wallet.features,
        "standard:events": {
          version: "1.0.0",
          on: (_event: string, listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
      },
    };
    registry.wallets = [provider];
    let connected = false;
    const unsubscribe = subscribeWallets((wallets) => {
      connected = hasWalletAccount(wallets, account.address);
    });
    expect(connected).toBe(true);
    accounts = [];
    listeners.forEach((listener) => listener());
    expect(connected).toBe(false);
    accounts = [{ ...account, address: "another-wallet" }];
    listeners.forEach((listener) => listener());
    expect(connected).toBe(false);
    accounts = [account];
    listeners.forEach((listener) => listener());
    expect(connected).toBe(true);
    registry.wallets = [];
    registry.listeners.get("unregister")?.forEach((callback) => callback());
    expect(connected).toBe(false);
    expect(listeners.size).toBe(0);
    unsubscribe();
  });
  it("does not initialize browser discovery during SSR", () => {
    vi.stubGlobal("window", undefined);
    expect(detectWallets()).toEqual([]);
    subscribeWallets(vi.fn())();
    expect(registry.calls).toBe(0);
  });

  it("discovers supported wallets and cleans both registry subscriptions", () => {
    const { wallet } = makeWallet();
    const update = vi.fn();
    const unsubscribe = subscribeWallets(update);
    expect(update).toHaveBeenCalledWith([
      { name: wallet.name, icon: wallet.icon, wallet },
    ]);
    expect(registry.listeners.get("register")?.size).toBe(1);
    registry.wallets = [];
    registry.listeners.get("unregister")?.forEach((callback) => callback());
    expect(update).toHaveBeenLastCalledWith([]);
    unsubscribe();
    expect(registry.listeners.get("register")?.size).toBe(0);
    expect(registry.listeners.get("unregister")?.size).toBe(0);
  });

  it("connects for the server challenge then signs exactly its UTF-8 bytes", async () => {
    const { wallet, account, sign } = makeWallet();
    expect(await connectWallet(wallet)).toBe(account.address);
    const result = await connectAndSign(
      wallet,
      "Sign in\nNonce: unique-123 🌱",
    );
    expect(sign.signMessage).toHaveBeenCalledWith({
      account,
      message: new TextEncoder().encode("Sign in\nNonce: unique-123 🌱"),
    });
    expect(result).toEqual({
      address: account.address,
      signature: btoa(String.fromCharCode(...new Uint8Array(64).fill(9))),
    });
    expect(wallet.features["standard:connect"]).toMatchObject({
      connect: expect.any(Function),
    });
  });

  it("signs only the challenged account when authorized accounts are reordered", async () => {
    const { wallet, account, sign } = makeWallet();
    const otherKey = new Uint8Array(32).fill(8);
    const otherAccount = {
      ...account,
      address: bs58.encode(otherKey),
      publicKey: otherKey,
    };
    Object.defineProperty(wallet, "accounts", {
      value: [otherAccount, account],
    });
    const proof = await connectAndSign(
      wallet,
      "challenge for the original account",
      account.address,
    );
    expect(proof.address).toBe(account.address);
    expect(sign.signMessage.mock.calls[0][0].account).toBe(account);
  });

  it("does not prompt another account or reconnect if the challenged account disappeared", async () => {
    const { wallet, account, sign } = makeWallet();
    Object.defineProperty(wallet, "accounts", { value: [] });
    await expect(
      connectAndSign(wallet, "challenge", account.address),
    ).rejects.toThrow("original account");
    expect(sign.signMessage).not.toHaveBeenCalled();
    expect(
      (
        wallet.features["standard:connect"] as {
          connect: ReturnType<typeof vi.fn>;
        }
      ).connect,
    ).not.toHaveBeenCalled();
  });

  it("rejects a same-address account that loses Solana authorization during signing", async () => {
    const { wallet, account, sign } = makeWallet();
    sign.signMessage.mockImplementationOnce(
      async ({ message }: { message: Uint8Array }) => {
        Object.defineProperty(wallet, "accounts", {
          value: [{ ...account, chains: ["eip155:1"] }],
        });
        return [{ signedMessage: message, signature: new Uint8Array(64) }];
      },
    );
    await expect(
      connectAndSign(wallet, "challenge", account.address),
    ).rejects.toThrow("account changed");
  });

  it("rejects a wallet that mutates the requested message", async () => {
    const { wallet, sign } = makeWallet();
    sign.signMessage.mockImplementationOnce(
      async ({ message }: { message: Uint8Array }) => {
        message[0] = 0;
        return [{ signedMessage: message, signature: new Uint8Array(64) }];
      },
    );
    await expect(connectAndSign(wallet, "challenge")).rejects.toThrow(
      "changed the sign-in message",
    );
  });

  it("rejects account switches during a signing request", async () => {
    const { wallet, sign } = makeWallet();
    sign.signMessage.mockImplementationOnce(
      async ({ message }: { message: Uint8Array }) => {
        Object.defineProperty(wallet, "accounts", { value: [] });
        return [{ signedMessage: message, signature: new Uint8Array(64) }];
      },
    );
    await expect(connectAndSign(wallet, "challenge")).rejects.toThrow(
      "account changed",
    );
  });

  it("rejects disconnected providers and mismatched address/public keys", async () => {
    const { wallet, account } = makeWallet();
    registry.wallets = [];
    await expect(connectAndSign(wallet, "challenge")).rejects.toThrow(
      "no longer available",
    );
    registry.wallets = [wallet];
    Object.defineProperty(account, "address", { value: "wrong-address" });
    await expect(connectWallet(wallet)).rejects.toThrow("does not match");
  });
});
