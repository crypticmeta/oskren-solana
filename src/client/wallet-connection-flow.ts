import type { WalletProof } from "./wallet";

export type WalletSignInStage =
  | "connecting"
  | "preparing"
  | "reconnecting"
  | "signing"
  | "verifying"
  | "importing";

export class WalletConnectionCancelled extends Error {
  constructor() {
    super("Wallet connection was cancelled.");
    this.name = "WalletConnectionCancelled";
  }
}

interface WalletConnectionFlow {
  isCurrent: () => boolean;
  onStage: (stage: WalletSignInStage) => void;
  verifiedAddress?: string;
  hasUnsettled: boolean;
  connect: () => Promise<string>;
  challenge: (address: string) => Promise<string>;
  sign: (challenge: string, address: string) => Promise<WalletProof>;
  verify: (proof: WalletProof) => Promise<unknown>;
  importBalances: () => Promise<unknown>;
  refresh: () => Promise<{ walletAddress?: string }>;
}

/** Provider prompts cannot be aborted; an abandoned attempt cannot continue authentication. */
export async function runWalletConnection(flow: WalletConnectionFlow) {
  const current = () => {
    if (!flow.isCurrent()) throw new WalletConnectionCancelled();
  };
  const stage = (next: WalletSignInStage) => {
    current();
    flow.onStage(next);
  };
  stage("connecting");
  const address = await flow.connect();
  current();
  if (address === flow.verifiedAddress && flow.hasUnsettled) {
    // Reconnecting must preserve the existing frozen allocation and reserved snapshot.
    stage("reconnecting");
    const refreshed = await flow.refresh();
    current();
    if (refreshed.walletAddress !== address)
      throw new Error(
        "Your wallet account changed. Reconnect the verified account.",
      );
    return "reconnected" as const;
  }
  stage("preparing");
  const challenge = await flow.challenge(address);
  current();
  stage("signing");
  const proof = await flow.sign(challenge, address);
  current();
  if (proof.address !== address)
    throw new Error(
      "Your wallet account changed during sign-in. Please try again.",
    );
  stage("verifying");
  await flow.verify(proof);
  current();
  stage("importing");
  await flow.importBalances();
  current();
  return "connected" as const;
}
