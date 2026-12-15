"use client";

import { number, quantity } from "@/client/format";

export function ExecutionReserveLine({ lamports }: { lamports?: string }) {
  if (!lamports || !/^[0-9]+$/.test(lamports) || BigInt(lamports) === 0n)
    return null;
  return (
    <div className="execution-reserve-summary">
      <dl className="automation-review-facts">
        <div>
          <dt>Refundable execution reserve</dt>
          <dd>{number(quantity(lamports, 9), 9)} SOL</dd>
        </div>
      </dl>
      <p className="automation-hint">
        Covers automatic transaction fees, including on-chain failed attempts.
        Oskren holds this SOL separately from your trading vault. Unused SOL can
        be refunded. Execution pauses when the reserve runs low.
      </p>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ExecutionBudget,
  ExecutionBudgetRequest,
} from "@/core/execution-budget";
import { jsonRequest } from "@/client/use-workspace";
import { detectWallets, signSwapTransaction } from "@/client/wallet";
import { Modal } from "./modal";
import { ChevronDown } from "lucide-react";

type Preparation = {
  requestId: string;
  operation: "topup" | "refund";
  amountLamports: string;
  feeLamports?: string;
  transactionBase64?: string;
  expiresAt?: number;
};
export function executionBudgetNetworkFeeLabel(
  operation: "topup" | "refund",
  feeLamports?: string,
): string {
  return operation === "topup"
    ? "Shown in your wallet"
    : feeLamports
      ? `${number(quantity(feeLamports, 9), 9)} SOL`
      : "Unavailable";
}

export function executionBudgetRequestNotice(
  request: Pick<ExecutionBudgetRequest, "operation" | "status">,
): string {
  if (request.status === "authorized")
    return "Refund requested. Preparing transaction.";
  if (request.status === "confirmed")
    return request.operation === "refund"
      ? "Refund confirmed."
      : "Execution reserve added.";
  if (request.status === "failed")
    return "The reserve transaction failed. Review its status before preparing another request.";
  if (["submitted", "outcome_unknown"].includes(request.status))
    return "Waiting for network confirmation. Pending SOL remains reserved.";
  return "";
}

export function ExecutionBudgetPanel({
  scopeType,
  scopeId,
  accountId,
  walletAddress,
  onUpdated,
  refundReady = true,
}: {
  scopeType: "graph" | "strategy";
  scopeId: string;
  accountId: string;
  walletAddress?: string;
  onUpdated?: () => Promise<unknown> | void;
  refundReady?: boolean;
}) {
  const fullScope = `${scopeType}:${scopeId}`;
  const [budget, setBudget] = useState<ExecutionBudget | null>(null);
  const [review, setReview] = useState<Preparation | null>(null);
  const [pending, setPending] = useState(false);
  const [requestPending, setRequestPending] = useState(false);
  const [error, setError] = useState("");
  const [statusError, setStatusError] = useState("");
  const [notice, setNotice] = useState("");
  const [walletName, setWalletName] = useState("");
  const operation = useRef(false);
  const retained = useRef<Preparation | null>(null);
  const generation = useRef(0);
  const scope = useRef("");
  const currentScope = `${accountId}:${fullScope}:${walletAddress || ""}`;
  if (scope.current !== currentScope) {
    scope.current = currentScope;
    generation.current++;
  }
  const signed = useRef<{
    requestId: string;
    signedTransaction: string;
  } | null>(null);
  const updates = useRef(onUpdated);
  updates.current = onUpdated;
  const apply = (data: {
    budgets: ExecutionBudget[];
    requests?: ExecutionBudgetRequest[];
  }) => {
    setBudget(data.budgets.find((b) => b.scopeId === fullScope) || null);
    setRequestPending(
      !!data.requests?.some(
        (r) =>
          r.scopeId === fullScope &&
          ["authorized", "submitted", "outcome_unknown"].includes(r.status),
      ),
    );
  };
  const refresh = useCallback(async () => {
    const captured = generation.current;
    try {
      const data = await jsonRequest<{
        budgets: ExecutionBudget[];
        requests: ExecutionBudgetRequest[];
      }>("/api/execution-budget", { signal: AbortSignal.timeout(15000) });
      if (generation.current === captured) {
        setStatusError("");
        setBudget(data.budgets.find((b) => b.scopeId === fullScope) || null);
        const waiting = data.requests.find(
          (r) =>
            r.scopeId === fullScope &&
            ["authorized", "submitted", "outcome_unknown"].includes(r.status),
        );
        setRequestPending(!!waiting);
        const request =
          waiting || data.requests.find((r) => r.scopeId === fullScope);
        if (request) {
          setNotice(executionBudgetRequestNotice(request));
          if (
            retained.current?.requestId === request.requestId &&
            request.status !== "ready"
          ) {
            retained.current = null;
            signed.current = null;
            setReview(null);
            setError("");
          }
        }
      }
    } catch (cause) {
      if (generation.current === captured)
        setStatusError(
          cause instanceof Error
            ? cause.message
            : "Execution reserve could not load.",
        );
    }
  }, [accountId, fullScope]);
  useEffect(() => {
    generation.current++;
    setBudget(null);
    setReview(null);
    setError("");
    setNotice("");
    setStatusError("");
    signed.current = null;
    retained.current = null;
    operation.current = false;
    setPending(false);
    setRequestPending(false);
    if (!accountId) return;
    void refresh();
    const timer = setInterval(() => {
      if (!operation.current) void refresh();
    }, 10000);
    return () => {
      generation.current++;
      clearInterval(timer);
    };
  }, [accountId, fullScope, walletAddress, refresh]);
  async function prepare(kind: Preparation["operation"]) {
    if (operation.current) return;
    if (retained.current) {
      setReview(retained.current);
      return;
    }
    const captured = ++generation.current;
    operation.current = true;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const next = await jsonRequest<Preparation>("/api/execution-budget", {
        method: "POST",
        body: JSON.stringify({
          type: "prepare",
          scopeId: fullScope,
          operation: kind,
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (captured !== generation.current) return;
      setReview(next);
      setWalletName(
        detectWallets().find((w) =>
          w.wallet.accounts.some((a) => a.address === walletAddress),
        )?.name || "",
      );
    } catch (cause) {
      if (captured === generation.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "Reserve operation could not be prepared.",
        );
    } finally {
      if (captured === generation.current) {
        operation.current = false;
        setPending(false);
      }
    }
  }
  async function approve() {
    if (!review || operation.current || !walletAddress) return;
    const current = review,
      captured = ++generation.current;
    operation.current = true;
    setPending(true);
    setError("");
    try {
      if (
        !signed.current &&
        !retained.current &&
        current.expiresAt &&
        Date.now() >= current.expiresAt
      )
        throw Error("This review expired. Close it and prepare a new request.");
      let body: object;
      if (current.operation === "topup") {
        if (!signed.current) {
          const wallet = detectWallets().find((w) => w.name === walletName);
          if (!wallet || !current.transactionBase64)
            throw Error("Choose your verified wallet.");
          const result = await signSwapTransaction(
            wallet.wallet,
            current.transactionBase64,
            walletAddress,
          );
          if (captured !== generation.current) return;
          signed.current = {
            requestId: current.requestId,
            signedTransaction: result.signedTransaction,
          };
        }
        body = { type: "submit", ...signed.current };
      } else body = { type: "refund", requestId: current.requestId };
      retained.current = current;
      const next = await jsonRequest<{
        budgets: ExecutionBudget[];
        requests: ExecutionBudgetRequest[];
      }>("/api/execution-budget", {
        method: "POST",
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      if (captured !== generation.current) return;
      apply(next);
      retained.current = null;
      signed.current = null;
      setReview(null);
      setNotice(
        current.operation === "refund"
          ? "Refund requested. Preparing transaction."
          : "Submitted. Waiting for network confirmation.",
      );
      void updates.current?.();
    } catch (cause) {
      if (captured === generation.current)
        setError(
          (cause instanceof Error
            ? cause.message
            : "Submission could not complete.") +
            " Retry this request to check or submit the same operation.",
        );
    } finally {
      if (captured === generation.current) {
        operation.current = false;
        setPending(false);
      }
    }
  }
  const sol = (value: string) => `${number(quantity(value, 9), 9)} SOL`;
  const wallets = detectWallets();
  if (!budget)
    return error || statusError ? (
      <p className="field-error" role="alert">
        {error || statusError}
      </p>
    ) : null;
  if (BigInt(budget.depositedLamports) === 0n) return null;
  return (
    <section className="execution-budget-panel" aria-label="Execution reserve">
      <strong>Execution reserve</strong>
      {budget && (
        <dl className="automation-facts">
          <div>
            <dt>SOL reserve</dt>
            <dd>{sol(budget.availableLamports)}</dd>
          </div>
          <div>
            <dt>Spent on network fees</dt>
            <dd>{sol(budget.spentLamports)}</dd>
          </div>
          {BigInt(budget.reservedLamports) > 0n && (
            <div>
              <dt>Pending transactions</dt>
              <dd>{sol(budget.reservedLamports)}</dd>
            </div>
          )}
        </dl>
      )}
      {budget.spendableLamports !== undefined &&
        budget.protectedLamports !== undefined && (
          <details className="automation-advanced">
            <summary>
              Reserve breakdown <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <dl className="automation-facts">
              <div>
                <dt>Available for trades</dt>
                <dd>{sol(budget.spendableLamports)}</dd>
              </div>
              <div>
                <dt>Protected for refunds</dt>
                <dd>
                  {sol(
                    (BigInt(budget.availableLamports) <
                    BigInt(budget.protectedLamports)
                      ? BigInt(budget.availableLamports)
                      : BigInt(budget.protectedLamports)
                    ).toString(),
                  )}
                </dd>
              </div>
            </dl>
          </details>
        )}
      <p className="automation-hint">
        Oskren holds this SOL separately from your trading vault. Part of the
        reserve is kept available for refunds. Actual transaction fees are
        charged, including on-chain failed attempts. Stop the plan to refund
        unused SOL, less the refund’s network fee.
      </p>
      {(error || statusError) && !review && (
        <p className="field-error" role="alert">
          {error || statusError}
        </p>
      )}
      {notice && (
        <p className="automation-hint" role="status">
          {notice}
        </p>
      )}
      <div className="automation-record-actions">
        <button
          type="button"
          className="secondary"
          disabled={pending || requestPending || !!review}
          onClick={() => void prepare("topup")}
        >
          Add execution SOL
        </button>
        <button
          type="button"
          className="secondary"
          disabled={
            pending ||
            requestPending ||
            !!review ||
            !budget ||
            !refundReady ||
            BigInt(budget.reservedLamports) > 0n ||
            BigInt(budget.availableLamports) === 0n
          }
          onClick={() => void prepare("refund")}
        >
          Refund unused SOL
        </button>
      </div>
      {BigInt(budget.reservedLamports) > 0n ? (
        <p className="automation-hint">
          Pending transaction costs must settle before a refund.
        </p>
      ) : (
        !refundReady && (
          <p className="automation-hint">
            Stop the plan before refunding its unused SOL.
          </p>
        )
      )}
      {review && (
        <Modal
          title={
            review.operation === "refund"
              ? "Refund unused SOL"
              : "Add execution reserve"
          }
          preventClose={pending}
          error={error}
          onClose={() => {
            if (pending) return false;
            setReview(null);
          }}
        >
          <dl className="automation-review-facts">
            <div>
              <dt>
                {review.operation === "refund"
                  ? "Amount returned"
                  : "Execution reserve added"}
              </dt>
              <dd>{sol(review.amountLamports)}</dd>
            </div>
            {(review.operation === "topup" || review.feeLamports) && (
              <div>
                <dt>Network fee</dt>
                <dd>
                  {executionBudgetNetworkFeeLabel(
                    review.operation,
                    review.feeLamports,
                  )}
                </dd>
              </div>
            )}
          </dl>
          <p className="automation-hint">
            {review.operation === "refund"
              ? "The refund goes only to your verified wallet. Submitted trades must settle before their reserved fees become refundable."
              : "This approval adds SOL for automatic transaction fees. Unused credit remains refundable."}
          </p>
          {review.operation === "topup" && (
            <label className="automation-wallet-choice">
              Wallet
              <select
                value={walletName}
                disabled={pending || !!signed.current}
                onChange={(event) => setWalletName(event.target.value)}
              >
                <option value="">Choose your verified wallet</option>
                {wallets.map((w) => (
                  <option key={w.name} value={w.name}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="form-actions">
            <button
              type="button"
              disabled={
                pending || (review.operation === "topup" && !walletName)
              }
              onClick={() => void approve()}
            >
              {pending
                ? "Submitting…"
                : signed.current
                  ? "Retry signed submission"
                  : review.operation === "refund"
                    ? "Confirm refund"
                    : "Approve reserve"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => setReview(null)}
            >
              Back
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
