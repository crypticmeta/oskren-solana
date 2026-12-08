"use client";

import { useEffect, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ExternalLink,
  RefreshCw,
  Wallet,
} from "lucide-react";
import type { AppState, ExitRun, LiveQuote } from "@/core/types";
import { jsonRequest } from "@/client/use-workspace";
import {
  detectWallets,
  signSwapTransaction,
  subscribeWallets,
  type WalletDescriptor,
} from "@/client/wallet";
import { number, quantity, shortAddress, time } from "@/client/format";
import { Modal } from "./modal";
import { WalletIcon } from "./wallet-icon";
import "./live-execution.css";
import "./trade-actions.css";

export function LiveExecution({
  state,
  run,
  refresh,
}: {
  state: AppState;
  run: ExitRun;
  refresh: () => Promise<void>;
}) {
  const [wallets, setWallets] = useState<WalletDescriptor[]>([]);
  const [selectedWallet, setSelectedWallet] = useState("");
  const [walletChoiceOpen, setWalletChoiceOpen] = useState(false);
  const [quote, setQuote] = useState<{
    itemId: string;
    value: LiveQuote;
  } | null>(null);
  const [pending, setPending] = useState("");
  const [uncertain, setUncertain] = useState("");
  const [error, setError] = useState("");
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    setWallets(detectWallets());
    return subscribeWallets(setWallets);
  }, []);
  useEffect(() => {
    if (!quote) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [quote]);
  const matchingWallets = quote
    ? wallets.filter((wallet) =>
        wallet.wallet.accounts.some(
          (account) => account.address === quote.value.walletAddress,
        ),
      )
    : [];
  const fixedWallet =
    matchingWallets.length === 1 &&
    matchingWallets[0].name === selectedWallet &&
    !walletChoiceOpen
      ? matchingWallets[0]
      : null;
  const hasActionableItems = run.items.some((item) =>
    ["awaiting_approval", "failed", "submitted", "outcome_unknown"].includes(
      item.status,
    ),
  );
  const unresolved = run.items.some((item) =>
    ["submitted", "outcome_unknown"].includes(item.status),
  );
  const quotedItem =
    quote && run.items.find((item) => item.id === quote.itemId);
  const quotedAsset =
    quotedItem && state.assets.find((asset) => asset.id === quotedItem.assetId);
  const entry = (quotedItem?.direction || run.direction) === "entry";
  const usdc = state.assets.find((asset) => asset.id === "usd-coin")!;
  const quotedInput = entry ? usdc : quotedAsset;
  const quotedOutput = entry ? quotedAsset : usdc;
  const expired = !!quote && clock >= Date.parse(quote.value.expiresAt);
  const noLongerReady =
    !!quotedItem &&
    quotedItem.status !== "awaiting_approval" &&
    quotedItem.status !== "failed";

  async function getQuote(itemId: string) {
    setError("");
    setPending(itemId);
    try {
      const value = await jsonRequest<LiveQuote>("/api/live/quote", {
        method: "POST",
        body: JSON.stringify({ runId: run.id, itemId, slippageBps: 50 }),
      });
      setClock(Date.now());
      setQuote({ itemId, value });
      setWalletChoiceOpen(false);
      setSelectedWallet(
        wallets.find((wallet) =>
          wallet.wallet.accounts.some(
            (account) => account.address === value.walletAddress,
          ),
        )?.name || "",
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A quote could not be prepared.",
      );
    } finally {
      setPending("");
    }
  }
  async function approve() {
    if (!quote || expired || pending || unresolved || noLongerReady) return;
    const wallet = wallets.find((item) => item.name === selectedWallet);
    if (!wallet) {
      setError("Choose the wallet connected to your verified account.");
      return;
    }
    const current = quote;
    setPending(current.itemId);
    setError("");
    let submitting = false;
    try {
      const signed = await signSwapTransaction(
        wallet.wallet,
        current.value.transactionBase64,
        current.value.walletAddress,
      );
      // A wallet prompt can outlive the quote. Never submit an expired approval.
      if (Date.now() >= Date.parse(current.value.expiresAt))
        throw new Error(
          "The quote expired while your wallet was open. Request a fresh quote.",
        );
      submitting = true;
      setQuote(null);
      await jsonRequest<AppState>("/api/live/execute", {
        method: "POST",
        body: JSON.stringify({
          quoteId: current.value.quoteId,
          signedTransaction: signed.signedTransaction,
        }),
      });
      setUncertain("");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The swap could not be completed.",
      );
      if (submitting) setUncertain(current.itemId);
    } finally {
      setPending("");
      await refresh();
    }
  }
  async function reconcile(itemId: string) {
    setPending(itemId);
    setError("");
    try {
      await jsonRequest<AppState>("/api/live/reconcile", {
        method: "POST",
        body: JSON.stringify({ runId: run.id, itemId }),
      });
      setUncertain("");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The chain outcome could not be checked. Try checking again.",
      );
      // An execute request can be rejected before a signature is persisted.
      // Only an authoritative state read may unlock that local uncertainty.
      try {
        const current = await jsonRequest<AppState>("/api/state");
        const item = current.runs
          .find((value) => value.id === run.id)
          ?.items.find((value) => value.id === itemId);
        if (
          item &&
          (["confirmed", "failed"].includes(item.status) ||
            (item.status === "awaiting_approval" && !item.transactionSignature))
        ) {
          setUncertain("");
          setError(
            item.status === "awaiting_approval"
              ? "No submitted transaction is recorded. Review a fresh quote before trying again."
              : "",
          );
        }
      } catch {
        /* Keep the lock until the server can establish the outcome. */
      }
    } finally {
      setPending("");
      await refresh();
    }
  }
  return (
    <div className="live-execution">
      {hasActionableItems && (
        <p className="live-approval-note">
          Solana mainnet · Approve each swap in your wallet. Keep SOL for
          network fees.
        </p>
      )}
      <div className="live-item-list">
        {run.items.map((item) => {
          const asset = state.assets.find(
            (asset) => asset.id === item.assetId,
          )!;
          const itemEntry = (item.direction || run.direction) === "entry";
          const DirectionIcon = itemEntry ? ArrowDownLeft : ArrowUpRight;
          const input = itemEntry ? usdc : asset;
          const output = itemEntry ? asset : usdc;
          const awaiting = ["awaiting_approval", "failed"].includes(
            item.status,
          );
          const needsCheck =
            ["submitted", "outcome_unknown"].includes(item.status) ||
            uncertain === item.id;
          return (
            <div
              className={`live-item trade-action-${itemEntry ? "entry" : "exit"}`}
              key={item.id}
            >
              <div>
                <span className="trade-action-label">
                  <DirectionIcon size={16} aria-hidden="true" />
                  {itemEntry ? "Buy" : "Sell"} {asset.symbol}
                </span>
                <strong>
                  {number(
                    quantity(item.quantityAtomic, input.decimals),
                    input.decimals,
                  )}{" "}
                  {input.symbol} → {output.symbol}
                </strong>
                <span className={`status status-${item.status}`}>
                  {item.status.replaceAll("_", " ")}
                </span>
                {item.error && (
                  <small className="danger-text">{item.error}</small>
                )}
                {item.status === "confirmed" && (
                  <small>
                    Confirmed {time(item.confirmedAt)} · Received{" "}
                    {number(
                      quantity(
                        item.confirmedOutputAtomic ||
                          item.proceedsUsdcAtomic ||
                          "0",
                        output.decimals,
                      ),
                      output.decimals,
                    )}{" "}
                    {output.symbol}
                  </small>
                )}
                {item.explorerUrl && (
                  <a
                    href={item.explorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-button"
                  >
                    View transaction <ExternalLink size={14} />
                  </a>
                )}
              </div>
              {needsCheck ? (
                <button
                  type="button"
                  className="secondary"
                  disabled={!!pending}
                  onClick={() => void reconcile(item.id)}
                >
                  <RefreshCw size={16} />
                  {pending === item.id ? "Checking…" : "Check chain outcome"}
                </button>
              ) : (
                awaiting && (
                  <button
                    type="button"
                    disabled={!!pending || unresolved || !!uncertain}
                    onClick={() => void getQuote(item.id)}
                  >
                    {pending === item.id ? "Preparing…" : "Review swap"}
                  </button>
                )
              )}
            </div>
          );
        })}
      </div>
      {unresolved && (
        <p className="field-help">
          A transaction is awaiting a chain outcome. Check it before requesting
          another swap.
        </p>
      )}
      {error && !quote && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {quote && quotedAsset && quotedInput && quotedOutput && (
        <Modal
          title={`Review real ${entry ? "Buy" : "Sell"} swap`}
          preventClose={!!pending}
          error={error}
          onClose={() => {
            if (!pending) {
              setQuote(null);
              setError("");
            }
          }}
        >
          <p className="notice">
            Solana mainnet · This approval can spend real tokens.
          </p>
          <div
            className={`swap-summary trade-action-card trade-action-${entry ? "entry" : "exit"}`}
          >
            <span className="trade-action-label">
              {entry ? (
                <ArrowDownLeft size={18} aria-hidden="true" />
              ) : (
                <ArrowUpRight size={18} aria-hidden="true" />
              )}
              {entry ? "Buy" : "Sell"} {quotedAsset.symbol}
            </span>
            <strong>
              {number(
                quantity(quote.value.inputAmount, quotedInput.decimals),
                quotedInput.decimals,
              )}{" "}
              {quotedInput.symbol}
            </strong>
            <span>to approximately</span>
            <strong>
              {number(
                quantity(quote.value.outAmount, quotedOutput.decimals),
                quotedOutput.decimals,
              )}{" "}
              {quotedOutput.symbol}
            </strong>
          </div>
          <dl className="quote-details">
            <div>
              <dt>Minimum received</dt>
              <dd>
                {number(
                  quantity(quote.value.minOutAmount, quotedOutput.decimals),
                  quotedOutput.decimals,
                )}{" "}
                {quotedOutput.symbol}
              </dd>
            </div>
            <div>
              <dt>Slippage limit</dt>
              <dd>{quote.value.slippageBps / 100}%</dd>
            </div>
            <div>
              <dt>Price impact</dt>
              <dd>{number(quote.value.priceImpactPct, 4)}%</dd>
            </div>
            <div>
              <dt>Swap fee</dt>
              <dd>{quote.value.feeBps / 100}%</dd>
            </div>
            <div>
              <dt>Quoted fees & rent</dt>
              <dd>
                {number(
                  (quote.value.signatureFeeLamports +
                    quote.value.priorityFeeLamports +
                    quote.value.rentFeeLamports) /
                    1e9,
                  9,
                )}{" "}
                SOL
              </dd>
            </div>
            {quote.value.simulatedNativeDebitLamports !== undefined && (
              <div>
                <dt>Estimated SOL debit</dt>
                <dd>
                  {number(quote.value.simulatedNativeDebitLamports / 1e9, 9)}{" "}
                  SOL
                </dd>
              </div>
            )}
            <div>
              <dt>Wallet</dt>
              <dd title={quote.value.walletAddress}>
                {shortAddress(quote.value.walletAddress)}
              </dd>
            </div>
            <div>
              <dt>Quote expires</dt>
              <dd>{time(quote.value.expiresAt)}</dd>
            </div>
          </dl>
          <details className="quote-mints">
            <summary>
              <span>Verify token addresses</span>
              <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <p>Input: {quote.value.inputMint}</p>
            <p>
              Output {quotedOutput.symbol}: {quote.value.outputMint}
            </p>
            <p>Wallet: {quote.value.walletAddress}</p>
          </details>
          {fixedWallet ? (
            <div className="approval-wallet-identity">
              <span>
                <WalletIcon
                  name={fixedWallet.name}
                  icon={fixedWallet.icon}
                  size={24}
                />
                {fixedWallet.name}
              </span>
              <button
                type="button"
                className="text-button"
                disabled={!!pending}
                onClick={() => setWalletChoiceOpen(true)}
              >
                Change wallet
              </button>
            </div>
          ) : (
            <>
              <label htmlFor={`swap-wallet-${run.id}`}>Approval wallet</label>
              <select
                id={`swap-wallet-${run.id}`}
                value={selectedWallet}
                disabled={!!pending}
                onChange={(event) => setSelectedWallet(event.target.value)}
              >
                <option value="">Choose wallet</option>
                {wallets.map((wallet) => (
                  <option key={wallet.name} value={wallet.name}>
                    {wallet.name}
                  </option>
                ))}
              </select>
            </>
          )}
          {!wallets.length && (
            <p className="field-help">
              Open Oskren in a browser with a Solana wallet. Connect the
              verified account before approving.
            </p>
          )}
          {(expired || noLongerReady) && (
            <p role="status" className="field-error">
              {expired
                ? "This quote has expired. Request a fresh quote before approving."
                : "This item has changed. Close and check its current status."}
            </p>
          )}
          <div className="form-actions">
            {expired && !noLongerReady ? (
              <button
                type="button"
                disabled={!!pending || unresolved || !!uncertain}
                onClick={() => void getQuote(quote.itemId)}
              >
                <RefreshCw size={16} />
                {pending ? "Preparing quote…" : "Request new quote"}
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  !!pending ||
                  expired ||
                  unresolved ||
                  noLongerReady ||
                  !selectedWallet
                }
                onClick={() => void approve()}
              >
                <Wallet size={16} />
                {pending
                  ? "Waiting for wallet / network…"
                  : "Approve real swap in wallet"}
              </button>
            )}
            <button
              type="button"
              className="secondary"
              disabled={!!pending}
              onClick={() => {
                setQuote(null);
                setError("");
              }}
            >
              Close quote
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
