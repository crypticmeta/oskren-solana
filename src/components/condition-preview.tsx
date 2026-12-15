"use client";

import { useId, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  Circle,
  FlaskConical,
  RotateCcw,
} from "lucide-react";
import type { AppState } from "@/core/types";
import {
  evaluateFlow,
  validateFlowStructure,
  type FlowGraph,
} from "@/core/flow";
import { InputGroupField } from "./ui/input-group-field";
import { track } from "@/client/analytics";
import { editablePrice } from "@/client/format";

export function ConditionPreview({
  flow,
  state,
}: {
  flow: FlowGraph;
  state: AppState;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const signals = [
    ...new Set(
      flow.nodes.flatMap((node) =>
        node.type === "signal" ? [node.assetId] : [],
      ),
    ),
  ];
  const valid = validateFlowStructure(flow.nodes, flow.edges).valid;
  const preview = useMemo(() => {
    if (!valid)
      return { actions: {}, nodes: {} } as ReturnType<typeof evaluateFlow>;
    const now = new Date().toISOString();
    const observations = { ...state.prices };
    for (const [assetId, priceUsd] of Object.entries(prices)) {
      observations[assetId] = {
        assetId,
        priceUsd,
        observedAt: now,
        fetchedAt: now,
        source: "replay",
      };
    }
    return evaluateFlow(
      flow,
      observations,
      Date.now(),
      state.market.maxObservationAgeSeconds,
    );
  }, [
    flow,
    state.prices,
    state.market.maxObservationAgeSeconds,
    prices,
    valid,
  ]);
  const actions = flow.nodes.filter(
    (node) => node.type === "buy" || node.type === "sell",
  );
  return (
    <section
      className={`condition-preview${open ? " is-open" : ""}`}
      aria-label="Test conditions"
    >
      <button
        type="button"
        className="condition-preview-trigger"
        aria-expanded={open}
        aria-controls={`${id}-body`}
        onClick={() => {
          setOpen(!open);
          if (!open) track("rule_test_opened", { editor: "visual" });
        }}
      >
        <span>
          <FlaskConical size={17} aria-hidden="true" />
          Test conditions
        </span>
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      <div
        id={`${id}-body`}
        className="condition-preview-body"
        inert={!open}
        aria-hidden={!open}
      >
        <div className="condition-preview-clip">
          <div className="condition-preview-content">
            <div className="condition-preview-intro">
              <p>Try a price and see which actions would run.</p>
              <span>Preview only. No trades.</span>
            </div>
            <div className="condition-preview-inputs">
              {signals.map((assetId) => (
                <InputGroupField
                  key={assetId}
                  label={`${state.assets.find((asset) => asset.id === assetId)?.symbol || assetId} price · USD`}
                  inputMode="decimal"
                  value={
                    prices[assetId] ??
                    editablePrice(state.prices[assetId]?.priceUsd || "")
                  }
                  onChange={(event) => {
                    setPrices((current) => ({
                      ...current,
                      [assetId]: event.target.value,
                    }));
                  }}
                  onBlur={() =>
                    track("rule_test_completed", {
                      editor: "visual",
                      outcome:
                        valid &&
                        actions.every((node) =>
                          ["true", "false"].includes(
                            preview.actions[node.id]?.outcome || "",
                          ),
                        )
                          ? "passed"
                          : "blocked",
                    })
                  }
                />
              ))}
              <button
                type="button"
                className="text-button condition-preview-reset"
                disabled={!Object.keys(prices).length}
                onClick={() => setPrices({})}
              >
                <RotateCcw size={14} aria-hidden="true" />
                Use current prices
              </button>
            </div>
            <div
              className="condition-preview-results"
              aria-live="polite"
              aria-atomic="true"
            >
              {!valid && (
                <p className="condition-preview-empty">
                  Complete your rule’s connections and settings to test it.
                </p>
              )}
              {actions.map((node) => {
                const outcome = preview.actions[node.id]?.outcome;
                const ready = outcome === "true";
                const targets = node.assetIds
                  .map(
                    (assetId) =>
                      state.assets.find((asset) => asset.id === assetId)
                        ?.symbol || assetId,
                  )
                  .join(", ");
                return (
                  <div
                    key={node.id}
                    className="condition-preview-result"
                    data-outcome={ready ? "ready" : "waiting"}
                  >
                    {ready ? (
                      <Check size={17} aria-hidden="true" />
                    ) : (
                      <Circle size={16} aria-hidden="true" />
                    )}
                    <strong>
                      {node.type === "buy" ? "Buy" : "Sell"} {targets}
                    </strong>
                    <span key={outcome}>
                      {ready
                        ? "Would trigger"
                        : outcome === "false"
                          ? "Condition not met"
                          : "Waiting for valid data"}
                    </span>
                  </div>
                );
              })}
              {!actions.length && valid && (
                <p className="condition-preview-empty">
                  Add a Buy or Sell action to see its result.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
