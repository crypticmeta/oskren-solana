"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Plan } from "@/core/types";
import type {
  GraphVaultGroup,
  GraphFundingTransaction,
  GraphVaultResponse,
} from "@/core/graph-vault-types";
export type {
  GraphVaultGroup,
  GraphFundingTransaction,
  GraphVaultResponse,
} from "@/core/graph-vault-types";
import { jsonRequest } from "./use-workspace";
import {
  detectWallets,
  subscribeWallets,
  signSwapTransactions,
  resolveConnectedWallet,
  type WalletDescriptor,
} from "./wallet";

export function graphVaultStatus(group: GraphVaultGroup) {
  if (group.error) return { title: "Needs attention", detail: group.error };
  const copy = {
    awaiting_approval: [
      "Waiting for wallet approval",
      "Approve the displayed allocation to fund this graph. Monitoring has not started.",
    ],
    confirming: [
      "Confirming funding",
      "The server will start monitoring after every allocation is confirmed and checked. You can close this page after submission.",
    ],
    monitoring: [
      "Monitoring",
      "Funds and permissions were checked. Actions run on the server when their conditions match.",
    ],
    paused: ["Paused", "Resume monitoring when you are ready."],
    completed: [
      "Completed",
      "The graph’s actions have finished. Review results and remaining vault funds.",
    ],
    cancelled: [
      "Stopped",
      "New actions will not start. Submitted transactions still reconcile; vault funds remain recoverable.",
    ],
    needs_attention: [
      "Needs attention",
      "Review the funding and execution status before continuing.",
    ],
  }[group.status];
  return { title: copy[0], detail: copy[1] };
}
export function useGraphVault({
  accountId,
  walletAddress,
  executionMode,
  onUpdated,
}: {
  accountId: string;
  walletAddress?: string;
  executionMode: "paper" | "wallet";
  onUpdated?: () => unknown | Promise<unknown>;
}) {
  const [groups, setGroups] = useState<GraphVaultGroup[]>([]),
    [review, setReview] = useState<{
      group: GraphVaultGroup;
      transactions: GraphFundingTransaction[];
    } | null>(null),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [statusError, setStatusError] = useState(""),
    [wallets, setWallets] = useState<WalletDescriptor[]>([]),
    [selectedWallet, setSelectedWallet] = useState("");
  const scope = useRef("");
  const scopeKey = useRef("");
  const scopeGeneration = useRef(0);
  const readVersion = useRef(0);
  const nextScopeKey = `${accountId}:${executionMode}:${walletAddress || ""}`;
  if (scopeKey.current !== nextScopeKey) {
    scopeKey.current = nextScopeKey;
    scope.current = `${nextScopeKey}:${++scopeGeneration.current}`;
  }
  const alive = useRef(true),
    busy = useRef(false),
    updates = useRef(onUpdated);
  updates.current = onUpdated;
  const signedBatch = useRef<{
    scope: string;
    groupId: string;
    review: { group: GraphVaultGroup; transactions: GraphFundingTransaction[] };
    signedTransactions: {
      strategyId: string;
      requestId: string;
      signedTransaction: string;
    }[];
  } | null>(null);
  const refresh = useCallback(async () => {
    // Let the workspace establish its credential before making parallel reads.
    if (!accountId) return;
    const captured = scope.current;
    const version = ++readVersion.current;
    try {
      const next = await jsonRequest<GraphVaultResponse>(
        `/api/graph-vault?mode=${executionMode}`,
        { signal: AbortSignal.timeout(15000) },
      );
      if (
        alive.current &&
        scope.current === captured &&
        version === readVersion.current
      ) {
        setGroups(next.groups);
        setStatusError("");
        const submitted = signedBatch.current;
        if (
          submitted &&
          next.groups.some(
            (g) =>
              g.id === submitted.groupId &&
              [
                "confirming",
                "monitoring",
                "paused",
                "completed",
                "cancelled",
              ].includes(g.status),
          )
        ) {
          signedBatch.current = null;
          setReview(null);
          setError("");
        }
      }
    } catch (cause) {
      if (
        alive.current &&
        scope.current === captured &&
        version === readVersion.current
      )
        setStatusError(
          cause instanceof Error
            ? cause.message
            : "Graph status could not load. Refresh to try again.",
        );
    }
  }, [accountId, executionMode, walletAddress]);
  useEffect(() => {
    alive.current = true;
    setGroups([]);
    setReview(null);
    setError("");
    setStatusError("");
    signedBatch.current = null;
    setPending(false);
    busy.current = false;
    setWallets(detectWallets());
    const unsubscribe = subscribeWallets(setWallets);
    void refresh();
    const timer = setInterval(() => {
      if (!busy.current) void refresh();
    }, 5000);
    return () => {
      alive.current = false;
      clearInterval(timer);
      unsubscribe();
    };
  }, [refresh]);
  async function notifyWorkspace(captured: string) {
    try {
      await updates.current?.();
    } catch {
      if (alive.current && scope.current === captured)
        setError(
          "The vault state was saved. Refresh the workspace to update its display.",
        );
    }
  }
  async function prepare(plan: Plan) {
    if (busy.current) return;
    if (signedBatch.current) {
      setReview(signedBatch.current.review);
      setError(
        "A signed funding submission is unresolved. Retry its submission before preparing another activation.",
      );
      return;
    }
    if (
      executionMode !== "wallet" ||
      plan.executionMode !== "wallet" ||
      !walletAddress
    ) {
      setError("Connect and verify the Live owner wallet before activating.");
      return;
    }
    const captured = scope.current;
    busy.current = true;
    ++readVersion.current;
    setPending(true);
    setError("");
    try {
      const next = await jsonRequest<GraphVaultResponse>("/api/graph-vault", {
        method: "POST",
        body: JSON.stringify({
          type: "prepare",
          planId: plan.id,
          revision: plan.revision ?? 0,
          mode: "wallet",
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (!alive.current || captured !== scope.current) return;
      setGroups(next.groups);
      signedBatch.current = null;
      if (next.group && next.transactions?.length) {
        setReview({ group: next.group, transactions: next.transactions });
        setSelectedWallet(
          resolveConnectedWallet(wallets, walletAddress)?.name || "",
        );
      } else setReview(null);
      await notifyWorkspace(captured);
    } catch (cause) {
      if (alive.current && captured === scope.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "Activation could not be prepared.",
        );
    } finally {
      if (captured === scope.current) {
        busy.current = false;
        if (alive.current) setPending(false);
      }
    }
  }
  async function approve() {
    if (!review || busy.current || !walletAddress) return;
    const current = review,
      captured = scope.current;
    busy.current = true;
    ++readVersion.current;
    setPending(true);
    setError("");
    try {
      if (!signedBatch.current) {
        const wallet = resolveConnectedWallet(
          wallets,
          walletAddress,
          selectedWallet,
        );
        if (!wallet)
          throw new Error(
            "Reconnect your verified wallet before approving funding.",
          );
        if (
          current.transactions.some(
            (t) => t.expiresAt && Date.now() >= Date.parse(t.expiresAt),
          )
        )
          throw new Error(
            "This funding review expired. Close it and prepare Activate again.",
          );
        const results = await signSwapTransactions(
          wallet.wallet,
          current.transactions.map((t) => t.transactionBase64),
          walletAddress,
        );
        if (!alive.current || captured !== scope.current) return;
        signedBatch.current = {
          scope: captured,
          groupId: current.group.id,
          review: current,
          signedTransactions: results.map((r, i) => ({
            strategyId: current.transactions[i].strategyId,
            requestId: current.transactions[i].requestId,
            signedTransaction: r.signedTransaction,
          })),
        };
      }
      const batch = signedBatch.current;
      if (batch.scope !== captured || batch.groupId !== current.group.id)
        throw new Error(
          "The wallet or activation changed. Refresh its funding status.",
        );
      const next = await jsonRequest<GraphVaultResponse>("/api/graph-vault", {
        method: "POST",
        body: JSON.stringify({
          type: "submit",
          groupId: batch.groupId,
          mode: "wallet",
          signedTransactions: batch.signedTransactions,
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (!alive.current || captured !== scope.current) return;
      setGroups(next.groups);
      setReview(null);
      signedBatch.current = null;
      await notifyWorkspace(captured);
    } catch (cause) {
      if (alive.current && captured === scope.current) {
        if (!signedBatch.current && current.group.preparationOnly) {
          setReview(null);
          await notifyWorkspace(captured);
        }
        setError(
          (cause instanceof Error
            ? cause.message
            : "Funding approval could not complete.") +
            (signedBatch.current
              ? " The signed batch is kept here. Retry submission or refresh status; do not create another deposit."
              : ""),
        );
      }
    } finally {
      if (captured === scope.current) {
        busy.current = false;
        if (alive.current) setPending(false);
      }
    }
  }
  async function control(
    group: GraphVaultGroup,
    operation: "cancel" | "pause" | "resume",
  ) {
    if (busy.current) return;
    const captured = scope.current;
    busy.current = true;
    ++readVersion.current;
    setPending(true);
    setError("");
    try {
      const next = await jsonRequest<GraphVaultResponse>("/api/graph-vault", {
        method: "POST",
        body: JSON.stringify({
          type: "control",
          groupId: group.id,
          operation,
          mode: "wallet",
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (alive.current && captured === scope.current) {
        setGroups(next.groups);
        if (operation === "cancel") {
          setReview(null);
          if (signedBatch.current?.groupId === group.id)
            signedBatch.current = null;
        }
        await notifyWorkspace(captured);
      }
    } catch (cause) {
      if (alive.current && captured === scope.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "Graph control failed. Refresh and try again.",
        );
    } finally {
      if (captured === scope.current) {
        busy.current = false;
        if (alive.current) setPending(false);
      }
    }
  }
  return {
    groups,
    review,
    pending,
    error: error || statusError,
    wallets,
    selectedWallet,
    setSelectedWallet,
    prepare,
    approve,
    control,
    cancel: (group: GraphVaultGroup) => control(group, "cancel"),
    refresh,
    closeReview: () => {
      if (!pending) {
        setReview(null);
        if (!signedBatch.current) setError("");
      }
    },
    retryingSubmission: !!signedBatch.current,
  };
}
