"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FlowGraph } from "@/core/flow";
import type { AppState, Plan } from "@/core/types";
import type { Command } from "./use-workspace";
import { flowFingerprint } from "./flow-fingerprint";

export interface FlowSavePointer {
  id: string;
  revision: number;
}
type SaveCommand = Extract<
  Command,
  { type: "createFlowPlan" | "updateFlowPlan" }
>;
export function useFlowAutosave(options: {
  flow: FlowGraph;
  executionMode: "paper" | "wallet";
  enabled: boolean;
  dirty: boolean;
  draftId: string;
  initialPlan?: FlowSavePointer;
  initialSavedFlow?: FlowGraph;
  command: (
    value: Command,
    onSuccess?: (state: AppState) => void,
  ) => Promise<boolean>;
  onSaved?: (pointer: FlowSavePointer, flow: FlowGraph, plan: Plan) => void;
}) {
  const latest = useRef(options);
  latest.current = options;
  const pointer = useRef<FlowSavePointer | null>(options.initialPlan ?? null);
  const saved = useRef(
    options.initialSavedFlow
      ? flowFingerprint(options.initialSavedFlow)
      : options.initialPlan && !options.dirty
        ? flowFingerprint(options.flow)
        : "",
  );
  const pending = useRef<{ command: SaveCommand; flow: FlowGraph } | null>(
    null,
  );
  const running = useRef<Promise<FlowSavePointer | null> | null>(null);
  const mounted = useRef(true);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const [error, setError] = useState("");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const flush = useCallback((): Promise<FlowSavePointer | null> => {
    if (running.current) return running.current;
    const work = async () => {
      if (!latest.current.enabled) return null;
      if (mounted.current) {
        setStatus("saving");
        setError("");
      }
      while (latest.current.enabled) {
        const current = latest.current;
        const serialized = flowFingerprint(current.flow);
        if (!pending.current && pointer.current && serialized === saved.current)
          break;
        // Preserve an unacknowledged request verbatim for safe replay, even if
        // typing has already produced a newer graph while the request ran.
        if (!pending.current) {
          const flow = structuredClone(current.flow);
          pending.current = {
            flow,
            command: pointer.current
              ? {
                  type: "updateFlowPlan",
                  planId: pointer.current.id,
                  expectedRevision: pointer.current.revision,
                  flow,
                }
              : {
                  type: "createFlowPlan",
                  draftId: current.draftId,
                  flow,
                  executionMode: current.executionMode,
                },
          };
        }
        const request = pending.current;
        let acknowledged = false;
        let ok = false;
        try {
          ok = await current.command(request.command, (state) => {
            const id =
              request.command.type === "createFlowPlan"
                ? request.command.draftId
                : request.command.planId;
            const plan = state.plans.find((item) => item.id === id);
            if (!plan || plan.status !== "draft") return;
            pointer.current = { id: plan.id, revision: plan.revision ?? 0 };
            saved.current = flowFingerprint(request.flow);
            acknowledged = true;
            latest.current.onSaved?.(pointer.current, request.flow, plan);
          });
        } catch {
          /* Failed requests retain their idempotent envelope for retry. */
        }
        if (!ok || !acknowledged) {
          if (mounted.current) {
            setStatus("error");
            setError(
              "Changes are kept on this device. Retry saving before activating.",
            );
          }
          return null;
        }
        pending.current = null;
        if (!mounted.current) return pointer.current;
      }
      if (mounted.current) setStatus("saved");
      return pointer.current;
    };
    running.current = work().finally(() => {
      running.current = null;
    });
    return running.current;
  }, []);
  const serialized = flowFingerprint(options.flow);
  useEffect(() => {
    if (!options.enabled || !options.dirty) return;
    const timer = setTimeout(() => {
      void flush();
    }, 500);
    return () => clearTimeout(timer);
  }, [serialized, options.enabled, options.dirty, flush]);
  return {
    status,
    error,
    planId: pointer.current?.id ?? null,
    revision: pointer.current?.revision ?? 0,
    inFlight: status === "saving",
    synced: !!pointer.current && serialized === saved.current,
    flush,
  };
}
