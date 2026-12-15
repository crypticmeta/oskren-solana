"use client";

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AppState } from "@/core/types";
import { track } from "./analytics";
import type { FlowGraph } from "@/core/flow";
import {
  runWalletRequest,
  WalletRequestRejected,
  type WalletOperation,
} from "./wallet-request";

export type Command =
  | { type: "registerToken"; mint: string }
  | { type: "loadTokens"; assetIds: string[] }
  | {
      type: "createFlowPlan";
      draftId?: string;
      flow: FlowGraph;
      executionMode: "paper" | "wallet";
    }
  | { type: "beginPlanEdit"; planId: string; expectedRevision: number }
  | {
      type: "updateFlowPlan";
      planId: string;
      expectedRevision: number;
      flow: FlowGraph;
    }
  | { type: "createBasket"; name: string; assetIds: string[] }
  | {
      type: "createPlan";
      name?: string;
      basketId: string;
      signalId: string;
      operator: "lte" | "gte";
      threshold: string;
      sellBps: 2500 | 5000 | 10000;
      direction?: "entry" | "exit" | "both";
      entryBasketId?: string;
      entryBasketVersion?: number;
      budgetUsdc?: string;
      executionMode?: "paper" | "wallet";
    }
  | { type: "activate"; planId: string; expectedRevision?: number }
  | { type: "pause" | "resume" | "cancel"; planId: string }
  | { type: "retry"; runId: string }
  | { type: "reset" }
  | { type: "replayTick"; scenario: "calm" | "trigger" | "recover" | "partial" }
  | { type: "setMarketMode"; mode: "live" | "replay" };

export async function jsonRequest<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const mutating = !!options?.method && options.method !== "GET";
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(options?.body ? { "Content-Type": "application/json" } : {}),
      ...options?.headers,
    },
  }).catch((cause) => {
    if (mutating && !options?.signal?.aborted)
      track("app_error", { error_code: "network", outcome: "failed" });
    throw cause;
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    if (mutating)
      track("app_error", {
        error_code:
          response.status === 401 || response.status === 403
            ? "permission"
            : response.status >= 500 || response.status === 429
              ? "unavailable"
              : "validation",
        outcome: "failed",
      });
    const RequestError =
      response.status >= 400 && response.status < 500 && response.status !== 408
        ? WalletRequestRejected
        : Error;
    throw new RequestError(
      typeof result?.error === "string"
        ? result.error
        : "The workspace could not complete that request. Please try again.",
    );
  }
  return result as T;
}

function useWorkspaceState() {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [busy, setBusy] = useState(false);
  const stateRef = useRef<AppState | null>(null);
  const commitState = useCallback((next: AppState) => {
    stateRef.current = next;
    setState(next);
  }, []);
  const mutation = useRef(false);
  const revision = useRef(0);
  const refreshStrict = useCallback(
    async (signal?: AbortSignal) => {
      const at = revision.current;
      const bounded = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
        : AbortSignal.timeout(10_000);
      const next = await jsonRequest<AppState>("/api/state", {
        signal: bounded,
      });
      if (at === revision.current && !mutation.current) {
        commitState(next);
        setConnectionError("");
      }
      return next;
    },
    [commitState],
  );
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const at = revision.current;
      try {
        return await refreshStrict(signal);
      } catch (cause) {
        if (!signal?.aborted && at === revision.current)
          setConnectionError(
            cause instanceof Error
              ? cause.message
              : "The workspace is unavailable.",
          );
      }
    },
    [refreshStrict],
  );
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const interval = window.setInterval(() => {
      if (!mutation.current) void refresh(controller.signal);
    }, 4000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [refresh]);
  const command = useCallback(
    async (value: Command, onSuccess?: (state: AppState) => void) => {
      if (mutation.current) return false;
      mutation.current = true;
      revision.current++;
      setBusy(true);
      setError("");
      const previous = stateRef.current;
      try {
        const next = await jsonRequest<AppState>("/api/command", {
          method: "POST",
          body: JSON.stringify(value),
        });
        commitState(next);
        if (
          value.type === "activate" ||
          value.type === "pause" ||
          value.type === "cancel"
        ) {
          const plan = next.plans.find((item) => item.id === value.planId);
          const before = previous?.plans.find(
            (item) => item.id === value.planId,
          );
          const expected =
            value.type === "activate"
              ? "active"
              : value.type === "pause"
                ? "paused"
                : "cancelled";
          if (plan?.status === expected && before?.status !== expected)
            track(
              value.type === "activate"
                ? "plan_activated"
                : value.type === "pause"
                  ? "plan_paused"
                  : "plan_stopped",
              {
                mode: plan.executionMode === "wallet" ? "live" : "demo",
                editor: "visual",
                outcome: "confirmed",
              },
            );
        }
        onSuccess?.(next);
        return true;
      } catch (cause) {
        setError(
          cause instanceof Error
            ? cause.message
            : "That action could not be completed.",
        );
        return false;
      } finally {
        mutation.current = false;
        revision.current++;
        setBusy(false);
      }
    },
    [commitState],
  );
  const walletCommand = useCallback(
    async (action: "verify" | "import" | "disconnect", body: unknown = {}) => {
      if (mutation.current)
        throw new Error(
          "Wait for the current action to finish, then try again.",
        );
      mutation.current = true;
      revision.current++;
      setBusy(true);
      const baseline = stateRef.current;
      const operation: WalletOperation = {
        action,
        address:
          action === "verify"
            ? body &&
              typeof body === "object" &&
              "address" in body &&
              typeof body.address === "string"
              ? body.address
              : undefined
            : baseline?.walletAddress,
        baselineImportId: baseline?.walletImport?.id,
        baselinePortfolioId: baseline?.portfolio?.id,
      };
      try {
        const next = await runWalletRequest({
          operation,
          mutate: (signal) =>
            jsonRequest<AppState>(`/api/wallet/${action}`, {
              method: "POST",
              body: JSON.stringify(body),
              signal,
            }),
          read: (signal) => jsonRequest<AppState>("/api/state", { signal }),
          onRecovered: commitState,
        });
        commitState(next);
        setConnectionError("");
        if (
          action === "verify" &&
          operation.address &&
          next.walletAddress === operation.address &&
          baseline?.walletAddress !== next.walletAddress
        )
          track("wallet_connected", { outcome: "confirmed" });
        return next;
      } finally {
        mutation.current = false;
        revision.current++;
        setBusy(false);
      }
    },
    [commitState],
  );
  return {
    state,
    error: error || connectionError,
    setError,
    busy,
    command,
    walletCommand,
    refresh,
    refreshStrict,
  };
}

const WorkspaceContext = createContext<ReturnType<
  typeof useWorkspaceState
> | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const workspace = useWorkspaceState();
  return createElement(
    WorkspaceContext.Provider,
    { value: workspace },
    children,
  );
}

export function useWorkspace() {
  const workspace = useContext(WorkspaceContext);
  if (!workspace)
    throw new Error("Workspace must be rendered inside its shared layout.");
  return workspace;
}
