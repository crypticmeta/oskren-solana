"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, Check, Circle, Trash2 } from "lucide-react";
import type { AppState, Plan } from "@/core/types";
import {
  canConnectFlow,
  evaluateFlow,
  flowGraphSchema,
  flowRuleLabel,
  validateFlowStructure,
  type FlowGraph,
  type FlowNode,
} from "@/core/flow";
import { positiveDecimalSchema } from "@/core/validation";
import type { Command } from "@/client/use-workspace";
import type { TokenSearchResult } from "@/client/token-search-types";
import { isPriceFresh, money } from "@/client/format";
import {
  canEditPlan,
  planEditIndexKey,
  planEditStorageKey,
  planRevision,
  planExecutionMode,
  parsePlanEditIntent,
  planToEditableFlow,
  type PlanEditKind,
} from "@/client/plan-edit";
import { parseFlowDraft } from "@/client/rule-draft";
import { flowValidationHint } from "@/client/flow-feedback";
import {
  findOpenFlowPosition,
  type FlowLayoutBlock,
} from "@/client/flow-layout";
import { decodeRuleTemplate, type RuleTemplate } from "@/client/rule-templates";
import {
  templateToFlowGraph,
  flowToRuleTemplate,
} from "@/client/flow-templates";
import { RuleShareButton } from "./rule-share-button";
import { Modal } from "./modal";
import { TokenPicker } from "./token-picker";
import { CanvasSkeleton } from "./workspace-skeleton";
import { InputGroupField } from "./ui/input-group-field";
import { SegmentedChoice } from "./ui/segmented-choice";
import type { BlockSummary } from "./visual-rule-canvas";
import "./visual-rule-builder.css";
import "./rule-sharing.css";
import "./trade-actions.css";
import "./ui/rule-controls.css";
import "./rule-builder-layout.css";

const VisualRuleCanvas = dynamic(() => import("./visual-rule-canvas"), {
  ssr: false,
  loading: () => <CanvasSkeleton />,
});
const names = {
  signal: "Signal",
  condition: "Price condition",
  and: "AND",
  or: "OR",
  not: "NOT",
  buy: "Buy",
  sell: "Sell",
};
function clearSharedLink() {
  const url = new URL(window.location.href);
  url.hash = "";
  window.history.replaceState(null, "", url);
  window.dispatchEvent(new Event("oskren:template-loaded"));
}
function readShared() {
  if (typeof window === "undefined") return null;
  return decodeRuleTemplate(
    new URLSearchParams(window.location.hash.slice(1)).get("rule"),
  );
}
function defaultFlow(state: AppState): FlowGraph {
  const vertical = typeof window !== "undefined" && window.innerWidth <= 760;
  const fresh = isPriceFresh(
    state.prices.bitcoin,
    state.market.maxObservationAgeSeconds,
  );
  return {
    version: 1,
    nodes: [
      {
        id: "signal-1",
        type: "signal",
        assetId: "bitcoin",
        position: { x: 0, y: vertical ? 0 : 60 },
      },
      {
        id: "condition-1",
        type: "condition",
        operator: "lte",
        threshold: fresh ? state.prices.bitcoin.priceUsd || "" : "",
        position: { x: vertical ? 0 : 292, y: vertical ? 172 : 60 },
      },
      {
        id: "sell-1",
        type: "sell",
        assetIds: state.baskets[0]?.assetIds || ["jupiter-exchange-solana"],
        sellBps: 5000,
        position: { x: vertical ? 0 : 584, y: vertical ? 344 : 60 },
      },
    ],
    edges: [
      { id: "signal-condition", source: "signal-1", target: "condition-1" },
      { id: "condition-sell", source: "condition-1", target: "sell-1" },
    ],
  };
}
function nodeInput(flow: FlowGraph, id: string) {
  const link = flow.edges.find((edge) => edge.target === id);
  return flow.nodes.find((node) => node.id === link?.source);
}
function currentSignal(flow: FlowGraph, node: FlowNode | null) {
  if (!node) return undefined;
  const input = node.type === "signal" ? node : nodeInput(flow, node.id);
  return input?.type === "signal" ? input : undefined;
}
function compactNames(ids: string[], state: AppState) {
  return ids
    .map((id) => state.assets.find((asset) => asset.id === id)?.symbol || id)
    .join(" + ");
}

