"use client";

import { WalletRequestUncertain } from "./wallet-request";

import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount, WalletIcon } from "@wallet-standard/base";
import {
  StandardConnect,
  StandardEvents,
  type StandardConnectFeature,
  type StandardEventsFeature,
} from "@wallet-standard/features";
import {
  SolanaSignMessage,
  type SolanaSignMessageFeature,
  SolanaSignTransaction,
  type SolanaSignTransactionFeature,
} from "@solana/wallet-standard-features";
import bs58 from "bs58";
import {
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";

type SigningWallet = Wallet & {
  readonly features: Wallet["features"] &
    StandardConnectFeature &
    SolanaSignMessageFeature;
};

export interface WalletDescriptor {
  readonly name: string;
  readonly icon: WalletIcon;
  readonly wallet: Wallet;
}

const preferredConnectedWallets = new Map<string, Wallet>();

export interface WalletProof {
  readonly address: string;
  readonly signature: string;
}

/** Provider artwork is displayed as an image, never markup or a remote request. */
export function walletIconSource(icon: unknown): WalletIcon | undefined {
  if (typeof icon !== "string" || icon.length > 256 * 1024) return undefined;
  const match =
    /^data:image\/(?:svg\+xml|webp|png|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(
      icon,
    );
  if (!match || match[1].length % 4 !== 0) return undefined;
  try {
    if (btoa(atob(match[1])) !== match[1]) return undefined;
    return icon as WalletIcon;
  } catch {
    return undefined;
  }
}

export type WalletConnectionStage =
  | "connecting"
  | "preparing"
  | "reconnecting"
  | "signing"
  | "verifying"
  | "importing"
  | "disconnecting";

export function walletRecoveryAction(cause: unknown): {
  kind: "plans" | "market" | "retry" | "choose" | "check";
  message: string;
} {
  if (cause instanceof WalletRequestUncertain)
    return { kind: "check", message: cause.message };
  const message = cause instanceof Error ? cause.message : "";
  if (
    message ===
    "Wallet balances are already loading. Check wallet status before trying again."
  )
    return { kind: "check", message };
  if (
    [
      "Finish or cancel the unsettled plan before changing wallet, then request a new challenge.",
      "Finish or cancel the unfinished plan before refreshing your wallet balances.",
      "Finish or cancel the unfinished plan before disconnecting your wallet.",
    ].includes(message)
  )
    return {
      kind: "plans",
      message:
        "Finish or cancel your unfinished plans before changing this wallet or refreshing balances.",
    };
  if (
    message === "Live market data is required before importing wallet balances."
  )
    return {
      kind: "market",
      message: "Switch to live market data before loading wallet balances.",
    };
  if (/account changed|original account|no solana account/i.test(message))
    return {
      kind: "choose",
      message:
        "Your wallet account changed. Choose the original Solana account and try again.",
    };
  return { kind: "retry", message: "Try again when you’re ready." };
}

/** Do not surface arbitrary extension error payloads or signing details in the dialog. */
export function walletConnectionError(
  cause: unknown,
  stage: WalletConnectionStage = "connecting",
): string {
  const recovery = walletRecoveryAction(cause);
  if (recovery.kind !== "retry") return recovery.message;
  const value = cause && typeof cause === "object" ? cause : undefined;
  const code = value && "code" in value ? value.code : undefined;
  const name = value && "name" in value ? value.name : undefined;
  const message =
    cause instanceof Error
      ? cause.message
      : value && "message" in value && typeof value.message === "string"
        ? value.message
        : typeof cause === "string"
          ? cause
          : "";
  if (name === "TimeoutError" || name === "AbortError") {
    const interruption =
      name === "TimeoutError" ? "timed out" : "was interrupted";
    // A cancelled HTTP wait is not evidence that the server rolled back its work.
    if (stage === "verifying")
      return `Sign-in confirmation ${interruption}. Check your wallet status before connecting again.`;
    if (stage === "importing")
      return `Loading balances ${interruption}. Your wallet is verified; check your balances, then refresh if needed.`;
    if (stage === "disconnecting")
      return `Disconnect confirmation ${interruption}. Check whether your wallet is still connected before trying again.`;
    return `The wallet request ${interruption}. Open your wallet to check the request, then try again.`;
  }
  if (
    code === 4001 ||
    code === "4001" ||
    /user (?:rejected|denied|cancelled|canceled)|request (?:rejected|declined)|rejected (?:the )?request/i.test(
      message,
    )
  )
    return "Request declined. Choose a wallet when you’re ready to try again.";
  if (
    code === -32002 ||
    code === "-32002" ||
    /(?:request|connection).*(?:already pending|already in progress)/i.test(
      message,
    )
  )
    return "A request is already open in your wallet. Finish or dismiss it, then try again.";
  if (
    /\b(?:wallet (?:is )?locked|unlock (?:the |your )?wallet)\b/i.test(message)
  )
    return "Unlock your wallet, then try connecting again.";
  if (
    /no longer available|provider (?:is )?unavailable|wallet (?:has )?disconnected/i.test(
      message,
    )
  )
    return "This wallet is no longer available. Open or unlock it, then choose it again.";
  if (/account changed|original account|no solana account/i.test(message))
    return "Your wallet account changed. Choose the original Solana account and try again.";
  if (
    /changed the sign-in message|invalid sign-in signature|invalid solana public key|address does not match|does not support solana message signing/i.test(
      message,
    )
  )
    return "This wallet could not verify your Solana account. Try another compatible wallet.";
  if (
    /failed to fetch|network error|load failed|network request failed/i.test(
      message,
    )
  )
    return "Oskren could not be reached. Check your connection and try again.";
  if (stage === "preparing")
    return "The sign-in message could not be prepared. Check your connection and try again.";
  if (stage === "reconnecting")
    return "Your saved wallet status could not be checked. Check your connection and try again.";
  if (stage === "importing")
    return "Your wallet is verified, but balances could not load. Try refreshing your balances.";
  if (stage === "verifying")
    return "Oskren could not verify this sign-in. Connect again to request a fresh message.";
  if (stage === "signing")
    return "The sign-in message could not be signed. Open your wallet and try again.";
  if (stage === "disconnecting")
    return "Your wallet could not be disconnected. Try again.";
  return "The wallet could not connect. Open or unlock it, then try again.";
}

function signingAccount(
  accounts: readonly WalletAccount[],
  expectedAddress?: string,
): WalletAccount | undefined {
  return accounts.find(
    (account) =>
      account.chains.some((chain) => chain.startsWith("solana:")) &&
      account.features.includes(SolanaSignMessage) &&
      (!expectedAddress || account.address === expectedAddress),
  );
}

function accountAddress(account: WalletAccount): string {
  if (account.publicKey.length !== 32)
    throw new Error("The wallet returned an invalid Solana public key.");
  const address = bs58.encode(new Uint8Array(account.publicKey));
  if (address !== account.address)
    throw new Error("The wallet address does not match its public key.");
  return address;
}

function supportsSignIn(wallet: Wallet): wallet is SigningWallet {
  const connect = wallet.features[StandardConnect] as
    Partial<StandardConnectFeature[typeof StandardConnect]> | undefined;
  const signMessage = wallet.features[SolanaSignMessage] as
    Partial<SolanaSignMessageFeature[typeof SolanaSignMessage]> | undefined;
  return (
    wallet.chains.some((chain) => chain.startsWith("solana:")) &&
    connect?.version === "1.0.0" &&
    typeof connect.connect === "function" &&
    (signMessage?.version === "1.0.0" || signMessage?.version === "1.1.0") &&
    typeof signMessage.signMessage === "function"
  );
}

export function detectWallets(): WalletDescriptor[] {
  // Calling getWallets during SSR would initialize discovery before a browser exists.
  if (typeof window === "undefined") return [];
  return getWallets()
    .get()
    .filter(supportsSignIn)
    .map((wallet) => ({
      name: wallet.name,
      icon: wallet.icon,
      wallet,
    }))
    .sort((left, right) => {
      const priority = ["phantom", "solflare", "backpack"];
      const rank = (name: string) => {
        const index = priority.indexOf(name.trim().toLowerCase());
        return index === -1 ? priority.length : index;
      };
      return (
        rank(left.name) - rank(right.name) ||
        left.name.localeCompare(right.name, "en", { sensitivity: "base" })
      );
    });
}

/** Subscribe after mount; return the cleanup function from the React effect. */
export function subscribeWallets(
  listener: (wallets: WalletDescriptor[]) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const registry = getWallets();
  const update = () => listener(detectWallets());
  const accountSubscriptions = new Map<Wallet, () => void>();
  const sync = () => {
    const available = registry.get();
    for (const [wallet, unsubscribe] of accountSubscriptions) {
      if (!available.includes(wallet)) {
        unsubscribe();
        accountSubscriptions.delete(wallet);
      }
    }
    for (const wallet of available) {
      const events = wallet.features[StandardEvents] as
        StandardEventsFeature[typeof StandardEvents] | undefined;
      if (
        !accountSubscriptions.has(wallet) &&
        events?.version === "1.0.0" &&
        typeof events.on === "function"
      )
        accountSubscriptions.set(wallet, events.on("change", update));
    }
    update();
  };
  const offRegister = registry.on("register", sync);
  const offUnregister = registry.on("unregister", sync);
  try {
    sync();
  } catch (error) {
    offRegister();
    offUnregister();
    for (const unsubscribe of accountSubscriptions.values()) unsubscribe();
    throw error;
  }
  return () => {
    offRegister();
    offUnregister();
    for (const unsubscribe of accountSubscriptions.values()) unsubscribe();
  };
}

export function hasWalletAccount(
  wallets: WalletDescriptor[],
  address: string | undefined,
): boolean {
  return (
    !!address &&
    wallets.some(({ wallet }) =>
      wallet.accounts.some(
        (account) =>
          account.address === address &&
          account.chains.some((chain) => chain.startsWith("solana:")),
      ),
    )
  );
}

/** Select only a connected mainnet account matching the server-verified owner. */
export function resolveConnectedWallet(
  wallets: readonly WalletDescriptor[],
  ownerAddress: string | undefined,
  preferredName?: string,
): WalletDescriptor | undefined {
  if (!ownerAddress) return undefined;
  const matches = wallets.filter(({ wallet }) => {
    const feature = wallet.features[SolanaSignTransaction] as
      SolanaSignTransactionFeature[typeof SolanaSignTransaction] | undefined;
    return (
      feature?.version === "1.0.0" &&
      typeof feature.signTransaction === "function" &&
      feature.supportedTransactionVersions.includes(0) &&
      wallet.accounts.some((account) => {
        if (
          account.address !== ownerAddress ||
          !account.chains.includes("solana:mainnet") ||
          !account.features.includes(SolanaSignTransaction)
        )
          return false;
        try {
          return accountAddress(account) === ownerAddress;
        } catch {
          return false;
        }
      })
    );
  });
  return (
    matches.find(
      (item) => item.wallet === preferredConnectedWallets.get(ownerAddress),
    ) ||
    matches.find((item) => item.name === preferredName) ||
    matches[0]
  );
}

/** Safe diagnostics contain change categories only, never transaction bytes. */
export function describeWalletTransactionChange(
  originalBytes: Uint8Array,
  returnedBytes: Uint8Array,
): string {
  if (
    originalBytes.length === returnedBytes.length &&
    originalBytes.every((byte, index) => byte === returnedBytes[index])
  )
    return "unchanged";
  try {
    const before = getCompiledTransactionMessageDecoder().decode(originalBytes);
    const after = getCompiledTransactionMessageDecoder().decode(returnedBytes);
    const changes: string[] = [];
    if (before.version !== after.version) changes.push("message-version");
    if (before.staticAccounts[0] !== after.staticAccounts[0])
      changes.push("fee-payer");
    if (before.lifetimeToken !== after.lifetimeToken) changes.push("blockhash");
    if (
      JSON.stringify(before.header) !== JSON.stringify(after.header) ||
      JSON.stringify(before.staticAccounts) !==
        JSON.stringify(after.staticAccounts)
    )
      changes.push("account-layout");
    if (before.version !== 0 || after.version !== 0)
      return changes.join(", ") || "unsupported-message-version";
    const compute = "ComputeBudget111111111111111111111111111111";
    const beforeCompute = before.instructions.filter(
      (ix) => before.staticAccounts[ix.programAddressIndex] === compute,
    ).length;
    const afterCompute = after.instructions.filter(
      (ix) => after.staticAccounts[ix.programAddressIndex] === compute,
    ).length;
    if (beforeCompute !== afterCompute) changes.push("compute-budget");
    if (before.instructions.length !== after.instructions.length)
      changes.push("instruction-count");
    if (
      JSON.stringify(before.addressTableLookups) !==
      JSON.stringify(after.addressTableLookups)
    )
      changes.push("address-lookups");
    return changes.join(", ") || "instruction-data-or-account-indices";
  } catch {
    return "unsupported-serialization";
  }
}

function requireWallet(wallet: Wallet): asserts wallet is SigningWallet {
  if (typeof window === "undefined")
    throw new Error("Open this page in a browser to connect your wallet.");
  if (!supportsSignIn(wallet))
    throw new Error("This wallet does not support Solana message signing.");
  if (!getWallets().get().includes(wallet))
    throw new Error("This wallet is no longer available. Choose it again.");
}

/** Connect first so the server can bind its challenge to this address. */
export async function connectWallet(wallet: Wallet): Promise<string> {
  requireWallet(wallet);
  const { accounts } = await wallet.features[StandardConnect].connect();
  const account = signingAccount(accounts);
  if (!account)
    throw new Error("No Solana account with message signing was authorized.");
  const ownerAddress = accountAddress(account);
  preferredConnectedWallets.set(ownerAddress, wallet);
  return ownerAddress;
}

/** Obtain a signature only. The server must validate the one-use challenge and proof. */
export async function connectAndSign(
  wallet: Wallet,
  challengeText: string,
  expectedAddress?: string,
): Promise<WalletProof> {
  requireWallet(wallet);
  if (!challengeText.trim() || challengeText.length > 16_384)
    throw new Error("The sign-in challenge is invalid. Please try again.");
  let account = signingAccount(wallet.accounts, expectedAddress);
  if (!account && expectedAddress)
    throw new Error(
      "Your wallet account changed during sign-in. Choose the original account and try again.",
    );
  if (!account) {
    const { accounts } = await wallet.features[StandardConnect].connect();
    account = signingAccount(accounts);
  }
  if (!account)
    throw new Error("No Solana account with message signing was authorized.");
  const address = accountAddress(account);

  const message = new TextEncoder().encode(challengeText);
  const [proof] = await wallet.features[SolanaSignMessage].signMessage({
    account,
    message: message.slice(),
  });
  if (
    !proof ||
    (proof.signatureType && proof.signatureType !== "ed25519") ||
    proof.signature.length !== 64
  ) {
    throw new Error("The wallet returned an invalid sign-in signature.");
  }
  // Some wallets prefix signed messages. Our server authenticates only its exact challenge.
  if (
    proof.signedMessage.length !== message.length ||
    !message.every((byte, index) => proof.signedMessage[index] === byte)
  ) {
    throw new Error(
      "This wallet changed the sign-in message. Please use a wallet that signs the exact message.",
    );
  }
  if (!signingAccount(wallet.accounts, address)) {
    throw new Error(
      "Your wallet account changed during sign-in. Please try again.",
    );
  }
  preferredConnectedWallets.set(address, wallet);
  return { address, signature: btoa(String.fromCharCode(...proof.signature)) };
}

/** Approve a complete server-issued batch in one wallet invocation; never broadcasts. */
export async function signSwapTransactions(
  wallet: Wallet,
  transactions: readonly string[],
  expectedAddress?: string,
): Promise<{ address: string; signedTransaction: string }[]> {
  if (!transactions.length || transactions.length > 200)
    throw new Error("Choose between one and 200 funding transactions.");
  requireWallet(wallet);
  const feature = wallet.features[SolanaSignTransaction] as
    SolanaSignTransactionFeature[typeof SolanaSignTransaction] | undefined;
  if (
    feature?.version !== "1.0.0" ||
    typeof feature.signTransaction !== "function" ||
    !feature.supportedTransactionVersions.includes(0)
  )
    throw new Error(
      "This wallet cannot approve this swap. Choose another compatible Solana wallet.",
    );
  const matchingAccount = (accounts: readonly WalletAccount[]) =>
    accounts.find(
      (item) =>
        item.chains.includes("solana:mainnet") &&
        item.features.includes(SolanaSignTransaction) &&
        (!expectedAddress || item.address === expectedAddress),
    );
  let account = matchingAccount(wallet.accounts);
  if (!account) {
    const connected = await wallet.features[StandardConnect].connect();
    account = matchingAccount(connected.accounts);
  }
  if (!account)
    throw new Error(
      "Reconnect the verified wallet account on Solana mainnet before approving this swap.",
    );
  const address = accountAddress(account);
  const originals = transactions.map((transactionBase64) => {
    if (
      transactionBase64.length > 1800 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(transactionBase64)
    )
      throw new Error(
        "The swap transaction is invalid. Request a fresh quote.",
      );
    const bytes = Uint8Array.from(atob(transactionBase64), (char) =>
      char.charCodeAt(0),
    );
    const original = getTransactionDecoder().decode(bytes);
    const message = getCompiledTransactionMessageDecoder().decode(
      original.messageBytes,
    );
    if (
      message.version !== 0 ||
      message.header.numSignerAccounts !== 1 ||
      message.staticAccounts[0] !== address
    )
      throw new Error(
        "The quoted transaction is not authorized for this wallet account.",
      );
    return { original, bytes };
  });
  const results = await feature.signTransaction(
    ...originals.map(({ bytes }) => ({
      account,
      chain: "solana:mainnet" as const,
      transaction: bytes.slice(),
    })),
  );
  if (results.length !== originals.length)
    throw new Error(
      "The wallet did not approve every funding transaction. Nothing was submitted.",
    );
  return results.map((result, index) => {
    const { original } = originals[index];
    if (!result || result.signedTransaction.length > 1232)
      throw new Error("The wallet returned an invalid signed transaction.");
    const signed = getTransactionDecoder().decode(result.signedTransaction);
    if (
      signed.messageBytes.length !== original.messageBytes.length ||
      !original.messageBytes.every(
        (byte, index) => signed.messageBytes[index] === byte,
      )
    )
      throw new Error(
        `The wallet changed the swap transaction (${describeWalletTransactionChange(new Uint8Array(original.messageBytes), new Uint8Array(signed.messageBytes))}). No swap was submitted.`,
      );
    if (!wallet.accounts.some((item) => item.address === address))
      throw new Error(
        "Your wallet account changed while approving. No swap was submitted.",
      );
    return {
      address,
      signedTransaction: btoa(String.fromCharCode(...result.signedTransaction)),
    };
  });
}

/** Backwards-compatible single transaction approval. */
export async function signSwapTransaction(
  wallet: Wallet,
  transactionBase64: string,
  expectedAddress?: string,
) {
  return (
    await signSwapTransactions(wallet, [transactionBase64], expectedAddress)
  )[0];
}
