import type { AppState } from "../core/types";
import { WALLET_IMPORT_PENDING_MS } from "../core/wallet-import";

export type WalletAction = "verify" | "import" | "disconnect";
export interface WalletOperation {
  action: WalletAction;
  address?: string;
  baselineImportId?: string;
  baselinePortfolioId?: string;
}

/** An HTTP refusal is authoritative; transport failure leaves completion unknown. */
export class WalletRequestRejected extends Error {}
export class WalletRequestUncertain extends Error {
  readonly name = "WalletRequestUncertain";
  constructor(
    readonly operation: WalletOperation,
    readonly recoveredState: AppState | undefined,
    readonly cause: unknown,
  ) {
    super(
      "The request could not be confirmed. Check wallet status before trying again.",
    );
  }
  outcome(state: AppState) {
    return walletOperationOutcome(this.operation, state);
  }
  isCompleted(state: AppState) {
    return this.outcome(state) === "completed";
  }
}

export function walletOperationCompleted(
  operation: WalletOperation,
  state: AppState,
): boolean {
  if (operation.action === "disconnect") return !state.walletAddress;
  if (!operation.address || state.walletAddress !== operation.address)
    return false;
  if (operation.action === "verify")
    return (
      state.walletImport?.address === operation.address &&
      state.walletImport.id !== operation.baselineImportId
    );
  // An old ready snapshot cannot prove that this refresh completed.
  return (
    state.walletImport?.address === operation.address &&
    state.walletImport.status === "ready" &&
    state.walletImport.id !== operation.baselineImportId &&
    state.portfolio?.source === "wallet" &&
    state.portfolio.walletAddress === operation.address &&
    state.portfolio.id !== operation.baselinePortfolioId
  );
}

export function walletOperationOutcome(
  operation: WalletOperation,
  state: AppState,
): "completed" | "failed" | "unknown" {
  if (walletOperationCompleted(operation, state)) return "completed";
  if (
    operation.action === "import" &&
    operation.address &&
    state.walletAddress === operation.address &&
    state.walletImport?.address === operation.address &&
    state.walletImport.id !== operation.baselineImportId &&
    state.walletImport.status === "error"
  )
    return "failed";
  return "unknown";
}

/** Expiry permits an explicit new read; it does not prove the earlier request failed. */
export function walletOperationCanRetry(
  operation: WalletOperation,
  state: AppState,
  now = Date.now(),
): boolean {
  const reading = state.walletImport;
  if (
    operation.action !== "import" ||
    !operation.address ||
    state.walletAddress !== operation.address ||
    reading?.address !== operation.address ||
    reading.id === operation.baselineImportId ||
    reading.status !== "pending" ||
    reading.phase !== "reading" ||
    !reading.startedAt
  )
    return false;
  const started = Date.parse(reading.startedAt);
  return (
    Number.isFinite(now) &&
    Number.isFinite(started) &&
    started > 0 &&
    started <= now &&
    now - started >= WALLET_IMPORT_PENDING_MS
  );
}

export async function runWalletRequest(options: {
  operation: WalletOperation;
  mutate: (signal: AbortSignal) => Promise<AppState>;
  read: (signal: AbortSignal) => Promise<AppState>;
  onRecovered: (state: AppState) => void;
  mutationTimeoutMs?: number;
  recoveryTimeoutMs?: number;
}): Promise<AppState> {
  try {
    return await options.mutate(
      AbortSignal.timeout(options.mutationTimeoutMs ?? 45_000),
    );
  } catch (cause) {
    let recovered: AppState | undefined;
    try {
      recovered = await options.read(
        AbortSignal.timeout(options.recoveryTimeoutMs ?? 10_000),
      );
      options.onRecovered(recovered);
    } catch {
      /* Keep the last known snapshot if recovery is unavailable. */
    }
    // Never reinterpret a known server refusal as success from an older state.
    if (cause instanceof WalletRequestRejected) throw cause;
    if (recovered && walletOperationCompleted(options.operation, recovered))
      return recovered;
    throw new WalletRequestUncertain(options.operation, recovered, cause);
  }
}
