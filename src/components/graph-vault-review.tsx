"use client";
import { ChevronDown, Info } from "lucide-react";
import { Modal } from "./modal";
import { ExecutionReserveLine } from "./execution-budget";
import { graphVaultStatus, type useGraphVault } from "@/client/use-graph-vault";
import { automationAmountLabel } from "./automation-panel";
import { tradeAssetDisplay } from "@/client/asset-display";
import type { Asset } from "@/core/types";
import { flowRuleLabel } from "@/core/flow";
type Controller = ReturnType<typeof useGraphVault>;
export function GraphVaultReview({
  controller,
  assets,
}: {
  controller: Controller;
  assets: readonly Asset[];
}) {
  const { review, pending, error } = controller;
  if (!review) return null;
  const transactions = review.transactions;
  const condition = review.group.members[0]?.definition.start?.condition;
  const totals = new Map<
    string,
    { symbol: string; decimals: number; amount: bigint }
  >();
  for (const t of transactions) {
    const member = review.group.members.find(
      (m) => m.strategyId === t.strategyId,
    );
    const asset = assets.find((a) => a.id === member?.assetId);
    const buying = member?.definition.action.type === "buy";
    const symbol = buying
      ? "USDC"
      : asset
        ? tradeAssetDisplay(asset).symbol
        : t.summary.inputSymbol;
    const key = buying ? "USDC" : member?.assetId || t.summary.inputSymbol;
    const previous = totals.get(key);
    totals.set(key, {
      symbol,
      decimals: t.summary.inputDecimals,
      amount: (previous?.amount || 0n) + BigInt(t.summary.inputAmountAtomic),
    });
  }
  return (
    <Modal
      title="Activate Live plan"
      onClose={() => {
        if (pending) return false;
        controller.closeReview();
      }}
      preventClose={pending}
      error={error}
      className="automation-vault-review"
    >
      <p className="automation-review-intro">
        Approve funding once. Oskren starts monitoring after confirmation and
        executes matching trades while you’re away.
      </p>
      {condition?.type === "flow_action" && (
        <p className="rule-line">{flowRuleLabel(condition.flow, assets)}</p>
      )}
      {transactions.length > 1 && (
        <dl className="automation-review-facts">
          {[...totals].map(([key, total]) => (
            <div key={key}>
              <dt>Total {total.symbol} allocation</dt>
              <dd>
                {automationAmountLabel(total.amount.toString(), total.decimals)}{" "}
                {total.symbol}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {transactions.map((t) => {
        const member = review.group.members.find(
          (m) => m.strategyId === t.strategyId,
        );
        const asset = assets.find((a) => a.id === member?.assetId);
        const buying = member?.definition.action.type === "buy";
        const unit = buying
          ? "USDC"
          : asset
            ? tradeAssetDisplay(asset).symbol
            : t.summary.inputSymbol;
        return (
          <section key={t.requestId}>
            <strong>
              {buying ? "Buy" : "Sell"}{" "}
              {asset ? tradeAssetDisplay(asset).symbol : t.summary.asset}
            </strong>
            <p>
              Allocate{" "}
              {automationAmountLabel(
                t.summary.inputAmountAtomic,
                t.summary.inputDecimals,
              )}{" "}
              {unit}
            </p>
            <details className="automation-advanced">
              <summary>
                Vault details <ChevronDown size={17} aria-hidden="true" />
              </summary>
              <p className="automation-hint">
                Slippage limit: {t.summary.slippageBps / 100}%
              </p>
              <p className="automation-address">{t.vaultAddress}</p>
            </details>
          </section>
        );
      })}
      <ExecutionReserveLine
        lamports={transactions
          .reduce(
            (total, transaction) =>
              total +
              BigInt(transaction.summary.executionBudgetLamports || "0"),
            0n,
          )
          .toString()}
      />
      <details className="automation-advanced">
        <summary>
          Funding and permissions <ChevronDown size={17} aria-hidden="true" />
        </summary>
        <p className="automation-hint">
          {transactions.length} funding{" "}
          {transactions.length === 1 ? "transaction" : "transactions"} ·{" "}
          {review.group.members.length} vault{" "}
          {review.group.members.length === 1 ? "allocation" : "allocations"}.
          All allocations must confirm before monitoring starts. Permission has
          no scheduled expiry; you can stop the plan and revoke it.
        </p>
      </details>
      <p className="automation-hint">
        Funding moves the displayed amounts into your plan’s vaults and
        authorises its trades. Your wallet shows the additional SOL network fees
        and account rent before approval.
      </p>
      <label className="automation-wallet-choice">
        Wallet
        <select
          value={controller.selectedWallet}
          onChange={(e) => controller.setSelectedWallet(e.target.value)}
          disabled={pending || controller.retryingSubmission}
        >
          <option value="">Choose your verified wallet</option>
          {controller.wallets.map((w) => (
            <option key={w.name} value={w.name}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
      <div className="form-actions">
        <button
          type="button"
          disabled={
            pending ||
            (!controller.selectedWallet && !controller.retryingSubmission)
          }
          onClick={() => void controller.approve()}
        >
          {pending
            ? "Awaiting wallet and submission…"
            : controller.retryingSubmission
              ? "Retry signed submission"
              : "Approve funding & activate"}
        </button>
        <button
          className="secondary"
          type="button"
          disabled={pending}
          onClick={controller.closeReview}
        >
          Close review
        </button>
      </div>
    </Modal>
  );
}
export function GraphVaultProgress({ controller }: { controller: Controller }) {
  return (
    <>
      {controller.error && !controller.review && (
        <div className="error-banner" role="alert">
          <Info size={20} aria-hidden="true" />
          <span>{controller.error}</span>
        </div>
      )}
      {controller.groups
        .filter((g) =>
          ["awaiting_approval", "confirming", "needs_attention"].includes(
            g.status,
          ),
        )
        .map((g) => {
          const copy = graphVaultStatus(g);
          return (
            <section
              key={g.id}
              className="automation-activation-progress"
              aria-label="Graph activation status"
            >
              <strong>{copy.title}</strong>
              <p>{copy.detail}</p>
              <button
                type="button"
                className="secondary"
                disabled={controller.pending}
                onClick={() => void controller.cancel(g)}
              >
                Cancel activation
              </button>
            </section>
          );
        })}
    </>
  );
}
