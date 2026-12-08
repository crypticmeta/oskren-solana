"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, Copy, LoaderCircle } from "lucide-react";
import type { WalletDescriptor } from "@/client/wallet";
import type { WalletBrowserLink } from "@/client/wallet-mobile";
import { WalletIcon } from "./wallet-icon";
import "./wallet-connection.css";

export type WalletConnectionStep =
  | "choose"
  | "connecting"
  | "preparing"
  | "signing"
  | "verifying"
  | "importing"
  | "reconnecting"
  | "connected"
  | "disconnecting"
  | "error";

export type WalletRecoveryAction =
  "retry" | "choose" | "plans" | "market" | "check";

export interface WalletConnectionProps {
  wallets: WalletDescriptor[];
  discoveryReady: boolean;
  step: WalletConnectionStep;
  /** The wallet involved in the current attempt; not the owner of walletAddress. */
  selectedWallet?: WalletDescriptor | null;
  /** Provider metadata bound by the controller to the verified walletAddress. */
  verifiedWallet?: WalletDescriptor | null;
  walletAddress?: string;
  error?: string;
  retryLabel?: string;
  errorAction?: WalletRecoveryAction;
  recoveryPending?: boolean;
  onboarding?: boolean;
  hasUnsettled?: boolean;
  canRefresh?: boolean;
  refreshDisabledReason?: string;
  disabled?: boolean;
  mobileLinks?: WalletBrowserLink[];
  onConnect: (wallet: WalletDescriptor) => void;
  onRetry?: () => void;
  onBack?: () => void;
  onRefresh: () => void;
  onDisconnect: () => void;
  onDone: () => void;
  onViewPlans?: () => void;
  onEnableLiveData?: () => void;
  onDemo?: () => void;
  onRefreshWallets?: () => void;
  /** Optional clipboard boundary for safe host integration and recovery previews. */
  copyText?: (value: string) => Promise<void>;
}

const pendingLabels = {
  connecting: "Open your wallet to connect.",
  preparing: "Preparing your sign-in message…",
  signing: "Sign once to verify this wallet.",
  verifying: "Verifying your signature…",
  importing: "Reading your supported holdings…",
  reconnecting: "Checking your wallet status…",
  disconnecting: "Unlinking this wallet from Oskren…",
} as const;
const recoveryLabels: Record<WalletRecoveryAction, string> = {
  retry: "Try again",
  choose: "Choose a wallet",
  plans: "View active plan",
  market: "Use live prices",
  check: "Check wallet status",
};

function ProviderIdentity({
  provider,
  size = 32,
  className = "",
}: {
  provider: WalletDescriptor;
  size?: number;
  className?: string;
}) {
  return (
    <div className={`wallet-provider-identity ${className}`}>
      <WalletIcon name={provider.name} icon={provider.icon} size={size} />
      <span>{provider.name}</span>
    </div>
  );
}

