"use client";
import { ChevronDown, Info } from "lucide-react";
import { Modal } from "./modal";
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
  const reserve = transactions
    .reduce(
      (total, transaction) =>
        total + BigInt(transaction.summary.executionBudgetLamports || "0"),
      0n,
    )
    .toString();
  return (
    <Modal
      title="Activate plan"
      onClose={() => {
        if (pending) return false;
        controller.closeReview();
      }}
      preventClose={pending}
      error={error}
      className="automation-vault-review compact-activation-review"
    >
      {condition?.type === "flow_action" ? (
        <p className="compact-trade-summary">
          {flowRuleLabel(condition.flow, assets)}
        </p>
      ) : (
        transactions.map((t) => {
          const member = review.group.members.find(
            (m) => m.strategyId === t.strategyId,
          );
          const asset = assets.find((a) => a.id === member?.assetId);
          return (
            <p className="compact-trade-summary" key={t.requestId}>
              {member?.definition.action.type === "sell" ? "Sell" : "Buy"}{" "}
              {asset ? tradeAssetDisplay(asset).symbol : t.summary.asset} ·{" "}
              {automationAmountLabel(
                t.summary.inputAmountAtomic,
                t.summary.inputDecimals,
              )}{" "}
              {t.summary.inputSymbol}
            </p>
          );
        })
      )}
      {BigInt(reserve) > 0n && (
        <div className="compact-reserve">
          <span>Execution reserve</span>
          <strong>{automationAmountLabel(reserve, 9)} SOL</strong>
        </div>
      )}
      <p className="automation-hint">Unused execution SOL is refundable.</p>
      <details className="automation-advanced compact-review-details">
        <summary>
          Details <ChevronDown size={17} aria-hidden="true" />
        </summary>
        <p className="automation-hint">
          Funding authorises automatic trades. Monitoring starts after all
          allocations confirm; you can close the app. Permission has no
          scheduled expiry and can be revoked.
        </p>
        <p className="automation-hint">
          Trading funds stay in your vaults. Oskren holds the execution reserve
          separately and charges actual network fees, including on-chain failed
          attempts. Your wallet shows the funding fee and account rent.
        </p>
        {transactions.map((t) => (
          <div key={t.requestId}>
            <p className="automation-hint">
              {t.summary.asset} · Slippage limit {t.summary.slippageBps / 100}%
            </p>
            <p className="automation-address">{t.vaultAddress}</p>
          </div>
        ))}
      </details>
      <div className="form-actions">
        <button
          type="button"
          disabled={pending}
          onClick={() => void controller.approve()}
        >
          {pending
            ? "Awaiting approval…"
            : controller.retryingSubmission
              ? "Retry submission"
              : "Approve & activate"}
        </button>
        <button
          className="text-button"
          type="button"
          disabled={pending}
          onClick={controller.closeReview}
        >
          Cancel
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
        .filter(
          (g) =>
            !g.preparationOnly &&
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
