"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Circle,
  Clock,
  Layers,
  Pause,
  Pencil,
  Copy,
  Play,
  Plus,
  RotateCcw,
  Radio,
  Search,
  SlidersHorizontal,
  TriangleAlert,
  X,
} from "lucide-react";
import type { AppState, Plan } from "@/core/types";
import type { GraphVaultGroup } from "@/core/graph-vault-types";
import { graphVaultStatus } from "@/client/use-graph-vault";
import { getAsset } from "@/core/registry";
import { ruleLabel } from "@/core/rule-label";
import { flowRuleLabel, type FlowGraph } from "@/core/flow";
import { canEditPlan, planEditHref } from "@/client/plan-edit";
import { flowToRuleTemplate } from "@/client/flow-templates";
import { usdcAmount } from "@/core/money";
import type { Command } from "@/client/use-workspace";
import { money, number, quantity, time } from "@/client/format";
import { RuleShareButton } from "./rule-share-button";
import { LiveExecution } from "./live-execution";
import { AssetMark } from "./portfolio-view";
import { ExecutionBudgetPanel } from "./execution-budget";
import "./plan-views.css";
import "./trade-actions.css";

type ModeFilter = "paper" | "wallet";

function RecordFilters({
  query,
  setQuery,
  status,
  setStatus,
  statuses,
  count,
  total,
  noun,
}: {
  query: string;
  setQuery: (value: string) => void;
  status: string;
  setStatus: (value: string) => void;
  statuses: string[];
  count: number;
  total: number;
  noun: string;
}) {
  const filterId = useId();
  return (
    <div className="record-tools">
      <div className="record-filters" aria-label={`${noun} filters`}>
        <label className="record-search">
          <Search size={18} aria-hidden="true" />
          <span className="sr-only">Search {noun}</span>
          <input
            type="search"
            placeholder={`Search ${noun.toLowerCase()}…`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label className="record-select">
          <span id={`${filterId}-status`}>Status</span>
          <select
            aria-labelledby={`${filterId}-status`}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="all">All statuses</option>
            {statuses.map((value) => (
              <option value={value} key={value}>
                {value.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="record-results" role="status">
        {count} of {total} {noun.toLowerCase()}
        {(query || status !== "all") && (
          <button
            className="text-button"
            onClick={() => {
              setQuery("");
              setStatus("all");
            }}
          >
            Clear filters
          </button>
        )}
      </p>
    </div>
  );
}

function NoRecordResults({ noun, reset }: { noun: string; reset: () => void }) {
  return (
    <section className="record-no-results">
      <SlidersHorizontal size={26} aria-hidden="true" />
      <h2>No matching {noun}</h2>
      <p>Try a different search, status or mode.</p>
      <button className="secondary" onClick={reset}>
        Clear filters
      </button>
    </section>
  );
}

/** Native disclosure keeps every action in the document and expands linked runs. */
function RecordDetails({
  children,
  initialOpen = false,
  anchor,
}: {
  children: ReactNode;
  initialOpen?: boolean;
  anchor?: string;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const firstOpen = useRef(initialOpen);
  useEffect(() => {
    // A completed approval must leave its confirmation visible in the open row.
    if (initialOpen && ref.current) ref.current.open = true;
  }, [initialOpen]);
  useEffect(() => {
    if (!anchor) return;
    const reveal = () => {
      if (window.location.hash.slice(1) !== anchor || !ref.current) return;
      ref.current.open = true;
      requestAnimationFrame(() =>
        ref.current
          ?.closest("section")
          ?.scrollIntoView({ block: "start", behavior: "instant" }),
      );
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, [anchor]);
  return (
    <details
      className="record-disclosure"
      ref={ref}
      open={firstOpen.current || undefined}
    >
      {children}
    </details>
  );
}

export function Status({ value }: { value: string }) {
  const Icon = ["completed", "confirmed", "simulated"].includes(value)
    ? CheckCircle2
    : ["failed", "partial", "outcome_unknown"].includes(value)
      ? TriangleAlert
      : value === "paused"
        ? Pause
        : value === "cancelled"
          ? X
          : [
                "active",
                "processing",
                "triggered",
                "submitted",
                "queued",
                "monitoring",
                "confirming",
              ].includes(value)
            ? Radio
            : Circle;
  return (
    <span className={`status status-${value} status-has-icon`}>
      <Icon size={14} aria-hidden="true" />
      {value.replaceAll("_", " ")}
    </span>
  );
}

export function FlowPlanActions({
  flow,
  state,
  plan,
  vaultGroup,
}: {
  flow: FlowGraph;
  state: AppState;
  plan?: Plan;
  vaultGroup?: GraphVaultGroup;
}) {
  return (
    <div className="plan-token-actions flow-plan-actions">
      {flow.nodes
        .filter((node) => node.type === "buy" || node.type === "sell")
        .map((node) => {
          if (node.type !== "buy" && node.type !== "sell") return null;
          const buy = node.type === "buy";
          const runId = plan?.actionRunIds?.[node.id];
          const run = runId
            ? state.runs.find((item) => item.id === runId)
            : undefined;
          const evaluation = plan?.actionEvaluations?.[node.id];
          return (
            <div
              key={node.id}
              className={`plan-action trade-action-card trade-action-${buy ? "entry" : "exit"}`}
            >
              <div className="flow-action-heading">
                <strong className="trade-action-label">
                  {buy ? (
                    <ArrowDownLeft size={16} aria-hidden="true" />
                  ) : (
                    <ArrowUpRight size={16} aria-hidden="true" />
                  )}
                  {buy ? "Buy" : "Sell"}
                </strong>
                <div className="plan-target-tokens">
                  {node.assetIds.map((id) => {
                    const token = state.assets.find((item) => item.id === id);
                    return token ? (
                      <span key={id}>
                        <AssetMark asset={token} />
                        <strong>{token.symbol}</strong>
                      </span>
                    ) : null;
                  })}
                </div>
              </div>
              <p className="flow-action-amount">
                {buy
                  ? `${usdcAmount(node.budgetUsdc)} USDC${node.assetIds.length > 1 ? " · split equally" : ""}`
                  : `${node.sellBps / 100}% of activation holdings → USDC`}
              </p>
              {plan && (
                <div className="flow-action-state">
                  {vaultGroup ? (
                    <>
                      {vaultGroup.members
                        .filter((member) => member.actionNodeId === node.id)
                        .map((member) => (
                          <span key={member.strategyId}>
                            {state.assets.find(
                              (asset) => asset.id === member.assetId,
                            )?.symbol || "Token"}
                            {" · "}
                            {member.runtime.status === "armed"
                              ? "Monitoring"
                              : member.runtime.status.replaceAll("_", " ")}
                          </span>
                        ))}
                      <Link href="/activity" className="text-button">
                        View activity <ArrowRight size={14} />
                      </Link>
                    </>
                  ) : runId ? (
                    <>
                      <Status value={run?.status || "triggered"} />
                      <Link
                        href={`/activity#run-${runId}`}
                        className="text-button"
                      >
                        View result
                        <ArrowRight size={14} />
                      </Link>
                    </>
                  ) : (
                    <span>
                      {plan.status === "draft"
                        ? "Not activated"
                        : plan.status === "cancelled"
                          ? "Cancelled"
                          : evaluation?.outcome === "unknown"
                            ? "Waiting for prices"
                            : plan.status === "paused"
                              ? "Paused"
                              : plan.status === "active"
                                ? "Monitoring"
                                : "Not triggered"}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
    </div>
  );
}

export function PlansView({
  state,
  command,
  busy,
  activate,
  edit,
  embedded = false,
  executionMode = "paper",
  vaultGroups = [],
  controlVault,
}: {
  state: AppState;
  command: (value: Command) => Promise<boolean>;
  busy: boolean;
  activate: (plan: Plan) => void;
  edit: (plan: Plan) => void;
  embedded?: boolean;
  executionMode?: "paper" | "wallet";
  vaultGroups?: GraphVaultGroup[];
  controlVault?: (
    group: GraphVaultGroup,
    operation: "pause" | "resume" | "cancel",
  ) => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const mode: ModeFilter = executionMode;
  const committedVaultGroups = vaultGroups.filter(
    (group) => !group.preparationOnly,
  );
  const scopedPlans = state.plans.filter(
    (plan) => (plan.executionMode || "paper") === executionMode,
  );
  const matchingPlans = scopedPlans.filter((plan) => {
    const basket = state.baskets.find((item) => item.id === plan.basketId);
    const text = plan.flow
      ? flowRuleLabel(plan.flow, state.assets)
      : ruleLabel(
          plan,
          basket?.name || "saved basket",
          state.baskets.find((item) => item.id === plan.entryBasketId)?.name,
          state.assets,
        );
    return (
      (status === "all" ||
        (committedVaultGroups.find((group) => group.planId === plan.id)
          ?.status || plan.status) === status) &&
      (plan.executionMode || "paper") === mode &&
      `${text} ${plan.name}`.toLowerCase().includes(query.trim().toLowerCase())
    );
  });
  const resetFilters = () => {
    setQuery("");
    setStatus("all");
  };
  return (
    <>
      <div className="page-title">
        <div>
          {embedded ? <h2>Saved rules</h2> : <h1>Plans</h1>}
          <p>Manage your signals, conditions and trade actions.</p>
        </div>
        {!!scopedPlans.length && (
          <Link
            href={`/rules?mode=${executionMode === "wallet" ? "live" : "demo"}`}
            className="button"
          >
            <Plus size={18} />
            Build a rule
          </Link>
        )}
      </div>
      {!!scopedPlans.length && (
        <RecordFilters
          query={query}
          setQuery={setQuery}
          status={status}
          setStatus={setStatus}
          statuses={[
            "draft",
            "awaiting_approval",
            "confirming",
            "monitoring",
            "needs_attention",
            "active",
            "paused",
            "triggered",
            "completed",
            "partial",
            "failed",
            "cancelled",
          ]}
          count={matchingPlans.length}
          total={scopedPlans.length}
          noun="Plans"
        />
      )}
      {!!scopedPlans.length && !matchingPlans.length && (
        <NoRecordResults noun="plans" reset={resetFilters} />
      )}
      {!scopedPlans.length ? (
        <section className="panel empty-state">
          <Layers size={32} />
          <h2>No {executionMode === "wallet" ? "Live" : "Demo"} plans</h2>
          <p>Set a price condition, then choose what to buy or sell.</p>
          <Link
            href={`/rules?mode=${executionMode === "wallet" ? "live" : "demo"}`}
            className="button"
          >
            Build a rule
            <ArrowRight size={18} />
          </Link>
        </section>
      ) : (
        <div className="plan-list">
          {[...matchingPlans]
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .map((plan) => {
              const asset = state.assets.find(
                (item) => item.id === plan.signalId,
              )!;
              const basket = state.baskets.find(
                (item) => item.id === plan.basketId,
              );
              const entryBasket = state.baskets.find(
                (item) => item.id === plan.entryBasketId,
              );
              const both = plan.direction === "both";
              const vault = plan.executionModel === "vault";
              const group = committedVaultGroups.find(
                (item) => item.planId === plan.id,
              );
              const preparation = vaultGroups.find(
                (item) => item.planId === plan.id && item.preparationOnly,
              );
              const groupCopy = group ? graphVaultStatus(group) : undefined;
              const actions = both
                ? (["entry", "exit"] as const)
                : ([plan.direction || "exit"] as const);
              return (
                <section className="panel plan-panel" key={plan.id}>
                  <RecordDetails>
                    <summary className="record-summary">
                      <div className="section-heading">
                        <div className="plan-title-group">
                          {plan.flow ? (
                            <Layers size={30} aria-hidden="true" />
                          ) : (
                            <AssetMark asset={asset} />
                          )}
                          <div className="plan-title-copy">
                            <h2>
                              {plan.flow
                                ? flowRuleLabel(plan.flow, state.assets)
                                : ruleLabel(
                                    plan,
                                    basket?.name || "saved basket",
                                    entryBasket?.name,
                                    state.assets,
                                  )}
                            </h2>
                            <p className="plan-mode">
                              {plan.executionMode === "wallet"
                                ? vault
                                  ? "Live · automatic vault execution"
                                  : plan.status === "draft" && plan.flow
                                    ? "Live · approve funding to activate"
                                    : "Live · wallet approval"
                                : "Demo · simulated trades"}
                              <span className="plan-status-mobile">
                                <Status
                                  value={
                                    group?.status ||
                                    (vault ? "loading" : plan.status)
                                  }
                                />
                              </span>
                            </p>
                          </div>
                        </div>
                        <span className="plan-status-desktop">
                          <Status
                            value={
                              group?.status || (vault ? "loading" : plan.status)
                            }
                          />
                        </span>
                      </div>
                      <span className="record-chevron">
                        <ChevronRight size={19} aria-hidden="true" />
                        <span className="sr-only">
                          Show plan details and actions
                        </span>
                      </span>
                    </summary>
                    <div className="record-body">
                      {plan.flow ? (
                        <FlowPlanActions
                          flow={plan.flow}
                          state={state}
                          plan={plan}
                          vaultGroup={group}
                        />
                      ) : (
                        <div className="plan-token-actions">
                          {actions.map((direction) => {
                            const entry = direction === "entry";
                            const targetBasket =
                              entry && both ? entryBasket : basket;
                            const Icon = entry ? ArrowDownLeft : ArrowUpRight;
                            return (
                              <div
                                key={direction}
                                className={`plan-action trade-action-card trade-action-${direction}`}
                              >
                                <small className="trade-action-label">
                                  <Icon size={16} aria-hidden="true" />
                                  {entry ? "BUY" : "SELL"}
                                </small>
                                <div
                                  className="plan-target-tokens"
                                  aria-label={`${entry ? "Buy" : "Sell"} target tokens`}
                                >
                                  {targetBasket?.assetIds.map((id) => {
                                    const token = state.assets.find(
                                      (item) => item.id === id,
                                    );
                                    return token ? (
                                      <span key={id}>
                                        <AssetMark asset={token} />
                                        <strong>{token.symbol}</strong>
                                      </span>
                                    ) : null;
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                      <div className="plan-evaluation">
                        <Clock size={16} />
                        <span>
                          {vault
                            ? groupCopy?.detail || "Loading vault status…"
                            : plan.lastEvaluation
                              ? `${plan.lastEvaluation.reason} · ${time(plan.lastEvaluation.evaluatedAt)}`
                              : plan.status === "draft"
                                ? "Activate to begin monitoring."
                                : "Waiting for the first evaluation."}
                        </span>
                      </div>
                      {!!plan.allocations.length && (
                        <details className="allocation-details">
                          <summary className="plan-disclosure-summary">
                            <span>
                              Amounts fixed at activation ·{" "}
                              {plan.allocations.length}{" "}
                              {plan.allocations.length === 1 ? "swap" : "swaps"}
                            </span>
                            <ChevronRight size={16} aria-hidden="true" />
                          </summary>
                          {plan.allocations.map((allocation) => {
                            const target = state.assets.find(
                              (item) => item.id === allocation.assetId,
                            )!;
                            const entry =
                              (allocation.direction || plan.direction) ===
                              "entry";
                            return (
                              <div
                                key={`${allocation.actionNodeId || "legacy"}-${allocation.direction || plan.direction || "exit"}-${allocation.assetId}`}
                              >
                                <span
                                  className={`trade-action-label trade-action-${entry ? "entry" : "exit"}`}
                                >
                                  {entry ? "Buy" : "Sell"} {target.symbol}
                                </span>
                                <span>
                                  {number(
                                    quantity(
                                      allocation.saleAtomic,
                                      entry ? 6 : target.decimals,
                                    ),
                                    entry ? 6 : target.decimals,
                                  )}{" "}
                                  {entry
                                    ? `USDC to buy ${target.symbol}`
                                    : "units to sell"}
                                </span>
                              </div>
                            );
                          })}
                        </details>
                      )}
                      <div className="plan-actions">
                        {canEditPlan(plan, state.runs) ? (
                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={() => edit(plan)}
                          >
                            <Pencil size={16} />
                            Edit
                          </button>
                        ) : (
                          <Link
                            className="button secondary"
                            href={planEditHref("copy", plan.id)}
                          >
                            <Copy size={16} />
                            Edit copy
                          </Link>
                        )}
                        {plan.status === "draft" &&
                          (!vault ||
                            (group &&
                              ["awaiting_approval", "needs_attention"].includes(
                                group.status,
                              ))) && (
                            <button
                              onClick={() => activate(plan)}
                              disabled={busy}
                            >
                              <Play size={16} />
                              {plan.executionMode === "wallet"
                                ? group?.status === "awaiting_approval" ||
                                  group?.status === "needs_attention"
                                  ? "Review activation"
                                  : "Activate"
                                : "Activate demo plan"}
                            </button>
                          )}
                        {(vault
                          ? group?.status === "monitoring"
                          : plan.status === "active") && (
                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={() =>
                              vault && group
                                ? controlVault?.(group, "pause")
                                : void command({
                                    type: "pause",
                                    planId: plan.id,
                                  })
                            }
                          >
                            <Pause size={16} />
                            Pause
                          </button>
                        )}
                        {(vault
                          ? group &&
                            ["paused", "needs_attention"].includes(
                              group.status,
                            ) &&
                            !!plan.activatedAt
                          : plan.status === "paused") && (
                          <button
                            disabled={busy}
                            onClick={() =>
                              vault && group
                                ? controlVault?.(group, "resume")
                                : void command({
                                    type: "resume",
                                    planId: plan.id,
                                  })
                            }
                          >
                            <Play size={16} />
                            Resume
                          </button>
                        )}
                        {(vault
                          ? group &&
                            !["completed", "cancelled"].includes(group.status)
                          : [
                              "draft",
                              "active",
                              "paused",
                              "triggered",
                              "partial",
                              "failed",
                            ].includes(plan.status)) && (
                          <button
                            className="text-button danger-text"
                            disabled={busy}
                            onClick={() =>
                              vault && group
                                ? controlVault?.(group, "cancel")
                                : void command({
                                    type: "cancel",
                                    planId: plan.id,
                                  })
                            }
                          >
                            <X size={16} />
                            Cancel plan
                          </button>
                        )}
                        {plan.runId && !plan.flow && (
                          <Link className="text-button" href="/activity">
                            View result
                            <ArrowRight size={16} />
                          </Link>
                        )}
                        <RuleShareButton
                          template={
                            plan.flow
                              ? flowToRuleTemplate(plan.flow, state.assets)
                              : basket
                                ? {
                                    version: both ? 4 : 3,
                                    ...(both && entryBasket
                                      ? {
                                          entryBasket: {
                                            name: entryBasket.name,
                                            assetIds: entryBasket.assetIds,
                                          },
                                        }
                                      : {}),
                                    direction: plan.direction || "exit",
                                    ...(plan.direction === "entry" || both
                                      ? { budgetUsdc: plan.budgetUsdc }
                                      : {}),
                                    signalId: plan.signalId,
                                    operator: plan.operator,
                                    threshold: plan.threshold,
                                    sellBps: plan.sellBps,
                                    basket: {
                                      name: basket.name,
                                      assetIds: basket.assetIds,
                                    },
                                  }
                                : null
                          }
                        />
                      </div>
                      {(vault ||
                        BigInt(
                          preparation?.executionBudget?.depositedLamports ||
                            "0",
                        ) > 0n) && (
                        <ExecutionBudgetPanel
                          scopeType="graph"
                          scopeId={plan.id}
                          accountId={state.ownerId}
                          walletAddress={state.walletAddress}
                          refundReady={
                            ["completed", "cancelled"].includes(plan.status) ||
                            (!!group &&
                              ["completed", "cancelled"].includes(group.status))
                          }
                        />
                      )}
                    </div>
                  </RecordDetails>
                </section>
              );
            })}
        </div>
      )}
    </>
  );
}

export function ActivityView({
  state,
  command,
  busy,
  refresh,
  embedded = false,
  executionMode = "paper",
}: {
  state: AppState;
  command: (value: Command) => Promise<boolean>;
  busy: boolean;
  refresh: () => Promise<void>;
  embedded?: boolean;
  executionMode?: "paper" | "wallet";
}) {
  const scopedRuns = state.runs.filter(
    (run) => (run.executionMode || "paper") === executionMode,
  );
  const scopedActivity = state.activity.filter((event) => {
    const planId =
      event.planId || state.runs.find((run) => run.id === event.runId)?.planId;
    const plan = state.plans.find((plan) => plan.id === planId);
    return !!plan && (plan.executionMode || "paper") === executionMode;
  });
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const mode: ModeFilter = executionMode;
  useEffect(() => {
    const update = () => {
      if (!window.location.hash.startsWith("#run-")) return;
      setQuery("");
      setStatus("all");
    };
    update();
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const matchingRuns = scopedRuns.filter((run) => {
    const plan = state.plans.find((item) => item.id === run.planId);
    const text = plan?.flow
      ? flowRunHeading(plan, run.actionNodeId, state.assets)
      : plan
        ? ruleLabel(
            plan,
            state.baskets.find((item) => item.id === plan.basketId)?.name ||
              "saved basket",
            state.baskets.find((item) => item.id === plan.entryBasketId)?.name,
            state.assets,
          )
        : "Portfolio trade";
    return (
      (status === "all" || run.status === status) &&
      (run.executionMode || "paper") === mode &&
      `${text} ${run.trigger.reason} ${run.items.map((item) => state.assets.find((asset) => asset.id === item.assetId)?.symbol || item.assetId).join(" ")}`
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    );
  });
  const resetFilters = () => {
    setQuery("");
    setStatus("all");
  };
  return (
    <>
      <div className="page-title">
        <div>
          {embedded ? (
            <h2>Visual graph trades and approvals</h2>
          ) : (
            <h1>Activity</h1>
          )}
          <p>Follow each trigger, approval and trade result.</p>
        </div>
      </div>
      {!!scopedRuns.length && (
        <RecordFilters
          query={query}
          setQuery={setQuery}
          status={status}
          setStatus={setStatus}
          statuses={[...new Set(state.runs.map((run) => run.status))].sort()}
          count={matchingRuns.length}
          total={scopedRuns.length}
          noun="Runs"
        />
      )}
      {!!scopedRuns.length && !matchingRuns.length && (
        <NoRecordResults noun="runs" reset={resetFilters} />
      )}
      {!scopedRuns.length && !scopedActivity.length && (
        <section className="panel empty-state">
          <Clock size={32} />
          <h2>No rule activity yet</h2>
          <p>Activate a rule to follow its condition and trade results.</p>
          <Link
            href={`/rules?mode=${executionMode === "wallet" ? "live" : "demo"}`}
            className="button"
          >
            Build a rule
            <ArrowRight size={18} />
          </Link>
        </section>
      )}
      {state.runs.some((run) => run.executionMode !== "wallet") && (
        <p className="activity-demo-note">
          Demo results use recorded prices and exclude fees, slippage and
          network costs.
        </p>
      )}
      <div className="plan-list">
        {[...matchingRuns]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((run) => {
            const plan = state.plans.find((item) => item.id === run.planId);
            return (
              <section
                className="panel run-panel"
                key={run.id}
                id={`run-${run.id}`}
              >
                <RecordDetails
                  anchor={`run-${run.id}`}
                  initialOpen={
                    run.executionMode === "wallet" &&
                    run.items.some((item) =>
                      ["awaiting_approval", "outcome_unknown"].includes(
                        item.status,
                      ),
                    )
                  }
                >
                  <summary className="record-summary">
                    <div className="section-heading">
                      <div>
                        <h2>
                          {plan?.flow
                            ? flowRunHeading(
                                plan,
                                run.actionNodeId,
                                state.assets,
                              )
                            : plan
                              ? ruleLabel(
                                  plan,
                                  state.baskets.find(
                                    (basket) => basket.id === plan.basketId,
                                  )?.name || "saved basket",
                                  state.baskets.find(
                                    (basket) =>
                                      basket.id === plan.entryBasketId,
                                  )?.name,
                                )
                              : "Portfolio trade"}
                        </h2>
                        <p>
                          {time(run.createdAt)} ·{" "}
                          {run.executionMode === "wallet" ? "Live" : "Demo"} ·{" "}
                          {run.items.length}{" "}
                          {run.items.length === 1 ? "swap" : "swaps"}
                        </p>
                      </div>
                      <Status value={run.status} />
                    </div>
                    <span className="record-chevron">
                      <ChevronRight size={19} aria-hidden="true" />
                      <span className="sr-only">
                        Show trigger and trade results
                      </span>
                    </span>
                  </summary>
                  <div className="record-body">
                    <p className="trigger-evidence">
                      <strong>Why it triggered</strong>
                      {run.trigger.reason}
                      {run.trigger.observedPriceUsd && (
                        <span>
                          Trigger price{" "}
                          {money(run.trigger.observedPriceUsd, true)} at{" "}
                          {time(run.trigger.observedAt)}
                        </span>
                      )}
                    </p>
                    {run.executionMode === "wallet" ? (
                      <>
                        <LiveExecution
                          state={state}
                          run={run}
                          refresh={refresh}
                        />
                        <details className="allocation-details">
                          <summary className="plan-disclosure-summary">
                            <span>Trigger price source</span>
                            <ChevronRight size={16} aria-hidden="true" />
                          </summary>
                          <p>
                            {run.dataSource === "live"
                              ? "Live CoinGecko prices"
                              : run.dataSource === "replay"
                                ? "Earlier sample prices"
                                : "Price history unavailable"}
                          </p>
                        </details>
                      </>
                    ) : (
                      <>
                        <div className="table-scroll activity-results">
                          <table className="activity-results-table">
                            <thead>
                              <tr>
                                <th>Token</th>
                                <th>Input amount</th>
                                <th>Result</th>
                                <th className="numeric">Received</th>
                              </tr>
                            </thead>
                            <tbody>
                              {run.items.map((item) => {
                                const asset = state.assets.find(
                                  (target) => target.id === item.assetId,
                                )!;
                                const entry =
                                  (item.direction || run.direction) === "entry";
                                return (
                                  <tr key={item.id}>
                                    <td>
                                      <strong
                                        className={`trade-action-label trade-action-${entry ? "entry" : "exit"}`}
                                      >
                                        {entry ? "Buy" : "Sell"} {asset.symbol}
                                      </strong>
                                      <small>
                                        {item.attempts.length}{" "}
                                        {item.attempts.length === 1
                                          ? "attempt"
                                          : "attempts"}
                                      </small>
                                    </td>
                                    <td className="activity-input">
                                      <span
                                        className="activity-mobile-label"
                                        aria-hidden="true"
                                      >
                                        Input amount
                                      </span>
                                      {number(
                                        quantity(
                                          item.quantityAtomic,
                                          entry ? 6 : asset.decimals,
                                        ),
                                      )}{" "}
                                      {entry ? "USDC" : asset.symbol}
                                    </td>
                                    <td>
                                      <Status value={item.status} />
                                      {item.error && (
                                        <small className="danger-text">
                                          {item.error}
                                        </small>
                                      )}
                                    </td>
                                    <td className="numeric">
                                      <span
                                        className="activity-mobile-label"
                                        aria-hidden="true"
                                      >
                                        Received
                                      </span>
                                      {entry
                                        ? item.receivedAtomic
                                          ? `${number(quantity(item.receivedAtomic, asset.decimals), asset.decimals)} ${asset.symbol}`
                                          : "—"
                                        : item.proceedsUsdcAtomic
                                          ? `${number(quantity(item.proceedsUsdcAtomic, 6), 6)} USDC`
                                          : "—"}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        <details className="allocation-details pricing-evidence">
                          <summary className="plan-disclosure-summary">
                            <span>Prices and trade attempts</span>
                            <ChevronRight size={16} aria-hidden="true" />
                          </summary>
                          <p>
                            {run.dataSource === "live"
                              ? "Live CoinGecko prices"
                              : run.dataSource === "replay"
                                ? "Earlier sample prices"
                                : "Price history unavailable"}
                          </p>
                          {run.items.map((item) => {
                            const asset = state.assets.find(
                              (target) => target.id === item.assetId,
                            )!;
                            return (
                              <section
                                key={item.id}
                                className="attempt-evidence"
                              >
                                <h3
                                  className={`trade-action-label trade-action-${(item.direction || run.direction) === "entry" ? "entry" : "exit"}`}
                                >
                                  {(item.direction || run.direction) === "entry"
                                    ? "Buy"
                                    : "Sell"}{" "}
                                  {asset.symbol}
                                </h3>
                                {item.attempts.map((attempt, index) => (
                                  <p key={`${attempt.at}-${index}`}>
                                    <strong>
                                      Attempt {index + 1} · {attempt.outcome}
                                    </strong>
                                    <span>
                                      {attempt.dataSource === "live"
                                        ? "CoinGecko"
                                        : attempt.dataSource === "replay"
                                          ? "Sample prices"
                                          : "Price history unavailable"}{" "}
                                      · {time(attempt.at)}
                                    </span>
                                    {attempt.tokenPriceUsd && (
                                      <span>
                                        Token{" "}
                                        {money(attempt.tokenPriceUsd, true)} at{" "}
                                        {time(attempt.tokenObservedAt)} · USDC{" "}
                                        {money(
                                          attempt.usdcPriceUsd || "0",
                                          true,
                                        )}{" "}
                                        at {time(attempt.usdcObservedAt)}
                                      </span>
                                    )}
                                    {attempt.reason && (
                                      <span>{attempt.reason}</span>
                                    )}
                                  </p>
                                ))}
                              </section>
                            );
                          })}
                        </details>
                        <div className="run-footer">
                          {["partial", "failed"].includes(run.status) &&
                            !(
                              run.dataSource === "replay" &&
                              state.market.mode === "live"
                            ) && (
                              <button
                                className="secondary"
                                disabled={busy}
                                onClick={() =>
                                  void command({ type: "retry", runId: run.id })
                                }
                              >
                                <RotateCcw size={16} />
                                Retry failed items
                              </button>
                            )}
                        </div>
                      </>
                    )}
                  </div>
                </RecordDetails>
              </section>
            );
          })}
      </div>
      {!!scopedActivity.length && (
        <details className="event-section activity-timeline">
          <summary className="plan-disclosure-summary">
            <span>Events · {scopedActivity.length}</span>
            <ChevronRight size={16} aria-hidden="true" />
          </summary>
          <ol className="event-list">
            {[...scopedActivity]
              .sort((a, b) => b.at.localeCompare(a.at))
              .map((event) => (
                <li key={event.id}>
                  <span className="event-dot" />
                  <div>
                    <p>{event.message}</p>
                    <small>{time(event.at)}</small>
                  </div>
                </li>
              ))}
          </ol>
        </details>
      )}
    </>
  );
}

function flowRunHeading(
  plan: Plan,
  actionNodeId: string | undefined,
  assets: AppState["assets"],
) {
  const node = plan.flow?.nodes.find((item) => item.id === actionNodeId);
  if (node?.type === "buy" || node?.type === "sell")
    return `${node.type === "buy" ? "Buy" : "Sell"} ${node.assetIds.map((id) => getAsset(id, assets)?.symbol || "token").join(" + ")}`;
  return plan.flow ? flowRuleLabel(plan.flow, assets) : plan.name;
}