export function WalletConnection({
  wallets,
  discoveryReady,
  step,
  selectedWallet,
  verifiedWallet,
  walletAddress,
  error,
  retryLabel,
  errorAction = "retry",
  recoveryPending = false,
  onboarding = false,
  hasUnsettled = false,
  canRefresh = true,
  refreshDisabledReason,
  disabled = false,
  mobileLinks = [],
  onConnect,
  onRetry,
  onBack,
  onRefresh,
  onDisconnect,
  onDone,
  onViewPlans,
  onEnableLiveData,
  onDemo,
  onRefreshWallets,
  copyText = (value) => navigator.clipboard.writeText(value),
}: WalletConnectionProps) {
  const [query, setQuery] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<{
    address: string;
    state: "copied" | "manual";
  } | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moreId = useId();
  const fullAddressId = useId();
  const filtered = wallets.filter((wallet) =>
    wallet.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const primary = query.trim() ? filtered : filtered.slice(0, 3);
  const others = query.trim() ? [] : filtered.slice(3);
  const pendingLabel =
    step in pendingLabels
      ? pendingLabels[step as keyof typeof pendingLabels]
      : undefined;
  const showAddress =
    !!walletAddress &&
    [
      "connected",
      "importing",
      "reconnecting",
      "disconnecting",
      "error",
    ].includes(step);
  const copied =
    copyFeedback !== null &&
    copyFeedback.address === walletAddress &&
    copyFeedback.state === "copied";
  const manualCopy =
    copyFeedback !== null &&
    copyFeedback.address === walletAddress &&
    copyFeedback.state === "manual";
  const layout =
    step === "choose"
      ? "choose"
      : pendingLabel
        ? "wait"
        : step === "connected"
          ? "account"
          : "recovery";
  const recoveryAction = recoveryPending ? "check" : errorAction;
  const recoveryNeutral =
    recoveryAction !== "retry" || /^Request declined\b/i.test(error || "");
  const primaryRecovery =
    recoveryAction === "plans"
      ? onViewPlans || onRetry
      : recoveryAction === "market"
        ? onEnableLiveData || onRetry
        : onRetry;
  const recoveryLabel = retryLabel || recoveryLabels[recoveryAction];
  const waitingProvider = [
    "importing",
    "reconnecting",
    "disconnecting",
  ].includes(step)
    ? verifiedWallet || (!showAddress ? selectedWallet : null)
    : selectedWallet;
  const hasAttemptIdentity =
    step === "error" &&
    selectedWallet &&
    !showAddress &&
    recoveryAction !== "choose";

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  async function copyAddress() {
    if (!walletAddress) return;
    const address = walletAddress;
    if (copyTimer.current) clearTimeout(copyTimer.current);
    try {
      await copyText(address);
      setCopyFeedback({ address, state: "copied" });
      copyTimer.current = setTimeout(() => {
        setCopyFeedback((current) =>
          current?.address === address ? null : current,
        );
      }, 2000);
    } catch {
      setCopyFeedback({ address, state: "manual" });
    }
  }

  function walletRow(descriptor: WalletDescriptor, index: number) {
    return (
      <button
        type="button"
        className="wallet-provider-row"
        onClick={() => onConnect(descriptor)}
        aria-label={`Connect ${descriptor.name}`}
        key={`${descriptor.name}-${index}`}
        disabled={disabled}
      >
        <WalletIcon name={descriptor.name} icon={descriptor.icon} size={32} />
        <span>{descriptor.name}</span>
      </button>
    );
  }

  const accountIdentity = showAddress && (
    <section className="wallet-account-panel" aria-label="Verified wallet">
      {verifiedWallet && !pendingLabel && (
        <ProviderIdentity provider={verifiedWallet} />
      )}
      <div className="wallet-account-address">
        <code aria-hidden="true">
          {walletAddress.length > 20
            ? `${walletAddress.slice(0, 6)}…${walletAddress.slice(-6)}`
            : walletAddress}
        </code>
        <span className="sr-only">Wallet address: {walletAddress}</span>
        <button
          type="button"
          className="wallet-copy-address"
          onClick={() => void copyAddress()}
          aria-label={copied ? "Address copied" : "Copy wallet address"}
        >
          {copied ? (
            <Check size={16} aria-hidden="true" />
          ) : (
            <Copy size={16} aria-hidden="true" />
          )}
        </button>
      </div>
      {copied && (
        <span className="sr-only" role="status">
          Wallet address copied
        </span>
      )}
      {manualCopy && (
        <div className="wallet-manual-copy">
          <label htmlFor={fullAddressId}>Wallet address</label>
          <input
            id={fullAddressId}
            readOnly
            value={walletAddress}
            onFocus={(event) => event.currentTarget.select()}
          />
          <p role="status">
            Copy isn’t available here. Select and copy this address.
          </p>
        </div>
      )}
    </section>
  );

  return (
    <div
      className="wallet-connect"
      data-layout={layout}
      data-onboarding={onboarding || undefined}
    >
      {step === "choose" && (
        <>
          {!discoveryReady ? (
            <p
              className="wallet-status wallet-discovery-status"
              role="status"
              aria-live="polite"
            >
              <LoaderCircle
                className="wallet-connect-spinner"
                size={17}
                aria-hidden="true"
              />{" "}
              Looking for wallets…
            </p>
          ) : wallets.length ? (
            <div className="wallet-choice-options" aria-busy={disabled}>
              {(wallets.length > 6 || query.trim().length > 0) && (
                <input
                  className="wallet-search"
                  type="search"
                  aria-label="Search wallets"
                  placeholder="Search wallets"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              )}
              <div className="wallet-provider-list">
                {primary.map(walletRow)}
              </div>
              {!filtered.length && (
                <p
                  className="wallet-empty-search"
                  role="status"
                  aria-live="polite"
                >
                  No wallet matches “{query}”.
                </p>
              )}
              {others.length > 0 && (
                <>
                  <button
                    type="button"
                    className="wallet-quiet-button"
                    aria-expanded={moreOpen}
                    aria-controls={moreId}
                    onClick={() => setMoreOpen((open) => !open)}
                  >
                    {moreOpen ? "Fewer wallets" : "More wallets"}
                  </button>
                  <div
                    id={moreId}
                    className="wallet-more-panel"
                    hidden={!moreOpen}
                  >
                    <div className="wallet-provider-list">
                      {others.map(walletRow)}
                    </div>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="wallet-empty-state">
              <p>No Solana wallet detected.</p>
              <p>
                {mobileLinks.length
                  ? "Open Oskren in your wallet app."
                  : "Install or enable a Solana wallet extension."}
              </p>
              <div className="wallet-install-links">
                {mobileLinks.length ? (
                  mobileLinks.map((link) => (
                    <a key={link.name} href={link.href}>
                      Open {link.name}
                    </a>
                  ))
                ) : (
                  <>
                    <a
                      href="https://phantom.com/download"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Get Phantom
                    </a>
                    <a
                      href="https://www.solflare.com/download/"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Get Solflare
                    </a>
                  </>
                )}
              </div>
              {onRefreshWallets && (
                <button
                  type="button"
                  className="wallet-quiet-button"
                  onClick={onRefreshWallets}
                >
                  Check again
                </button>
              )}
            </div>
          )}
          {onDemo && (
            <button
              type="button"
              className="wallet-quiet-button wallet-demo-link"
              onClick={onDemo}
            >
              Try Demo
            </button>
          )}
        </>
      )}

      {pendingLabel && (
        <>
          <div className="wallet-wait-identity" aria-busy="true">
            <div className="wallet-wait-symbol" aria-hidden="true">
              {waitingProvider ? (
                <WalletIcon
                  name={waitingProvider.name}
                  icon={waitingProvider.icon}
                  size={44}
                />
              ) : null}
              <LoaderCircle
                className="wallet-connect-spinner"
                size={waitingProvider ? 20 : 28}
              />
            </div>
            {waitingProvider && <span>{waitingProvider.name}</span>}
          </div>
          <p
            className="wallet-status wallet-wait-status"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {pendingLabel}
          </p>
          {showAddress && accountIdentity}
          {onBack && (
            <button
              type="button"
              className="wallet-quiet-button"
              onClick={onBack}
            >
              Back to wallets
            </button>
          )}
        </>
      )}

      {step === "connected" && (
        <>
          {accountIdentity}
          <div className="wallet-account-actions">
            <button
              type="button"
              className="wallet-primary-action"
              onClick={onDone}
            >
              Done
            </button>
            {!hasUnsettled && (
              <div className="wallet-secondary-actions" aria-busy={disabled}>
                {canRefresh && (
                  <button
                    type="button"
                    className="wallet-quiet-button"
                    onClick={onRefresh}
                    disabled={disabled || !canRefresh || hasUnsettled}
                  >
                    Refresh balances
                  </button>
                )}
                <button
                  type="button"
                  className="wallet-quiet-button"
                  onClick={onDisconnect}
                  disabled={disabled || hasUnsettled}
                >
                  Disconnect
                </button>
              </div>
            )}
            {(!canRefresh || hasUnsettled) && (
              <p className="wallet-context-note">
                {refreshDisabledReason ||
                  "Finish or cancel the unfinished plan before replacing this snapshot."}
              </p>
            )}
            {hasUnsettled && onViewPlans && (
              <button
                type="button"
                className="wallet-text-action"
                onClick={onViewPlans}
              >
                View plan
              </button>
            )}
            {!hasUnsettled && !canRefresh && onEnableLiveData && (
              <button
                type="button"
                className="wallet-text-action"
                onClick={onEnableLiveData}
                disabled={disabled}
              >
                Use live prices
              </button>
            )}
          </div>
        </>
      )}

      {step === "error" && (
        <div className="wallet-recovery">
          {hasAttemptIdentity && selectedWallet && (
            <ProviderIdentity
              provider={selectedWallet}
              className="wallet-attempt-identity"
            />
          )}
          <p
            className="wallet-error"
            data-tone={recoveryNeutral ? "neutral" : "danger"}
            role={recoveryNeutral ? "status" : "alert"}
            aria-live={recoveryNeutral ? "polite" : undefined}
          >
            {error || "Connection wasn’t completed. Try again."}
          </p>
          {accountIdentity}
          <div className="wallet-recovery-actions" aria-busy={disabled}>
            {primaryRecovery && (
              <button
                type="button"
                className="wallet-primary-action"
                onClick={primaryRecovery}
                disabled={disabled}
              >
                {recoveryLabel}
              </button>
            )}
            {onBack &&
              recoveryAction !== "choose" &&
              recoveryAction !== "check" &&
              !recoveryPending && (
                <button
                  type="button"
                  className="wallet-quiet-button"
                  onClick={onBack}
                >
                  Choose another wallet
                </button>
              )}
          </div>
        </div>
      )}
    </div>
  );
}