interface BuilderProps {
  state: AppState;
  command: (
    value: Command,
    onSuccess?: (state: AppState) => void,
  ) => Promise<boolean>;
  busy: boolean;
  executionMode?: "paper" | "wallet";
  newBasket?: () => void;
}
export function RuleBuilder(props: BuilderProps) {
  return (
    <Suspense fallback={<CanvasSkeleton />}>
      <RuleBuilderRoute {...props} />
    </Suspense>
  );
}
function RuleBuilderRoute(props: BuilderProps) {
  const params = useSearchParams();
  const intent = parsePlanEditIntent(params);
  const router = useRouter();
  const [reloadVersion, setReloadVersion] = useState(0);
  if (!intent)
    return <RuleBuilderEditor key={`new:${props.state.ownerId}`} {...props} />;
  const plan =
    intent !== "invalid"
      ? props.state.plans.find((item) => item.id === intent.id)
      : undefined;
  let flow: FlowGraph | undefined;
  let failure = "This plan is no longer available in this workspace.";
  if (plan) {
    try {
      flow = planToEditableFlow(plan, props.state.baskets);
    } catch (error) {
      failure =
        error instanceof Error
          ? error.message
          : "This plan could not be opened.";
    }
  }
  if (intent === "invalid" || !plan || !flow)
    return (
      <section className="panel empty-state">
        <h1>Unable to open plan</h1>
        <p>{intent === "invalid" ? "This edit link is invalid." : failure}</p>
        <button onClick={() => router.push("/plans")}>Back to Plans</button>
      </section>
    );
  return (
    <RuleBuilderEditor
      key={`${props.state.ownerId}:${intent.kind}:${plan.id}:${reloadVersion}`}
      {...props}
      sourcePlan={plan}
      sourceFlow={flow}
      editKind={intent.kind}
      reloadLatest={() => setReloadVersion((version) => version + 1)}
    />
  );
}
function RuleBuilderEditor({
  state,
  command,
  busy,
  executionMode = "paper",
  newBasket,
  sourcePlan,
  sourceFlow,
  editKind,
  reloadLatest,
}: BuilderProps & {
  sourcePlan?: Plan;
  sourceFlow?: FlowGraph;
  editKind?: PlanEditKind;
  reloadLatest?: () => void;
}) {
  const router = useRouter();
  const [initial] = useState(() => {
    const indexKey =
      sourcePlan && editKind
        ? planEditIndexKey(state.ownerId, editKind, sourcePlan.id)
        : null;
    let revision = sourcePlan ? planRevision(sourcePlan) : 0;
    let stored: ReturnType<typeof parseFlowDraft> = null;
    let storageKey = `exit-engine:visual-rule:v1:${state.ownerId}`;
    try {
      if (sourcePlan && editKind && indexKey) {
        const previous = sessionStorage.getItem(indexKey);
        const recoveredRevision =
          previous !== null ? Number(previous) : revision;
        if (Number.isSafeInteger(recoveredRevision) && recoveredRevision >= 0) {
          const recovered = parseFlowDraft(
            sessionStorage.getItem(
              planEditStorageKey(
                state.ownerId,
                editKind,
                sourcePlan.id,
                recoveredRevision,
              ),
            ),
          );
          if (recovered) {
            revision = recoveredRevision;
            stored = recovered;
          }
        }
        storageKey = planEditStorageKey(
          state.ownerId,
          editKind,
          sourcePlan.id,
          revision,
        );
      } else
        stored = parseFlowDraft(
          sessionStorage.getItem(storageKey),
          state.baskets,
        );
    } catch {}
    const template = sourcePlan ? null : readShared();
    return {
      flow:
        stored?.flow ||
        sourceFlow ||
        (template ? templateToFlowGraph(template) : defaultFlow(state)),
      pending: stored && template ? template : null,
      shared: !stored && !!template,
      revision,
      storageKey,
      indexKey,
      executionMode: sourcePlan ? planExecutionMode(sourcePlan) : executionMode,
    };
  });
  const storageKey = initial.storageKey;
  const editorMode = sourcePlan ? initial.executionMode : executionMode;
  const stale =
    !!sourcePlan &&
    editKind === "edit" &&
    (planRevision(sourcePlan) !== initial.revision ||
      sourcePlan.status !== "draft" ||
      !canEditPlan(sourcePlan, state.runs));
  const clearDraft = () => {
    try {
      sessionStorage.removeItem(storageKey);
      if (
        initial.indexKey &&
        sessionStorage.getItem(initial.indexKey) === String(initial.revision)
      )
        sessionStorage.removeItem(initial.indexKey);
    } catch {}
  };
  const [flow, setFlow] = useState<FlowGraph>(initial.flow);
  const [pendingTemplate, setPendingTemplate] = useState<RuleTemplate | null>(
    initial.pending,
  );
  const [shared, setShared] = useState(initial.shared);
  const [selected, setSelected] = useState<string | null>(
    initial.flow.nodes.find((node) => node.type === "condition")?.id ||
      initial.flow.nodes[0]?.id ||
      null,
  );
  const [editing, setEditing] = useState<string | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const tokenSelectionGeneration = useRef(0);
  const [error, setError] = useState("");
  const [confirmReload, setConfirmReload] = useState(false);
  const [lastRemoved, setLastRemoved] = useState<FlowGraph | null>(null);
  const [testPrices, setTestPrices] = useState<Record<string, string>>({});
  const saved = useRef(false);
  useEffect(() => {
    if (initial.shared) clearSharedLink();
  }, [initial.shared]);
  // A shared/restored graph carries identities only. Rehydrate trusted public
  // catalog labels without creating a plan or accepting metadata from its link.
  const attemptedCatalog = useRef(new Set<string>());
  const [catalogFailure, setCatalogFailure] = useState<string[]>([]);
  const [catalogRetry, setCatalogRetry] = useState(0);
  const catalogMounted = useRef(true);
  useEffect(() => {
    catalogMounted.current = true;
    return () => {
      catalogMounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (busy) return;
    const missing = [
      ...new Set(
        flow.nodes.flatMap((node) =>
          node.type === "signal"
            ? [node.assetId]
            : node.type === "buy" || node.type === "sell"
              ? node.assetIds
              : [],
        ),
      ),
    ].filter(
      (id) =>
        id.startsWith("solana:") &&
        !state.assets.some((asset) => asset.id === id) &&
        !attemptedCatalog.current.has(id),
    );
    if (!missing.length) return;
    for (const id of missing) attemptedCatalog.current.add(id);
    let unresolved = missing;
    void command({ type: "loadTokens", assetIds: missing }, (next) => {
      unresolved = missing.filter(
        (id) => !next.assets.some((asset) => asset.id === id),
      );
    }).then((ok) => {
      if (catalogMounted.current && (!ok || unresolved.length))
        setCatalogFailure(ok ? unresolved : missing);
    });
  }, [flow.nodes, state.assets, busy, command, catalogRetry]);
  const autoPriced = useRef(false);
  useEffect(() => {
    if (saved.current) return;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ version: 2, flow }));
      if (initial.indexKey)
        sessionStorage.setItem(initial.indexKey, String(initial.revision));
    } catch {}
  }, [flow, storageKey]);
  useEffect(() => {
    if (sourcePlan || autoPriced.current) return;
    const fresh = isPriceFresh(
      state.prices.bitcoin,
      state.market.maxObservationAgeSeconds,
    );
    if (!fresh || !state.prices.bitcoin.priceUsd) return;
    autoPriced.current = true;
    setFlow((current) => ({
      ...current,
      nodes: current.nodes.map((node) =>
        node.type === "condition" &&
        !node.threshold &&
        currentSignal(current, node)?.assetId === "bitcoin"
          ? { ...node, threshold: state.prices.bitcoin.priceUsd! }
          : node,
      ),
    }));
  }, [state.prices, state.market.maxObservationAgeSeconds]);
  useEffect(() => {
    if (sourcePlan) return;
    const receive = () => {
      const template = readShared();
      if (template) setPendingTemplate(template);
      else if (window.location.hash)
        setError("This rule link is invalid. Your draft is unchanged.");
    };
    window.addEventListener("hashchange", receive);
    return () => window.removeEventListener("hashchange", receive);
  }, []);
  const updateFlow = useCallback((next: FlowGraph) => {
    setFlow(next);
    setError("");
  }, []);
  const editNode = useCallback((id: string) => {
    setSelected(id);
    setEditing(id);
  }, []);
  const node = flow.nodes.find((item) => item.id === editing) || null;
  const signal = currentSignal(flow, node);
  const observation = signal ? state.prices[signal.assetId] : undefined;
  const fresh =
    !!observation &&
    isPriceFresh(observation, state.market.maxObservationAgeSeconds);
  const validation = useMemo(
    () => validateFlowStructure(flow.nodes, flow.edges),
    [flow],
  );
  const validationHint = flowValidationHint(validation.reason, flow.nodes);
  const shareTemplate = useMemo(
    () => flowToRuleTemplate(flow, state.assets),
    [flow, state.assets],
  );
  const walletBalances =
    state.walletAddress &&
    state.walletImport?.status === "ready" &&
    state.walletImport.address === state.walletAddress &&
    state.portfolio?.source === "wallet" &&
    state.portfolio.walletAddress === state.walletAddress &&
    !state.portfolio.paperModified
      ? state.portfolio.balances
      : undefined;
  const summaries = useMemo<Record<string, BlockSummary>>(
    () =>
      Object.fromEntries(
        flow.nodes.map((item) => {
          const asset =
            item.type === "signal"
              ? state.assets.find((asset) => asset.id === item.assetId)
              : item.type === "buy" || item.type === "sell"
                ? item.assetIds.length === 1
                  ? state.assets.find((asset) => asset.id === item.assetIds[0])
                  : undefined
                : undefined;
          const inputs = flow.edges.filter(
            (edge) => edge.target === item.id,
          ).length;
          const source = currentSignal(flow, item);
          const symbol = source
            ? state.assets.find((asset) => asset.id === source.assetId)?.symbol
            : "Price";
          const value =
            item.type === "signal"
              ? asset?.name || "Choose a token"
              : item.type === "condition"
                ? `${symbol || "Price"} ${item.operator === "lte" ? "≤" : "≥"} ${positiveDecimalSchema.safeParse(item.threshold).success ? money(item.threshold, true) : "Set price"}`
                : item.type === "buy" || item.type === "sell"
                  ? `${item.type === "sell" ? `${item.sellBps / 100}% of ` : ""}${compactNames(item.assetIds, state) || "Choose a token"}`
                  : item.type === "and"
                    ? "All conditions"
                    : item.type === "or"
                      ? "Any condition"
                      : "Invert condition";
          const detail =
            item.type === "signal"
              ? asset?.symbol
              : item.type === "buy"
                ? `${item.budgetUsdc || "Set budget"} USDC${inputs ? "" : " · Connect a condition"}`
                : item.type === "sell"
                  ? `Receive USDC${inputs ? "" : " · Connect a condition"}`
                  : item.type === "condition"
                    ? !source
                      ? "Connect a Signal"
                      : ""
                    : `${inputs} ${inputs === 1 ? "input" : "inputs"}`;
          return [
            item.id,
            {
              title: names[item.type],
              value,
              detail,
              symbol: asset?.symbol,
              imageUrl: asset?.imageUrl,
            },
          ];
        }),
      ),
    [flow, state.assets],
  );
  function patchNode(id: string, patch: Record<string, unknown>) {
    setFlow((current) => ({
      ...current,
      nodes: current.nodes.map((item) =>
        item.id === id ? ({ ...item, ...patch } as FlowNode) : item,
      ),
    }));
    setError("");
  }
  async function selectToken(
    assetId: string,
    token?: TokenSearchResult,
    context?: { signal: AbortSignal },
  ) {
    const target = node;
    if (!target) return;
    const generation = ++tokenSelectionGeneration.current;
    let selectedState = state;
    if (!state.assets.some((asset) => asset.id === assetId)) {
      if (
        !token?.mint ||
        !(await command({ type: "registerToken", mint: token.mint }, (next) => {
          selectedState = next;
        }))
      )
        throw new Error("Token registration failed");
    }
    if (
      context?.signal.aborted ||
      generation !== tokenSelectionGeneration.current ||
      editingRef.current !== target.id
    )
      return;
    const resolved = selectedState.assets.find((asset) => asset.id === assetId);
    if (
      !resolved ||
      ((target.type === "buy" || target.type === "sell") && !resolved.canSell)
    )
      throw new Error("This token is available as a signal only.");
    if (target.type === "signal")
      selectSignal(assetId, target.id, selectedState);
    else if (target.type === "buy" || target.type === "sell")
      patchNode(target.id, { assetIds: [assetId] });
  }
  function selectSignal(
    assetId: string,
    targetId = node?.id,
    selectedState = state,
  ) {
    if (!node || node.type !== "signal") return;
    setFlow((current) => ({
      ...current,
      nodes: current.nodes.map((item) =>
        item.id === targetId
          ? ({ ...item, assetId } as FlowNode)
          : item.type === "condition" &&
              current.edges.some(
                (edge) => edge.source === targetId && edge.target === item.id,
              )
            ? {
                ...item,
                threshold: isPriceFresh(
                  selectedState.prices[assetId],
                  selectedState.market.maxObservationAgeSeconds,
                )
                  ? selectedState.prices[assetId].priceUsd || ""
                  : "",
              }
            : item,
      ),
    }));
  }
  function connectInput(target: string, source: string, append = false) {
    const edges = append
      ? flow.edges
      : flow.edges.filter((edge) => edge.target !== target);
    if (!source) {
      updateFlow({ ...flow, edges });
      return;
    }
    if (!canConnectFlow(source, target, flow.nodes, edges)) {
      setError("This connection would create an invalid flow.");
      return;
    }
    const sourceNode = flow.nodes.find((item) => item.id === source);
    updateFlow({
      ...flow,
      nodes: flow.nodes.map((item) =>
        item.id === target &&
        item.type === "condition" &&
        !item.threshold &&
        sourceNode?.type === "signal" &&
        isPriceFresh(
          state.prices[sourceNode.assetId],
          state.market.maxObservationAgeSeconds,
        )
          ? {
              ...item,
              threshold: state.prices[sourceNode.assetId].priceUsd || "",
            }
          : item,
      ),
      edges: [...edges, { id: crypto.randomUUID(), source, target }],
    });
  }
  const addNode = useCallback(
    (
      kind: FlowNode["type"],
      position?: { x: number; y: number },
      layout?: readonly FlowLayoutBlock[],
    ) => {
      const id = `${kind}-${crypto.randomUUID()}`;
      const prior = flow.nodes.find((item) => item.id === selected);
      const preferred = position || {
        x:
          (prior?.position?.x || 0) +
          (typeof window !== "undefined" && window.innerWidth <= 760 ? 0 : 292),
        y:
          (prior?.position?.y || 0) +
          (typeof window !== "undefined" && window.innerWidth <= 760
            ? 172
            : flow.nodes.filter((item) => item.type === kind).length * 32),
      };
      const occupied = flow.nodes.map((item) => {
        const measured = layout?.find((block) => block.id === item.id);
        return measured ? { ...item, ...measured } : item;
      });
      const point = findOpenFlowPosition(occupied, preferred);
      if (!point) {
        setError("Choose a different place for this block.");
        return;
      }
      const template =
        kind === "signal"
          ? { assetId: "bitcoin" }
          : kind === "condition"
            ? {
                operator: "lte",
                threshold:
                  prior?.type === "signal" &&
                  isPriceFresh(
                    state.prices[prior.assetId],
                    state.market.maxObservationAgeSeconds,
                  )
                    ? state.prices[prior.assetId].priceUsd || ""
                    : "",
              }
            : kind === "buy"
              ? { assetIds: ["bonk"], budgetUsdc: "100" }
              : kind === "sell"
                ? { assetIds: ["jupiter-exchange-solana"], sellBps: 5000 }
                : {};
      const next = { id, type: kind, position: point, ...template } as FlowNode;
      const nodes = [...flow.nodes, next];
      const edges = [...flow.edges];
      if (prior && canConnectFlow(prior.id, id, nodes, edges))
        edges.push({ id: crypto.randomUUID(), source: prior.id, target: id });
      updateFlow({ ...flow, nodes, edges });
      setSelected(id);
      setEditing(id);
    },
    [
      flow,
      selected,
      state.prices,
      state.market.maxObservationAgeSeconds,
      updateFlow,
    ],
  );
  const removeNodes = useCallback(
    (ids: string[]) => {
      setLastRemoved(flow);
      updateFlow({
        ...flow,
        nodes: flow.nodes.filter((item) => !ids.includes(item.id)),
        edges: flow.edges.filter(
          (edge) => !ids.includes(edge.source) && !ids.includes(edge.target),
        ),
      });
      setEditing(null);
      setSelected(null);
    },
    [flow, updateFlow],
  );
  async function save() {
    if (stale || busy) return;
    const parsed = flowGraphSchema.safeParse(flow);
    if (!parsed.success) {
      setError(
        validationHint ||
          "Complete the connections and settings before saving.",
      );
      return;
    }
    setError("");
    if (
      await command(
        sourcePlan && editKind === "edit"
          ? {
              type: "updateFlowPlan",
              planId: sourcePlan.id,
              expectedRevision: initial.revision,
              flow: parsed.data,
            }
          : {
              type: "createFlowPlan",
              flow: parsed.data,
              executionMode: editorMode,
            },
      )
    ) {
      saved.current = true;
      clearDraft();
      router.push("/plans");
    }
  }
  const preview = useMemo<ReturnType<typeof evaluateFlow>>(() => {
    if (!validation.valid) return { actions: {}, nodes: {} };
    const now = new Date().toISOString();
    const prices = { ...state.prices };
    for (const [id, value] of Object.entries(testPrices))
      prices[id] = {
        assetId: id,
        priceUsd: value,
        observedAt: now,
        fetchedAt: now,
        source: "replay",
      };
    return evaluateFlow(
      flow,
      prices,
      Date.now(),
      state.market.maxObservationAgeSeconds,
    );
  }, [
    flow,
    state.prices,
    state.market.maxObservationAgeSeconds,
    testPrices,
    validation.valid,
  ]);
  const candidates = node
    ? flow.nodes.filter(
        (item) =>
          item.id !== node.id &&
          canConnectFlow(
            item.id,
            node.id,
            flow.nodes,
            flow.edges.filter((edge) => edge.target !== node.id),
          ),
      )
    : [];
  const inputId = node
    ? flow.edges.find((edge) => edge.target === node.id)?.source || ""
    : "";
  const signals = flow.nodes.filter(
    (item): item is Extract<FlowNode, { type: "signal" }> =>
      item.type === "signal",
  );
  return (
    <div className="rule-playground">
      <div className="page-title visual-builder-title">
        <h1>Rule builder</h1>
        <div className="builder-header-actions">
          <button
            type="button"
            aria-label={
              sourcePlan && editKind === "edit"
                ? "Save changes"
                : editorMode === "wallet"
                  ? "Save Live draft"
                  : "Save Demo draft"
            }
            disabled={busy || stale}
            onClick={() => void save()}
          >
            {busy
              ? "Saving…"
              : sourcePlan && editKind === "edit"
                ? "Save changes"
                : "Save draft"}
          </button>
          {sourcePlan && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                saved.current = true;
                clearDraft();
                router.push("/plans");
              }}
            >
              Cancel
            </button>
          )}
          <RuleShareButton template={shareTemplate} disabled={busy} iconOnly />
        </div>
      </div>
      {sourcePlan && (
        <div className="plan-edit-banner" role="status">
          <strong>
            {editKind === "copy" ? "Editing a copy" : "Editing plan"} ·{" "}
            {editorMode === "wallet" ? "Live" : "Demo"}
          </strong>
          <span>
            {stale
              ? "This plan changed or started elsewhere. Your edits are kept in this browser. Cancel discards them."
              : editKind === "copy"
                ? "Saving creates a new draft. The original plan stays unchanged."
                : "Changes stay a draft until you activate the plan again."}
          </span>
          {stale &&
            sourcePlan.status === "draft" &&
            canEditPlan(sourcePlan, state.runs) && (
              <button
                className="secondary"
                onClick={() => setConfirmReload(true)}
              >
                Load latest
              </button>
            )}
          {stale && (
            <button className="secondary" onClick={() => router.push("/plans")}>
              Back to Plans
            </button>
          )}
        </div>
      )}
      {confirmReload && (
        <Modal
          title="Replace your unsaved edits?"
          onClose={() => setConfirmReload(false)}
        >
          <p>The latest saved version will replace this canvas.</p>
          <div className="inline-actions">
            <button
              onClick={() => {
                saved.current = true;
                clearDraft();
                reloadLatest?.();
              }}
            >
              Load latest
            </button>
            <button
              className="secondary"
              onClick={() => setConfirmReload(false)}
            >
              Keep editing
            </button>
          </div>
        </Modal>
      )}
      {pendingTemplate && (
        <section
          className="shared-template-banner"
          aria-label="Review incoming rule template"
        >
          <div>
            <strong>Load shared settings?</strong>
            <p>This replaces your current canvas. Nothing is activated.</p>
          </div>
          <div className="shared-template-actions">
            <button
              type="button"
              onClick={() => {
                updateFlow(templateToFlowGraph(pendingTemplate));
                setPendingTemplate(null);
                setShared(true);
                clearSharedLink();
              }}
            >
              Load settings
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setPendingTemplate(null);
                clearSharedLink();
              }}
            >
              Keep my draft
            </button>
          </div>
        </section>
      )}
      <VisualRuleCanvas
        flow={flow}
        summaries={summaries}
        selected={selected}
        onSelect={setSelected}
        onEdit={editNode}
        onChange={updateFlow}
        onAdd={addNode}
        onRemove={removeNodes}
        onUndo={() => {
          if (lastRemoved) {
            updateFlow(lastRemoved);
            setLastRemoved(null);
          }
        }}
        canUndo={!!lastRemoved}
      />
      {catalogFailure.some(
        (id) => !state.assets.some((asset) => asset.id === id),
      ) && (
        <p className="field-error builder-error" role="status">
          Some token details couldn’t load.{" "}
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => {
              for (const id of catalogFailure)
                attemptedCatalog.current.delete(id);
              setCatalogFailure([]);
              setCatalogRetry((attempt) => attempt + 1);
            }}
          >
            Retry token details
          </button>
        </p>
      )}
      {error && (
        <p className="field-error builder-error" role="alert">
          {error}
        </p>
      )}
      <p className="builder-data-context">
        {shared ? "Shared draft · Not activated · " : ""}
        {editorMode === "wallet"
          ? "Live · Wallet approval for each swap"
          : state.portfolio?.source === "replay"
            ? "Sample holdings · Simulated trades"
            : "Wallet snapshot · Simulated trades"}
        {state.market.mode === "live" ? " · Live prices" : " · Sample prices"}
      </p>
      <div className="rule-summary-row">
        <p className="flow-rule-summary" aria-label="Rule summary">
          {flowRuleLabel(flow, state.assets)}
        </p>
      </div>
      {!validation.valid && <p className="flow-draft-hint">{validationHint}</p>}
      <details className="rule-test-disclosure">
        <summary>
          Test conditions
          <ChevronDown size={17} aria-hidden="true" />
        </summary>
        <section className="flow-test-panel" aria-label="Flow preview">
          {Array.from(new Set(signals.map((item) => item.assetId))).map(
            (id) => (
              <InputGroupField
                key={id}
                label={`${state.assets.find((asset) => asset.id === id)?.symbol || id} test price`}
                inputMode="decimal"
                value={testPrices[id] ?? state.prices[id]?.priceUsd ?? ""}
                onChange={(event) =>
                  setTestPrices((current) => ({
                    ...current,
                    [id]: event.target.value,
                  }))
                }
              />
            ),
          )}
          <div className="flow-test-results" role="status">
            {flow.nodes
              .filter((item) => item.type === "buy" || item.type === "sell")
              .map((item) => (
                <p key={item.id}>
                  {preview.actions[item.id]?.outcome === "true" ? (
                    <Check size={16} aria-hidden="true" />
                  ) : (
                    <Circle size={15} aria-hidden="true" />
                  )}
                  <span>
                    {names[item.type]} {summaries[item.id]?.value}:{" "}
                    {preview.actions[item.id]?.outcome === "true"
                      ? "would trigger"
                      : preview.actions[item.id]?.outcome === "false"
                        ? "condition not met"
                        : "waiting for valid data"}
                  </span>
                </p>
              ))}
          </div>
          <p className="test-scope">Preview only. No trade is placed.</p>
        </section>
      </details>
      {node && (
        <Modal
          title={names[node.type]}
          className="rule-settings-modal"
          fallbackFocusSelector=".add-block-trigger"
          focusHeading
          focusKey={node.id}
          onClose={() => setEditing(null)}
        >
          <div className="block-inspector flow-block-form">
            {node.type !== "signal" && !["and", "or"].includes(node.type) && (
              <div className="flow-input-field">
                <label htmlFor="flow-input">
                  {node.type === "condition" ? "Signal" : "Condition"}
                </label>
                <select
                  id="flow-input"
                  value={inputId}
                  onChange={(event) =>
                    connectInput(node.id, event.target.value)
                  }
                >
                  <option value="">Choose a connection</option>
                  {candidates.map((item) => (
                    <option key={item.id} value={item.id}>
                      {summaries[item.id]?.value} · {names[item.type]}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {node.type === "signal" && (
              <TokenPicker
                key={node.id}
                label="Token"
                value={node.assetId}
                purpose="signal"
                assets={state.assets}
                prices={state.prices}
                walletBalances={walletBalances}
                onChange={selectToken}
              />
            )}
            {node.type === "condition" && (
              <>
                <SegmentedChoice
                  label="Price"
                  value={node.operator}
                  options={[
                    { value: "lte" as const, label: "At or below (≤)" },
                    { value: "gte" as const, label: "At or above (≥)" },
                  ]}
                  onChange={(operator) => patchNode(node.id, { operator })}
                />
                <InputGroupField
                  label="Threshold in USD"
                  id="threshold"
                  inputMode="decimal"
                  value={node.threshold}
                  maxLength={80}
                  onChange={(event) =>
                    patchNode(node.id, { threshold: event.target.value })
                  }
                />
                <button
                  type="button"
                  className="text-button"
                  disabled={!fresh}
                  onClick={() =>
                    observation?.priceUsd &&
                    patchNode(node.id, { threshold: observation.priceUsd })
                  }
                >
                  Use current price{" "}
                  {fresh && observation?.priceUsd
                    ? money(observation.priceUsd, true)
                    : ""}
                </button>
                {!fresh && (
                  <p className="inspector-helper">
                    {signal
                      ? "A fresh price is unavailable."
                      : "Connect a Signal to choose its price."}
                  </p>
                )}
              </>
            )}
            {(node.type === "and" || node.type === "or") && (
              <fieldset className="flow-input-list">
                <legend>
                  {node.type === "and"
                    ? "All of these conditions"
                    : "Any of these conditions"}
                </legend>
                {candidates.map((item) => {
                  const checked = flow.edges.some(
                    (edge) =>
                      edge.source === item.id && edge.target === node.id,
                  );
                  return (
                    <label key={item.id}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          checked
                            ? updateFlow({
                                ...flow,
                                edges: flow.edges.filter(
                                  (edge) =>
                                    !(
                                      edge.source === item.id &&
                                      edge.target === node.id
                                    ),
                                ),
                              })
                            : connectInput(node.id, item.id, true)
                        }
                      />
                      <span>
                        {summaries[item.id]?.value}
                        <small>{names[item.type]}</small>
                      </span>
                    </label>
                  );
                })}
                {!candidates.length && (
                  <p className="inspector-helper">
                    Add conditions to connect here.
                  </p>
                )}
                <p className="inspector-helper">Connect at least two inputs.</p>
              </fieldset>
            )}
            {node.type === "not" && (
              <p className="inspector-helper">
                True becomes false; false becomes true. Missing data stays
                unknown.
              </p>
            )}
            {(node.type === "buy" || node.type === "sell") && (
              <>
                {node.assetIds.length > 1 && (
                  <p className="flow-selected-basket">
                    {compactNames(node.assetIds, state)}
                  </p>
                )}
                <TokenPicker
                  key={node.id}
                  label={node.type === "buy" ? "Buy token" : "Sell token"}
                  value={node.assetIds.length === 1 ? node.assetIds[0] : ""}
                  purpose={node.type}
                  assets={state.assets}
                  prices={state.prices}
                  walletBalances={walletBalances}
                  onChange={selectToken}
                />
                {!!state.baskets.length && (
                  <details className="flow-basket-picker">
                    <summary>
                      Choose a basket
                      <ChevronDown size={15} aria-hidden="true" />
                    </summary>
                    <div>
                      {state.baskets.map((basket) => (
                        <button
                          type="button"
                          className="secondary"
                          key={basket.id}
                          aria-pressed={
                            basket.assetIds.length === node.assetIds.length &&
                            basket.assetIds.every((id) =>
                              node.assetIds.includes(id),
                            )
                          }
                          onClick={() =>
                            patchNode(node.id, {
                              assetIds: [...basket.assetIds],
                            })
                          }
                        >
                          {basket.name}
                          <small>{compactNames(basket.assetIds, state)}</small>
                        </button>
                      ))}
                      {newBasket && (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => {
                            setEditing(null);
                            newBasket();
                          }}
                        >
                          Create a basket
                        </button>
                      )}
                    </div>
                  </details>
                )}
                {node.type === "buy" ? (
                  <>
                    <InputGroupField
                      label="USDC budget"
                      prefix="USDC"
                      inputMode="decimal"
                      value={node.budgetUsdc}
                      maxLength={80}
                      onChange={(event) =>
                        patchNode(node.id, { budgetUsdc: event.target.value })
                      }
                    />
                    <p className="inspector-helper">
                      {node.assetIds.length > 1
                        ? "Split equally across selected tokens. "
                        : ""}
                      Uses existing USDC, not Sell proceeds.
                    </p>
                  </>
                ) : (
                  <>
                    <SegmentedChoice
                      label="Sell allocation"
                      value={node.sellBps}
                      options={[
                        { value: 2500 as const, label: "25%" },
                        { value: 5000 as const, label: "50%" },
                        { value: 10000 as const, label: "100%" },
                      ]}
                      onChange={(sellBps) => patchNode(node.id, { sellBps })}
                    />
                    <p className="inspector-helper">
                      Of each token’s balance at activation. Receive USDC.
                    </p>
                  </>
                )}
              </>
            )}
          </div>
          <div className="flow-modal-actions">
            <button
              type="button"
              className="text-button danger-text"
              onClick={() => removeNodes([node.id])}
            >
              <Trash2 size={16} aria-hidden="true" />
              Remove block
            </button>
            <button
              type="button"
              className="rule-settings-done"
              onClick={() => setEditing(null)}
            >
              Done
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
