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
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, ChevronDown, Cloud, LoaderCircle, Trash2 } from "lucide-react";
import type { AppState, Plan } from "@/core/types";
import {
  canConnectFlow,
  flowGraphSchema,
  flowRuleLabel,
  validateFlowStructure,
  type FlowGraph,
  type FlowNode,
} from "@/core/flow";
import { entryBudgetSchema, positiveDecimalSchema } from "@/core/validation";
import { availableTradeBalances } from "@/client/trade-balances";
import { exactPrice } from "@/core/money";
import { INTRO_EXAMPLE } from "@/core/intro-example";
import type { Command } from "@/client/use-workspace";
import type { TokenSearchResult } from "@/client/token-search-types";
import { editablePrice, isPriceFresh, money } from "@/client/format";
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
import { flowFingerprint } from "@/client/flow-fingerprint";
import {
  useFlowAutosave,
  type FlowSavePointer,
} from "@/client/use-flow-autosave";
import { ConditionPreview } from "./condition-preview";
import { track } from "@/client/analytics";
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
function defaultFlow(): FlowGraph {
  const vertical = typeof window !== "undefined" && window.innerWidth <= 760;
  const flow = templateToFlowGraph({
    ...INTRO_EXAMPLE,
    version: 3,
    direction: "entry",
    budgetUsdc: "10",
    basket: INTRO_EXAMPLE.entryBasket,
  });
  if (!vertical) return flow;
  return {
    ...flow,
    nodes: flow.nodes.map((node, index) => ({
      ...node,
      position: { x: 0, y: index * 172 },
    })),
  };
}
function blockValueError(node: FlowNode | null) {
  if (!node || (node.type !== "condition" && node.type !== "buy")) return null;
  const price = node.type === "condition";
  const value = price ? node.threshold : node.budgetUsdc;
  const result = (price ? positiveDecimalSchema : entryBudgetSchema).safeParse(
    value,
  );
  if (result.success) return null;
  return {
    inputId: price ? "threshold" : "buy-budget",
    message: !value.trim()
      ? price
        ? "Enter a trigger price greater than zero."
        : "Enter a USDC budget greater than zero."
      : result.error.issues[0]?.message || "Enter a positive decimal number.",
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
  activate?: (plan: Plan) => void;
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
    return (
      <RuleBuilderEditor
        key={`new:${props.state.ownerId}:${props.executionMode}:${params.get("new") || ""}`}
        {...props}
      />
    );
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
  executionMode = "wallet",
  newBasket,
  sourcePlan,
  sourceFlow,
  editKind,
  reloadLatest,
  activate,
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
    let storageKey = `exit-engine:visual-rule:v2:${state.ownerId}:${executionMode}`;
    try {
      if (sourcePlan && editKind && indexKey) {
        const previous = localStorage.getItem(indexKey);
        const recoveredRevision =
          previous !== null ? Number(previous) : revision;
        if (Number.isSafeInteger(recoveredRevision) && recoveredRevision >= 0) {
          const recovered = parseFlowDraft(
            localStorage.getItem(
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
          localStorage.getItem(storageKey),
          state.baskets,
        );
    } catch {}
    const template = sourcePlan ? null : readShared();
    let draftId = crypto.randomUUID();
    let pointer: FlowSavePointer | undefined;
    let previousActive = false;
    try {
      const metadata = JSON.parse(
        localStorage.getItem(`${storageKey}:sync`) || "null",
      );
      if (metadata && /^[0-9a-f-]{36}$/i.test(metadata.draftId)) {
        draftId = metadata.draftId;
        const remote = state.plans.find(
          (plan) => plan.id === (metadata.pointer?.id || draftId),
        );
        if (!remote && metadata.pointer?.id && !sourcePlan) {
          // Device recovery must not silently recreate a removed saved plan.
          stored = null;
          draftId = crypto.randomUUID();
        }
        if (remote && remote.status !== "draft" && !sourcePlan) {
          draftId = crypto.randomUUID();
          previousActive = true;
        }
        if (
          remote &&
          remote.status === "draft" &&
          remote.executionMode ===
            (sourcePlan ? planExecutionMode(sourcePlan) : executionMode)
        ) {
          pointer = {
            id: remote.id,
            revision:
              stored &&
              remote.flow &&
              flowFingerprint(stored.flow) === flowFingerprint(remote.flow)
                ? planRevision(remote)
                : (metadata.pointer?.revision ?? planRevision(remote)),
          };
        }
      }
    } catch {}
    if (sourcePlan && editKind === "edit" && pointer?.id !== sourcePlan.id)
      pointer = { id: sourcePlan.id, revision };
    const remoteFlow = pointer
      ? state.plans.find((plan) => plan.id === pointer.id)?.flow
      : undefined;
    return {
      draftId,
      previousActive,
      pointer,
      remoteFlow,
      restored: !!stored,
      flow:
        stored?.flow ||
        sourceFlow ||
        (template ? templateToFlowGraph(template) : defaultFlow()),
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
  const clearDraft = () => {
    try {
      localStorage.removeItem(storageKey);
      localStorage.removeItem(`${storageKey}:sync`);
      if (
        initial.indexKey &&
        localStorage.getItem(initial.indexKey) === String(initial.revision)
      )
        localStorage.removeItem(initial.indexKey);
    } catch {}
  };
  const [flow, setFlow] = useState<FlowGraph>(initial.flow);
  const [localSaveFailed, setLocalSaveFailed] = useState(false);
  const [dirty, setDirty] = useState(initial.restored);
  const initialFingerprint = useRef(flowFingerprint(initial.flow));
  const lastEditEvent = useRef(0);
  useEffect(() => {
    if (
      flowFingerprint(flow) === initialFingerprint.current ||
      Date.now() - lastEditEvent.current < 2000
    )
      return;
    lastEditEvent.current = Date.now();
    track("editor_changed", {
      editor: "visual",
      mode: editorMode === "wallet" ? "live" : "demo",
      node_count: flow.nodes.length,
      condition_count: flow.nodes.filter((node) => node.type === "condition")
        .length,
    });
  }, [flow, editorMode]);
  const acknowledged = useRef<FlowSavePointer | undefined>(initial.pointer);
  const acknowledgedPlan = useRef<Plan | null>(
    state.plans.find((plan) => plan.id === initial.pointer?.id) || null,
  );
  const autosaveWorking = useRef(false);
  const externalBusy = busy && !autosaveWorking.current;
  const autosaveCommand = useCallback(
    async (value: Command, onSuccess?: (next: AppState) => void) => {
      autosaveWorking.current = true;
      try {
        return await command(value, onSuccess);
      } finally {
        autosaveWorking.current = false;
      }
    },
    [command],
  );
  const remotePlan = state.plans.find(
    (plan) => plan.id === acknowledged.current?.id,
  );
  const stale =
    !!acknowledged.current &&
    !!remotePlan &&
    (planRevision(remotePlan) !== acknowledged.current.revision ||
      remotePlan.status !== "draft" ||
      !canEditPlan(remotePlan, state.runs));
  const validForSave = flowGraphSchema.safeParse(flow).success;
  const autosave = useFlowAutosave({
    flow,
    executionMode: editorMode,
    enabled: validForSave && !stale && !externalBusy,
    dirty,
    draftId: initial.draftId,
    initialPlan: initial.pointer,
    initialSavedFlow: initial.remoteFlow,
    command: autosaveCommand,
    onSaved: (pointer, snapshot, plan) => {
      acknowledged.current = pointer;
      acknowledgedPlan.current = plan;
      try {
        localStorage.setItem(
          `${storageKey}:sync`,
          JSON.stringify({ draftId: initial.draftId, pointer }),
        );
      } catch {}
      track("rule_saved", {
        editor: "visual",
        mode: editorMode === "wallet" ? "live" : "demo",
        node_count: snapshot.nodes.length,
      });
    },
  });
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
  const [checkedField, setCheckedField] = useState<string | null>(null);
  const [savePending, setSavePending] = useState(false);
  const [saveDelayed, setSaveDelayed] = useState(false);
  const saveInFlight = useRef(false);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const tokenSelectionGeneration = useRef(0);
  const [error, setError] = useState("");
  const [confirmReload, setConfirmReload] = useState(false);
  const [lastRemoved, setLastRemoved] = useState<FlowGraph | null>(null);
  const saved = useRef(false);
  useEffect(() => {
    const activated = (event: Event) => {
      if (
        (event as CustomEvent<{ id: string }>).detail?.id ===
        acknowledged.current?.id
      ) {
        saved.current = true;
        clearDraft();
      }
    };
    window.addEventListener("oskren:plan-activated", activated);
    return () => window.removeEventListener("oskren:plan-activated", activated);
  }, []);
  useEffect(() => {
    if (initial.shared) clearSharedLink();
  }, [initial.shared]);
  // A shared/restored graph carries identities only. Rehydrate trusted public
  // catalog labels without creating a plan or accepting metadata from its link.
  const attemptedCatalog = useRef(new Set<string>());
  const [catalogFailure, setCatalogFailure] = useState<string[]>([]);
  const [catalogRetry, setCatalogRetry] = useState(0);
  const editorMounted = useRef(true);
  useEffect(() => {
    editorMounted.current = true;
    return () => {
      editorMounted.current = false;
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
      if (editorMounted.current && (!ok || unresolved.length))
        setCatalogFailure(ok ? unresolved : missing);
    });
  }, [flow.nodes, state.assets, busy, command, catalogRetry]);
  useEffect(() => {
    if (saved.current) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify({ version: 2, flow }));
      setLocalSaveFailed(false);
      localStorage.setItem(
        `${storageKey}:sync`,
        JSON.stringify({
          draftId: initial.draftId,
          pointer: acknowledged.current,
        }),
      );
      if (initial.indexKey)
        localStorage.setItem(initial.indexKey, String(initial.revision));
    } catch {
      setLocalSaveFailed(true);
    }
  }, [flow, storageKey]);
  useEffect(() => {
    if (!savePending) return;
    const timer = window.setTimeout(() => setSaveDelayed(true), 10000);
    return () => window.clearTimeout(timer);
  }, [savePending]);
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
    if (saveInFlight.current) return;
    setDirty(true);
    setFlow(next);
    setError("");
  }, []);
  const editNode = useCallback((id: string) => {
    if (saveInFlight.current) return;
    setCheckedField(null);
    setSelected(id);
    setEditing(id);
  }, []);
  const node = flow.nodes.find((item) => item.id === editing) || null;
  const valueError = blockValueError(node);
  const visibleValueError =
    node && checkedField === node.id ? valueError?.message : undefined;
  function finishEditing() {
    if (node && valueError) {
      setCheckedField(node.id);
      document.getElementById(valueError.inputId)?.focus();
      return;
    }
    setEditing(null);
  }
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
  const sellBalances = availableTradeBalances(state, editorMode);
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
                ? `${symbol || "Price"} ${item.operator === "lte" ? "≤" : "≥"} ${positiveDecimalSchema.safeParse(item.threshold).success ? exactPrice(item.threshold) : "Set price"}`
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
    if (saveInFlight.current) return;
    setDirty(true);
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
    if (saveInFlight.current) return;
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
    if (
      target.type === "sell" &&
      !availableTradeBalances(selectedState, editorMode)[assetId]
    )
      throw new Error("This token has no available balance to sell.");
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
    if (saveInFlight.current) return;
    if (!node || node.type !== "signal") return;
    setDirty(true);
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
                  ? editablePrice(selectedState.prices[assetId].priceUsd || "")
                  : "",
              }
            : item,
      ),
    }));
  }
  function connectInput(target: string, source: string, append = false) {
    if (saveInFlight.current) return;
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
              threshold: editablePrice(
                state.prices[sourceNode.assetId].priceUsd || "",
              ),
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
      if (saveInFlight.current) return;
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
          ? { assetId: INTRO_EXAMPLE.signalId }
          : kind === "condition"
            ? {
                operator: "lte",
                threshold:
                  prior?.type === "signal" &&
                  isPriceFresh(
                    state.prices[prior.assetId],
                    state.market.maxObservationAgeSeconds,
                  )
                    ? editablePrice(state.prices[prior.assetId].priceUsd || "")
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
      if (saveInFlight.current) return;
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
    if (stale || saveInFlight.current) return;
    if (!validForSave) {
      setError(
        validationHint ||
          "Complete the connections and settings before activating.",
      );
      return;
    }
    setError("");
    saveInFlight.current = true;
    setSavePending(true);
    setSaveDelayed(false);
    try {
      const pointer = await autosave.flush();
      if (!pointer) return;
      const plan = acknowledgedPlan.current;
      if (
        !plan ||
        plan.id !== pointer.id ||
        planRevision(plan) !== pointer.revision ||
        !flowGraphSchema.safeParse(plan.flow).success
      ) {
        setError(
          "Your changes could not be confirmed. Retry saving before activating.",
        );
        return;
      }
      activate?.(plan);
    } finally {
      saveInFlight.current = false;
      setSavePending(false);
      setSaveDelayed(false);
    }
  }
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
  return (
    <div className="rule-playground">
      <div className="page-title visual-builder-title">
        <h1>Rule builder</h1>
        <div className="builder-header-actions">
          <button
            type="button"
            aria-label={
              editorMode === "wallet"
                ? "Activate Live rule"
                : "Activate Demo rule"
            }
            disabled={(busy && !autosave.inFlight) || savePending || stale}
            aria-busy={savePending}
            onClick={() => void save()}
          >
            {savePending ? "Preparing…" : "Activate"}
          </button>
          {sourcePlan && (
            <button
              type="button"
              className="secondary"
              disabled={busy || savePending}
              onClick={() => {
                saved.current = true;
                clearDraft();
                router.push("/plans");
              }}
            >
              Back to Plans
            </button>
          )}
          <span
            className="builder-sync-status"
            role="status"
            data-state={autosave.status}
          >
            {autosave.status === "saving" ? (
              <LoaderCircle size={14} aria-hidden="true" />
            ) : autosave.status === "saved" ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Cloud size={14} aria-hidden="true" />
            )}
            {autosave.status === "saving"
              ? "Saving…"
              : autosave.status === "error"
                ? "Not synced"
                : autosave.synced
                  ? "Saved"
                  : localSaveFailed
                    ? "Not saved"
                    : "Saved on this device"}
          </span>
          <RuleShareButton
            template={shareTemplate}
            disabled={busy || savePending}
            iconOnly
          />
        </div>
      </div>
      {localSaveFailed && !autosave.synced && (
        <p className="builder-save-pending" role="status">
          Browser storage is unavailable. Keep this tab open until your rule is
          complete and saved.
        </p>
      )}
      {saveDelayed && (
        <p className="builder-save-pending" role="status">
          Saving is taking longer than usual. Your changes are kept on this
          device. <Link href="/plans">Check Plans</Link> for the saved version.
        </p>
      )}
      {initial.previousActive && (
        <p className="builder-save-pending" role="status">
          This is a new draft. Your previous rule is unchanged.
        </p>
      )}
      {stale && !sourcePlan && (
        <div className="plan-edit-banner" role="status">
          <p>
            This draft changed in another tab. Your edits are kept on this
            device.
          </p>
          <Link
            className="button secondary"
            href={`/rules?edit=${acknowledged.current?.id}`}
          >
            Open saved version
          </Link>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              saved.current = true;
              try {
                localStorage.setItem(
                  `${storageKey}:sync`,
                  JSON.stringify({ draftId: crypto.randomUUID() }),
                );
              } catch {}
              router.replace(
                `/rules?surface=graph&new=${crypto.randomUUID()}`,
                { scroll: false },
              );
            }}
          >
            Keep edits as a new rule
          </button>
        </div>
      )}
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
                ? "Changes are saved to a new draft. The original plan stays unchanged."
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
              disabled={savePending}
              onClick={() => {
                if (saveInFlight.current) return;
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
              disabled={savePending}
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
        readOnly={savePending}
        summaries={summaries}
        selected={selected}
        onSelect={setSelected}
        onEdit={editNode}
        onChange={updateFlow}
        onAdd={addNode}
        onRemove={removeNodes}
        onUndo={() => {
          if (saveInFlight.current) return;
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
      {(error || autosave.error) && (
        <p className="field-error builder-error" role="alert">
          {error || autosave.error}
          {autosave.error && (
            <button
              type="button"
              className="text-button"
              disabled={busy || savePending}
              onClick={() => void autosave.flush()}
            >
              Retry saving
            </button>
          )}
        </p>
      )}
      <p className="builder-data-context">
        {shared ? "Shared draft · Not activated · " : ""}
        {editorMode === "wallet"
          ? "Live · Approve funding once, trade automatically"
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
      <ConditionPreview flow={flow} state={state} />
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
                  error={visibleValueError}
                  inputMode="decimal"
                  value={node.threshold}
                  maxLength={80}
                  onBlur={() => setCheckedField(node.id)}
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
                    patchNode(node.id, {
                      threshold: editablePrice(observation.priceUsd),
                    })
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
                  walletBalances={
                    node.type === "sell" ? sellBalances : walletBalances
                  }
                  holdingsOnly={node.type === "sell"}
                  balanceContext={
                    editorMode === "paper" ? "Demo" : "Wallet snapshot"
                  }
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
                      id="buy-budget"
                      error={visibleValueError}
                      prefix="USDC"
                      inputMode="decimal"
                      value={node.budgetUsdc}
                      maxLength={80}
                      onBlur={() => setCheckedField(node.id)}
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
              onClick={finishEditing}
            >
              Done
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
