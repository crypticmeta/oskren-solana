"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import Decimal from "decimal.js";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { track, type AnalyticsEvent } from "@/client/analytics";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
} from "lucide-react";
import type { AppState } from "@/core/types";
import {
  automationDefinitionSchema,
  type AutomationDefinition,
  type AutomationIntent,
  type AutomationPredicate,
  type AutomationRuntime,
  type AutomationTrigger,
} from "@/core/automation";
import { jsonRequest } from "@/client/use-workspace";
import {
  detectWallets,
  signSwapTransaction,
  subscribeWallets,
  type WalletDescriptor,
} from "@/client/wallet";
import { number, shortAddress, time } from "@/client/format";
import { usdcAmount } from "@/core/money";
import { SegmentedChoice } from "./ui/segmented-choice";
import { Modal } from "./modal";
import "./automation-panel.css";

const Exact = Decimal.clone({ precision: 100, rounding: Decimal.ROUND_DOWN });

/** Schema field order is stable even when PostgreSQL JSONB reorders object keys. */
export function automationDefinitionFingerprint(definition: unknown): string {
  return JSON.stringify(automationDefinitionSchema.parse(definition));
}

const slots = ["start", "runWhile", "pause", "resume", "stop", "exit"] as const;
type ConditionSlot = (typeof slots)[number];
type ConditionKind =
  "price" | "volume24hUsd" | "marketCapUsd" | "strategyPnlPct" | "schedule";
export interface AutomationConditionDraft {
  kind: ConditionKind;
  assetId: string;
  operator: "gte" | "lte" | "gt" | "lt";
  threshold: string;
  after: string;
  before: string;
  not: boolean;
}
export interface AutomationConditionGroupDraft {
  enabled: boolean;
  join: "and" | "or";
  conditions: AutomationConditionDraft[];
}
export interface AutomationFormDraft {
  name: string;
  kind: "buy" | "sell" | "dca";
  direction: "buy" | "sell";
  assetId: string;
  amount: string;
  budget: string;
  intervalMinutes: string;
  maxInstallments: string;
  startMode: AutomationTrigger["mode"];
  sustainSeconds: string;
  expiresAt: string;
  repeat: boolean;
  maxCycles: string;
  cooldownMinutes: string;
  slippagePercent: string;
  maxFeeSol: string;
  groups: Record<ConditionSlot, AutomationConditionGroupDraft>;
}
interface StrategyRecord {
  id: string;
  definition: AutomationDefinition;
  runtime: AutomationRuntime;
  executionMode: "paper" | "wallet";
  revision: number;
  createdAt: string;
}
interface IntentRecord {
  id: string;
  strategy_id: string;
  payload: AutomationIntent;
  status: string;
  result?: {
    simulated?: boolean;
    signature?: string;
    reason?: string;
    transactionSignature?: string;
  };
  created_at: string;
}
interface EventRecord {
  id: string | number;
  strategy_id: string;
  type: string;
  message: string;
  created_at: string;
}
interface AutomationList {
  strategies: StrategyRecord[];
  intents: IntentRecord[];
  events: EventRecord[];
  vaultRequests?: {
    id: string;
    strategy_id: string;
    status: string;
    signature: string | null;
    summary: VaultPreparation["summary"];
    created_at: string;
  }[];
}
interface VaultPreparation {
  transactionBase64: string;
  vaultAddress: string;
  requestId: string;
  summary: {
    operation: "initialize" | "revoke" | "withdraw_usdc" | "withdraw_token";
    asset: string;
    inputAmountAtomic: string;
    inputDecimals: number;
    inputSymbol: string;
    noExpiry: boolean;
    expiresAt?: string | null;
    permitsExit: boolean;
    slippageBps: number;
  };
  expiresAt?: string;
}

function freshCondition(assetId: string): AutomationConditionDraft {
  return {
    kind: "price",
    assetId,
    operator: "gte",
    threshold: "",
    after: "",
    before: "",
    not: false,
  };
}
export function createAutomationFormDraft(
  state: Pick<AppState, "assets">,
): AutomationFormDraft {
  const signal =
    state.assets.find((asset) => asset.id === "solana")?.id ||
    state.assets[0]?.id ||
    "solana";
  return {
    name: "",
    kind: "buy",
    direction: "buy",
    assetId:
      state.assets.find(
        (asset) => asset.canSell && asset.mint && asset.id !== "usd-coin",
      )?.id || "bonk",
    amount: "",
    budget: "",
    intervalMinutes: "30",
    maxInstallments: "",
    startMode: "level",
    sustainSeconds: "0",
    expiresAt: "",
    repeat: false,
    maxCycles: "2",
    cooldownMinutes: "60",
    slippagePercent: "0.5",
    maxFeeSol: "0.001",
    groups: Object.fromEntries(
      slots.map((slot) => [
        slot,
        { enabled: false, join: "and", conditions: [freshCondition(signal)] },
      ]),
    ) as AutomationFormDraft["groups"],
  };
}
export function automationHumanToAtomic(
  value: string,
  decimals: number,
): string {
  if (
    !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value.trim()) ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 18
  )
    throw new Error(
      "Enter a positive token amount without commas or exponent notation.",
    );
  const amount = new Exact(value.trim()).times(new Exact(10).pow(decimals));
  if (!amount.isInteger())
    throw new Error(`This token supports at most ${decimals} decimal places.`);
  if (amount.lte(0) || amount.gt("18446744073709551615"))
    throw new Error("The token amount is outside the supported range.");
  return amount.toFixed(0);
}
function utcInput(value: string): string {
  if (!value) return "";
  const parsed = new Date(`${value}Z`);
  if (!Number.isFinite(parsed.getTime()))
    throw new Error("Enter a valid UTC date and time.");
  return parsed.toISOString();
}
function conditionFromDraft(
  draft: AutomationConditionDraft,
): AutomationPredicate {
  let value: AutomationPredicate;
  if (draft.kind === "schedule")
    value = {
      type: "schedule",
      ...(draft.after ? { after: utcInput(draft.after) } : {}),
      ...(draft.before ? { before: utcInput(draft.before) } : {}),
    };
  else if (draft.kind === "price")
    value = {
      type: "price",
      assetId: draft.assetId,
      operator: draft.operator,
      threshold: draft.threshold.trim(),
    };
  else
    value = {
      type: "metric",
      metric: draft.kind,
      ...(draft.kind !== "strategyPnlPct" ? { assetId: draft.assetId } : {}),
      operator: draft.operator,
      threshold: draft.threshold.trim(),
    };
  return draft.not ? { type: "not", condition: value } : value;
}
function groupFromDraft(
  group: AutomationConditionGroupDraft,
): AutomationPredicate | undefined {
  if (!group.enabled) return undefined;
  const conditions = group.conditions.map(conditionFromDraft);
  return conditions.length === 1
    ? conditions[0]
    : { type: group.join, conditions };
}
export function automationDefinitionFromDraft(
  draft: AutomationFormDraft,
  state: Pick<AppState, "assets">,
): AutomationDefinition {
  const asset = state.assets.find(
    (item) => item.id === draft.assetId && item.canSell && item.mint,
  );
  if (!asset || asset.id === "usd-coin")
    throw new Error("Choose a supported Solana token other than USDC.");
  const direction = draft.kind === "dca" ? draft.direction : draft.kind;
  const decimals = direction === "buy" ? 6 : asset.decimals;
  const amountAtomic = automationHumanToAtomic(draft.amount, decimals);
  const action =
    draft.kind === "dca"
      ? {
          type: "dca",
          direction,
          assetId: asset.id,
          installmentAtomic: amountAtomic,
          budgetAtomic: automationHumanToAtomic(draft.budget, decimals),
          intervalSeconds: Number(draft.intervalMinutes) * 60,
          ...(draft.maxInstallments
            ? { maxInstallments: Number(draft.maxInstallments) }
            : {}),
        }
      : { type: draft.kind, assetId: asset.id, amountAtomic };
  const conditions: Record<string, unknown> = {};
  for (const slot of slots) {
    if (slot === "exit" && direction !== "buy") continue;
    const condition = groupFromDraft(draft.groups[slot]);
    if (!condition) continue;
    conditions[slot] =
      slot === "runWhile"
        ? condition
        : {
            condition,
            mode: slot === "start" ? draft.startMode : "level",
            sustainSeconds: slot === "start" ? Number(draft.sustainSeconds) : 0,
            cooldownSeconds: 0,
          };
  }
  const parsed = automationDefinitionSchema.safeParse({
    version: 1,
    name: draft.name.trim(),
    action,
    ...conditions,
    ...(draft.expiresAt ? { expiresAt: utcInput(draft.expiresAt) } : {}),
    ...(draft.repeat
      ? {
          repeat: {
            maxCycles: Number(draft.maxCycles),
            cooldownSeconds: Number(draft.cooldownMinutes) * 60,
          },
        }
      : {}),
    execution: {
      slippageBps: new Exact(draft.slippagePercent || "0")
        .times(100)
        .toNumber(),
      maxFeeLamports: Number(automationHumanToAtomic(draft.maxFeeSol, 9)),
    },
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `${issue.path.join(" · ") || "Strategy"}: ${issue.message}`,
    );
  }
  return parsed.data;
}
export function automationDraftFromDefinition(
  definition: AutomationDefinition,
  state: Pick<AppState, "assets">,
): AutomationFormDraft {
  const draft = createAutomationFormDraft(state);
  const action = definition.action;
  const direction = action.type === "dca" ? action.direction : action.type;
  const asset = state.assets.find((value) => value.id === action.assetId);
  if (!asset)
    throw new Error("Refresh token metadata before editing this draft.");
  const decimals = direction === "buy" ? 6 : asset.decimals;
  const human = (amount: string) =>
    new Exact(amount).div(new Exact(10).pow(decimals)).toFixed();
  Object.assign(draft, {
    name: definition.name,
    kind: action.type,
    direction,
    assetId: action.assetId,
    amount: human(
      action.type === "dca" ? action.installmentAtomic : action.amountAtomic,
    ),
    budget: action.type === "dca" ? human(action.budgetAtomic) : "",
    intervalMinutes:
      action.type === "dca" ? String(action.intervalSeconds / 60) : "30",
    maxInstallments:
      action.type === "dca" && action.maxInstallments
        ? String(action.maxInstallments)
        : "",
    expiresAt: definition.expiresAt?.slice(0, 16) || "",
    repeat: Boolean(definition.repeat),
    maxCycles: String(definition.repeat?.maxCycles ?? 2),
    cooldownMinutes: String((definition.repeat?.cooldownSeconds ?? 3600) / 60),
    slippagePercent: new Exact(definition.execution?.slippageBps ?? 50)
      .div(100)
      .toFixed(),
    maxFeeSol: new Exact(definition.execution?.maxFeeLamports ?? 1000000)
      .div(1000000000)
      .toFixed(),
  });
  if (
    definition.lifetimeBudgetAtomic ||
    definition.execution?.minBuyRateAtomic ||
    definition.execution?.minSellRateAtomic
  )
    throw new Error(
      "This draft uses additional execution limits. Preserve those limits when updating it through its original editor.",
    );
  function leaf(predicate: AutomationPredicate): AutomationConditionDraft {
    const inverted = predicate.type === "not";
    const item = inverted ? predicate.condition : predicate;
    const condition = freshCondition("solana");
    condition.not = inverted;
    if (item.type === "schedule") {
      if (
        item.weekdays ||
        item.startMinuteUtc !== undefined ||
        item.endMinuteUtc !== undefined
      )
        throw new Error(
          "This schedule includes a recurring time window that this form cannot replace.",
        );
      return {
        ...condition,
        kind: "schedule",
        after: item.after?.slice(0, 16) || "",
        before: item.before?.slice(0, 16) || "",
      };
    }
    if (item.type === "price")
      return {
        ...condition,
        kind: "price",
        assetId: item.assetId,
        operator: item.operator,
        threshold: item.threshold,
      };
    if (item.type === "metric" && item.metric !== "liquidityUsd")
      return {
        ...condition,
        kind: item.metric,
        assetId: item.assetId || "solana",
        operator: item.operator,
        threshold: item.threshold,
      };
    throw new Error(
      "This draft includes a condition that this form cannot replace.",
    );
  }
  for (const slot of slots) {
    const configured = definition[slot];
    if (!configured) continue;
    const predicate =
      slot === "runWhile"
        ? (configured as AutomationPredicate)
        : (configured as AutomationTrigger).condition;
    if (slot !== "runWhile") {
      const trigger = configured as AutomationTrigger;
      if (slot === "start") {
        draft.startMode = trigger.mode;
        draft.sustainSeconds = String(trigger.sustainSeconds);
      } else if (
        trigger.mode !== "level" ||
        trigger.sustainSeconds ||
        trigger.cooldownSeconds
      )
        throw new Error(
          "This draft has additional lifecycle trigger settings that this form cannot replace.",
        );
      if (slot === "start" && trigger.cooldownSeconds)
        throw new Error(
          "This draft has a start cooldown that this form cannot replace.",
        );
    }
    const grouped = predicate.type === "and" || predicate.type === "or";
    draft.groups[slot] = {
      enabled: true,
      join: grouped ? predicate.type : "and",
      conditions: (grouped ? predicate.conditions : [predicate]).map(leaf),
    };
  }
  return draft;
}
export function automationAmountLabel(
  amount: string,
  decimals: number,
): string {
  const human = new Exact(amount).div(new Exact(10).pow(decimals)).toFixed();
  return decimals === 6 ? usdcAmount(human) : number(human, decimals);
}

function actionSummary(
  definition: AutomationDefinition,
  state: AppState,
): string {
  const action = definition.action;
  const asset = state.assets.find((item) => item.id === action.assetId);
  const direction = action.type === "dca" ? action.direction : action.type;
  const unit = direction === "buy" ? "USDC" : asset?.symbol || "tokens";
  const amount = automationAmountLabel(
    action.type === "dca" ? action.installmentAtomic : action.amountAtomic,
    direction === "buy" ? 6 : (asset?.decimals ?? 0),
  );
  return `${direction === "buy" ? "Buy" : "Sell"} ${asset?.symbol || action.assetId} · ${amount} ${unit}${action.type === "dca" ? ` every ${action.intervalSeconds / 60} min` : " once per cycle"}`;
}
function budgetSummary(
  definition: AutomationDefinition,
  state: AppState,
): string {
  const action = definition.action;
  const direction = action.type === "dca" ? action.direction : action.type;
  const asset = state.assets.find((item) => item.id === action.assetId);
  const total =
    definition.lifetimeBudgetAtomic ||
    (
      BigInt(
        action.type === "dca" ? action.budgetAtomic : action.amountAtomic,
      ) * BigInt(definition.repeat?.maxCycles ?? 1)
    ).toString();
  return `${automationAmountLabel(total, direction === "buy" ? 6 : (asset?.decimals ?? 0))} ${direction === "buy" ? "USDC" : asset?.symbol || "tokens"}`;
}

function ConditionEditor({
  slot,
  label,
  group,
  assets,
  disabled,
  onChange,
}: {
  slot: ConditionSlot;
  label: string;
  group: AutomationConditionGroupDraft;
  assets: AppState["assets"];
  disabled: boolean;
  onChange: (next: AutomationConditionGroupDraft) => void;
}) {
  const id = useId();
  function update(index: number, patch: Partial<AutomationConditionDraft>) {
    onChange({
      ...group,
      conditions: group.conditions.map((value, i) =>
        i === index ? { ...value, ...patch } : value,
      ),
    });
  }
  return (
    <fieldset className="automation-condition-group" disabled={disabled}>
      <legend>
        <label className="automation-check">
          <input
            type="checkbox"
            checked={group.enabled}
            onChange={(event) =>
              onChange({ ...group, enabled: event.target.checked })
            }
          />
          {label}
        </label>
      </legend>
      {group.enabled && (
        <div className="automation-condition-content">
          {group.conditions.length > 1 && (
            <label className="automation-join">
              Match
              <select
                aria-label={`${label}: combine conditions`}
                value={group.join}
                onChange={(event) =>
                  onChange({
                    ...group,
                    join: event.target.value as "and" | "or",
                  })
                }
              >
                <option value="and">All conditions (AND)</option>
                <option value="or">Any condition (OR)</option>
              </select>
            </label>
          )}
          {group.conditions.map((condition, index) => (
            <div className="automation-condition-row" key={`${slot}-${index}`}>
              <label>
                Measure
                <select
                  id={`${id}-${index}-kind`}
                  value={condition.kind}
                  onChange={(event) =>
                    update(index, { kind: event.target.value as ConditionKind })
                  }
                >
                  <option value="price">Price · USD</option>
                  <option value="volume24hUsd">24h volume · USD</option>
                  <option value="marketCapUsd">Market cap · USD</option>
                  <option value="strategyPnlPct">Strategy P&amp;L · %</option>
                  <option value="schedule">Time window · UTC</option>
                </select>
              </label>
              {condition.kind === "schedule" ? (
                <>
                  <label>
                    At or after
                    <input
                      type="datetime-local"
                      value={condition.after}
                      onChange={(event) =>
                        update(index, { after: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Before
                    <input
                      type="datetime-local"
                      value={condition.before}
                      onChange={(event) =>
                        update(index, { before: event.target.value })
                      }
                    />
                  </label>
                </>
              ) : (
                <>
                  {condition.kind !== "strategyPnlPct" && (
                    <label>
                      Signal token
                      <select
                        value={condition.assetId}
                        onChange={(event) =>
                          update(index, { assetId: event.target.value })
                        }
                      >
                        {assets.map((asset) => (
                          <option key={asset.id} value={asset.id}>
                            {asset.symbol} · {asset.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    Comparison
                    <select
                      value={condition.operator}
                      onChange={(event) =>
                        update(index, {
                          operator: event.target
                            .value as AutomationConditionDraft["operator"],
                        })
                      }
                    >
                      <option value="gte">At least ≥</option>
                      <option value="lte">At most ≤</option>
                      <option value="gt">Above &gt;</option>
                      <option value="lt">Below &lt;</option>
                    </select>
                  </label>
                  <label>
                    Threshold
                    <input
                      inputMode="decimal"
                      value={condition.threshold}
                      onChange={(event) =>
                        update(index, { threshold: event.target.value })
                      }
                      placeholder={
                        condition.kind === "strategyPnlPct"
                          ? "e.g. -10"
                          : "Enter a value"
                      }
                    />
                  </label>
                </>
              )}
              <div className="automation-condition-tools">
                <label className="automation-check">
                  <input
                    type="checkbox"
                    checked={condition.not}
                    onChange={(event) =>
                      update(index, { not: event.target.checked })
                    }
                  />
                  Invert (NOT)
                </label>
                <button
                  type="button"
                  className="secondary icon-button"
                  aria-label={`Remove ${label.toLowerCase()} condition ${index + 1}`}
                  disabled={group.conditions.length === 1}
                  onClick={() =>
                    onChange({
                      ...group,
                      conditions: group.conditions.filter(
                        (_, i) => i !== index,
                      ),
                    })
                  }
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
          <button
            className="secondary automation-add-condition"
            type="button"
            disabled={group.conditions.length >= 5}
            onClick={() =>
              onChange({
                ...group,
                conditions: [
                  ...group.conditions,
                  freshCondition(
                    assets.find((asset) => asset.id === "solana")?.id ||
                      assets[0]?.id ||
                      "solana",
                  ),
                ],
              })
            }
          >
            <Plus size={15} aria-hidden="true" />
            Add condition
          </button>
          {group.conditions.some(
            (condition) => condition.kind === "strategyPnlPct",
          ) && (
            <p className="automation-hint">
              P&amp;L uses this strategy’s confirmed fills and fresh prices.
              Missing cost or valuation data blocks the condition.
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}

export function AutomationPanel({
  state,
  executionMode,
  view,
  refresh,
}: {
  state: AppState;
  executionMode: "paper" | "wallet";
  view: "builder" | "plans" | "activity";
  refresh: () => Promise<unknown>;
}) {
  const router = useRouter();
  const [data, setData] = useState<AutomationList | null>(null);
  const [draft, setDraft] = useState(() => createAutomationFormDraft(state));
  const [editing, setEditing] = useState<StrategyRecord | null>(null);
  const [pending, setPending] = useState("");
  const [saveStatus, setSaveStatus] = useState("Changes save automatically");
  const [draftReady, setDraftReady] = useState(false);
  const [activationReview, setActivationReview] =
    useState<StrategyRecord | null>(null);
  const reportedVaultConfirmations = useRef(new Set<string>());
  const draftId = useRef("");
  const expectedRevision = useRef<number | null>(null);
  const [saveConflict, setSaveConflict] = useState(false);
  const savedDefinition = useRef("");
  const saveFlight = useRef<Promise<StrategyRecord | null> | null>(null);
  const currentData = useRef(data);
  currentData.current = data;
  const currentDraft = useRef(draft);
  currentDraft.current = draft;
  const draftKey = `oskren:automation-draft:v1:${state.ownerId}:${executionMode}`;
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [setup, setSetup] = useState<{
    strategy: StrategyRecord;
    prepared: VaultPreparation;
  } | null>(null);
  const [withdrawal, setWithdrawal] = useState<{
    strategy: StrategyRecord;
    operation: "withdraw_usdc" | "withdraw_token";
  } | null>(null);
  const [withdrawalAmount, setWithdrawalAmount] = useState("");
  const [confirmControl, setConfirmControl] = useState<{
    strategy: StrategyRecord;
    type: "exit" | "stop";
  } | null>(null);
  const [wallets, setWallets] = useState<WalletDescriptor[]>([]);
  const [selectedWallet, setSelectedWallet] = useState("");
  const alive = useRef(true);
  const mutation = useRef(false);
  const revision = useRef(0);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const formId = useId();
  const target = state.assets.find((asset) => asset.id === draft.assetId);
  const direction = draft.kind === "dca" ? draft.direction : draft.kind;
  const unit = direction === "buy" ? "USDC" : target?.symbol || "tokens";
  const canExit = direction === "buy";
  const targets = state.assets.filter(
    (asset) => asset.canSell && asset.mint && asset.id !== "usd-coin",
  );

  const load = useCallback(async () => {
    const current = ++revision.current;
    try {
      const next = await jsonRequest<AutomationList>("/api/automations", {
        signal: AbortSignal.timeout(10000),
      });
      if (alive.current && current === revision.current && !mutation.current) {
        for (const request of next.vaultRequests ?? []) {
          const prior = currentData.current?.vaultRequests?.find(
            (item) => item.id === request.id,
          );
          const strategy = next.strategies.find(
            (item) => item.id === request.strategy_id,
          );
          if (
            prior &&
            prior.status !== "confirmed" &&
            request.status === "confirmed" &&
            strategy
          )
            trackVaultConfirmation(
              request.id,
              request.summary.operation,
              strategy,
            );
        }
        currentData.current = next;
        setData(next);
        setLoadError("");
      }
    } catch (cause) {
      if (alive.current && current === revision.current && !mutation.current)
        setLoadError(
          cause instanceof Error
            ? cause.message
            : "Strategies could not be loaded. Try refreshing.",
        );
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    setData(null);
    void load();
    const timer = window.setInterval(() => {
      if (!mutation.current) void load();
    }, 5000);
    setWallets(detectWallets());
    const unsubscribe = subscribeWallets(setWallets);
    return () => {
      alive.current = false;
      ++revision.current;
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [state.ownerId, load]);
  function patch(values: Partial<AutomationFormDraft>) {
    setDraft((current) => ({ ...current, ...values }));
  }
  function patchGroup(
    slot: ConditionSlot,
    group: AutomationConditionGroupDraft,
  ) {
    setDraft((current) => ({
      ...current,
      groups: { ...current.groups, [slot]: group },
    }));
  }
  function trackVaultConfirmation(
    requestId: string,
    operation: VaultPreparation["summary"]["operation"],
    strategy: StrategyRecord,
  ) {
    if (
      operation === "initialize" ||
      reportedVaultConfirmations.current.has(requestId)
    )
      return;
    reportedVaultConfirmations.current.add(requestId);
    track(
      operation === "revoke" ? "strategy_revoked" : "withdrawal_confirmed",
      {
        mode: "live",
        editor: "actions",
        action: strategy.definition.action.type,
        outcome: "confirmed",
      },
    );
  }
  async function command(
    body: Record<string, unknown>,
    key: string,
  ): Promise<boolean> {
    if (mutation.current) return false;
    mutation.current = true;
    ++revision.current;
    setPending(key);
    setError("");
    setNotice("");
    try {
      const next = await jsonRequest<AutomationList>("/api/automations", {
        method: "POST",
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
      const updated = next.strategies.find((item) => item.id === body.id);
      const outcomes: Record<
        string,
        { event: AnalyticsEvent; statuses: string[] }
      > = {
        arm: { event: "strategy_armed", statuses: ["armed", "running"] },
        pause: { event: "strategy_paused", statuses: ["paused"] },
        resume: { event: "strategy_resumed", statuses: ["armed", "running"] },
        stop: { event: "strategy_stopped", statuses: ["stopped"] },
      };
      const success =
        typeof body.type === "string" ? outcomes[body.type] : undefined;
      if (updated && success?.statuses.includes(updated.runtime.status))
        track(success.event, {
          mode: updated.executionMode === "wallet" ? "live" : "demo",
          editor: "actions",
          action: updated.definition.action.type,
          outcome: "confirmed",
        });
      if (alive.current) {
        currentData.current = next;
        setData(next);
        await refresh().catch(() =>
          setLoadError(
            "The strategy was updated, but the portfolio could not refresh. Refresh the workspace to check its latest balances.",
          ),
        );
      }
      return true;
    } catch (cause) {
      if (alive.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "The strategy could not be updated. Refresh and retry.",
        );
      return false;
    } finally {
      mutation.current = false;
      if (alive.current) setPending("");
    }
  }
  useEffect(() => {
    if (view !== "builder") return;
    setDraftReady(false);
    savedDefinition.current = "";
    expectedRevision.current = null;
    setSaveConflict(false);
    setEditing(null);
    setActivationReview(null);
    let recovered = createAutomationFormDraft(state);
    draftId.current = crypto.randomUUID();
    try {
      const stored = JSON.parse(localStorage.getItem(draftKey) || "null");
      if (
        stored &&
        typeof stored.id === "string" &&
        /^[0-9a-f-]{36}$/i.test(stored.id) &&
        stored.draft
      ) {
        const candidate = stored.draft;
        const shape = createAutomationFormDraft(state);
        const fieldsValid = Object.entries(shape).every(
          ([key, value]) =>
            key === "groups" || typeof candidate[key] === typeof value,
        );
        const groupsValid = slots.every((slot) => {
          const group = candidate.groups?.[slot];
          return (
            group &&
            typeof group.enabled === "boolean" &&
            ["and", "or"].includes(group.join) &&
            Array.isArray(group.conditions) &&
            group.conditions.length > 0 &&
            group.conditions.length <= 5 &&
            group.conditions.every(
              (condition: unknown) =>
                condition &&
                typeof condition === "object" &&
                Object.entries(freshCondition(shape.assetId)).every(
                  ([key, value]) =>
                    typeof (condition as Record<string, unknown>)[key] ===
                    typeof value,
                ),
            )
          );
        });
        if (
          fieldsValid &&
          groupsValid &&
          ["buy", "sell", "dca"].includes(candidate.kind) &&
          ["buy", "sell"].includes(candidate.direction)
        ) {
          recovered = candidate;
          draftId.current = stored.id;
          expectedRevision.current = Number.isSafeInteger(stored.revision)
            ? stored.revision
            : null;
        }
      }
    } catch {
      /* A blocked or malformed browser store must not prevent editing. */
    }
    setDraft(recovered);
    setDraftReady(true);
    setSaveStatus("Changes save automatically");
  }, [draftKey, view]);

  useEffect(() => {
    if (!draftReady || view !== "builder") return;
    try {
      localStorage.setItem(
        draftKey,
        JSON.stringify({
          id: draftId.current,
          revision: expectedRevision.current,
          draft,
        }),
      );
      setSaveStatus("Saved on this device");
    } catch {
      setSaveStatus(
        "Browser storage unavailable. Keep this tab open until saved.",
      );
    }
    const timer = window.setTimeout(() => void persistDraft(), 700);
    return () => window.clearTimeout(timer);
  }, [draft, draftReady, draftKey, view]);

  async function persistDraft(): Promise<StrategyRecord | null> {
    while (saveFlight.current) await saveFlight.current;
    if (!draftReady || mutation.current || saveConflict) return null;
    let definition: AutomationDefinition;
    try {
      definition = automationDefinitionFromDraft(currentDraft.current, state);
    } catch {
      return null;
    }
    const encoded = automationDefinitionFingerprint(definition);
    const existing = currentData.current?.strategies.find(
      (item) => item.id === draftId.current,
    );
    if (
      existing &&
      (savedDefinition.current === encoded ||
        automationDefinitionFingerprint(existing.definition) === encoded)
    ) {
      setSaveStatus("All changes saved");
      return existing;
    }
    if (
      existing &&
      expectedRevision.current !== null &&
      existing.revision !== expectedRevision.current
    ) {
      setSaveConflict(true);
      setSaveStatus(
        "Changed in another tab. Your edits are kept here; load the saved version or start a new automation.",
      );
      return null;
    }
    if (existing && existing.runtime.status !== "draft") {
      setSaveStatus(
        "This automation is already activated. Create a new draft to change it.",
      );
      return null;
    }
    const id = draftId.current;
    mutation.current = true;
    ++revision.current;
    setSaveStatus("Saving…");
    const work = (async () => {
      try {
        const next = await jsonRequest<AutomationList>("/api/automations", {
          method: "POST",
          body: JSON.stringify(
            existing
              ? { type: "update", id, revision: existing.revision, definition }
              : { type: "create", id, definition, executionMode },
          ),
          signal: AbortSignal.timeout(20000),
        });
        const saved = next.strategies.find((item) => item.id === id);
        if (!saved)
          throw new Error(
            "Saved automation could not be found. Refresh and retry.",
          );
        if (alive.current && draftId.current === id) {
          track("strategy_saved", {
            mode: executionMode === "wallet" ? "live" : "demo",
            editor: "actions",
            action: saved.definition.action.type,
            outcome: "confirmed",
          });
          currentData.current = next;
          setData(next);
          setEditing(saved);
          savedDefinition.current = encoded;
          expectedRevision.current = saved.revision;
          let latestMatches = false;
          try {
            latestMatches =
              automationDefinitionFingerprint(
                automationDefinitionFromDraft(currentDraft.current, state),
              ) === encoded;
          } catch {
            /* Incomplete edits remain recoverable locally. */
          }
          setSaveStatus(
            latestMatches ? "All changes saved" : "Saved on this device",
          );
          try {
            localStorage.setItem(
              draftKey,
              JSON.stringify({
                id,
                revision: saved.revision,
                draft: currentDraft.current,
              }),
            );
          } catch {
            /* Server copy remains saved. */
          }
        }
        return alive.current && draftId.current === id ? saved : null;
      } catch (cause) {
        if (alive.current && draftId.current === id)
          setSaveStatus(
            cause instanceof Error
              ? `Not synced: ${cause.message}`
              : "Not synced. Your changes remain on this device.",
          );
        return null;
      } finally {
        mutation.current = false;
        saveFlight.current = null;
      }
    })();
    saveFlight.current = work;
    return work;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    try {
      automationDefinitionFromDraft(draft, state);
      const saved = await persistDraft();
      if (saved) {
        setError("");
        setActivationReview(saved);
      } else
        setError(
          "Your latest changes could not be synced. Check the save status and retry Activate.",
        );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Review the strategy settings.",
      );
      window.setTimeout(() => errorRef.current?.focus(), 0);
    }
  }
  async function prepare(
    strategy: StrategyRecord,
    operation: VaultPreparation["summary"]["operation"] = "initialize",
    amountAtomic?: string,
  ) {
    if (mutation.current) return;
    mutation.current = true;
    ++revision.current;
    setPending(`${strategy.id}:prepare`);
    setError("");
    setNotice("");
    try {
      const prepared = await jsonRequest<VaultPreparation>(
        "/api/automation-vault",
        {
          method: "POST",
          body: JSON.stringify({
            type: "prepare",
            id: strategy.id,
            operation,
            ...(amountAtomic ? { amountAtomic } : {}),
          }),
          signal: AbortSignal.timeout(20000),
        },
      );
      if (!prepared.requestId || prepared.summary?.operation !== operation)
        throw new Error(
          "The vault review could not be verified. Prepare a fresh transaction before signing.",
        );
      setSelectedWallet(
        wallets.find((wallet) =>
          wallet.wallet.accounts.some(
            (account) => account.address === state.walletAddress,
          ),
        )?.name || "",
      );
      setSetup({ strategy, prepared });
      setWithdrawal(null);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The strategy authorisation could not be prepared.",
      );
    } finally {
      mutation.current = false;
      setPending("");
    }
  }
  async function approveVault() {
    const selected = wallets.find((wallet) => wallet.name === selectedWallet);
    if (!setup || mutation.current || !state.walletAddress || !selected) return;
    const current = setup;
    mutation.current = true;
    ++revision.current;
    setPending(`${current.strategy.id}:sign`);
    setError("");
    try {
      if (
        current.prepared.expiresAt &&
        Date.now() >= Date.parse(current.prepared.expiresAt)
      )
        throw new Error(
          "This authorisation transaction expired. Close this review and prepare it again.",
        );
      const signed = await signSwapTransaction(
        selected.wallet,
        current.prepared.transactionBase64,
        state.walletAddress,
      );
      const result = await jsonRequest<{ status: string; signature?: string }>(
        "/api/automation-vault",
        {
          method: "POST",
          body: JSON.stringify({
            type: "submit",
            id: current.strategy.id,
            requestId: current.prepared.requestId,
            signedTransaction: signed.signedTransaction,
          }),
          signal: AbortSignal.timeout(20000),
        },
      );
      if (result.status === "confirmed")
        trackVaultConfirmation(
          current.prepared.requestId,
          current.prepared.summary.operation,
          current.strategy,
        );
      setSetup(null);
      setNotice(
        current.prepared.summary.operation === "initialize"
          ? result.status === "confirmed"
            ? "Vault authorisation confirmed. You can now activate this strategy."
            : "Vault authorisation submitted. Wait for confirmation, then activate the strategy. It has not started trading."
          : `${current.prepared.summary.operation === "revoke" ? "Permission revocation" : "Vault withdrawal"} ${result.status === "confirmed" ? "confirmed" : "submitted; wait for chain confirmation"}.`,
      );
      await refresh().catch(() =>
        setLoadError(
          "The authorisation was submitted, but the workspace could not refresh. Check its confirmation before activation.",
        ),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The authorisation outcome could not be verified. Refresh before retrying.",
      );
    } finally {
      mutation.current = false;
      setPending("");
      void load();
    }
  }
  const records = data?.strategies ?? [];
  const savedEditorStrategy = records.find(
    (item) => item.id === draftId.current,
  );
  const editorLocked =
    !!savedEditorStrategy && savedEditorStrategy.runtime.status !== "draft";
  function newAutomation() {
    setEditing(null);
    draftId.current = crypto.randomUUID();
    savedDefinition.current = "";
    expectedRevision.current = null;
    setSaveConflict(false);
    setDraft(createAutomationFormDraft(state));
    setError("");
    setNotice("");
    setSaveStatus("Changes save automatically");
  }
  const vaultRequests = new Map<
    string,
    NonNullable<AutomationList["vaultRequests"]>[number]
  >();
  for (const request of [...(data?.vaultRequests ?? [])].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  ))
    if (!vaultRequests.has(request.strategy_id))
      vaultRequests.set(request.strategy_id, request);
  const needsVaultReview =
    activationReview?.executionMode === "wallet" &&
    !data?.vaultRequests?.some(
      (request) =>
        request.strategy_id === activationReview.id &&
        request.summary.operation === "initialize" &&
        request.status === "confirmed",
    );
  const modeLabel = executionMode === "wallet" ? "Live" : "Demo";
  const Heading = view === "builder" ? "h2" : "h1";

  return (
    <section className="automation-panel" aria-labelledby={`${formId}-title`}>
      <div className="automation-heading">
        <div>
          <Heading id={`${formId}-title`}>
            {view === "builder"
              ? "Automations"
              : view === "activity"
                ? "Activity"
                : "Plans"}
          </Heading>
          <p>
            {view === "builder"
              ? "Set up a single trade or DCA with your own conditions and schedule."
              : view === "activity"
                ? "Trade results and updates from your automations."
                : "Review your automations, schedules and trading limits."}
          </p>
        </div>
        <button
          type="button"
          className="secondary automation-refresh"
          disabled={!!pending}
          onClick={() => void load()}
          aria-label="Refresh automations"
        >
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </div>
      {(error || loadError) && !setup && (
        <p
          ref={errorRef}
          tabIndex={-1}
          className="field-error automation-message"
          role="alert"
        >
          {error || loadError}
        </p>
      )}
      {notice && (
        <p className="automation-message automation-notice" role="status">
          {notice}
        </p>
      )}
      {view === "builder" && editorLocked && (
        <section className="automation-empty" aria-label="Saved automation">
          <h3>{savedEditorStrategy.definition.name}</h3>
          <p>
            This automation is{" "}
            {savedEditorStrategy.runtime.status === "armed"
              ? "waiting for its start condition"
              : savedEditorStrategy.runtime.status.replaceAll("_", " ")}
            . Its trading settings are locked. View its status in Plans or start
            a new automation.
          </p>
          <div className="automation-record-actions">
            <Link className="button" href="/plans">
              View in Plans
            </Link>
            <button type="button" className="secondary" onClick={newAutomation}>
              New automation
            </button>
          </div>
        </section>
      )}
      {view === "builder" && !editorLocked && (
        <form
          className="automation-form"
          onSubmit={save}
          aria-busy={pending === "save"}
        >
          <fieldset disabled={!!pending} className="automation-form-fields">
            <div className="automation-main-fields">
              <label className="automation-name">
                Strategy name
                <input
                  id={`${formId}-name`}
                  value={draft.name}
                  onChange={(event) => patch({ name: event.target.value })}
                  maxLength={80}
                  required
                  placeholder="Name this strategy"
                />
              </label>
              <SegmentedChoice
                label="Trade action"
                value={draft.kind}
                onChange={(kind) => patch({ kind })}
                options={[
                  { value: "buy", label: "Buy once" },
                  { value: "sell", label: "Sell once" },
                  { value: "dca", label: "DCA" },
                ]}
              />
            </div>
            <div className="automation-trade-fields">
              {draft.kind === "dca" && (
                <label>
                  Direction
                  <select
                    value={draft.direction}
                    onChange={(event) =>
                      patch({ direction: event.target.value as "buy" | "sell" })
                    }
                  >
                    <option value="buy">Buy</option>
                    <option value="sell">Sell</option>
                  </select>
                </label>
              )}
              <label>
                Trade token
                <select
                  value={draft.assetId}
                  onChange={(event) => patch({ assetId: event.target.value })}
                  required
                >
                  {targets.map((asset) => (
                    <option value={asset.id} key={asset.id}>
                      {asset.symbol} · {asset.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {draft.kind === "dca"
                  ? `Per installment · ${unit}`
                  : `Trade amount · ${unit}`}
                <input
                  inputMode="decimal"
                  value={draft.amount}
                  onChange={(event) => patch({ amount: event.target.value })}
                  required
                  placeholder="0.00"
                />
              </label>
              {draft.kind === "dca" && (
                <>
                  <label>
                    Cycle budget · {unit}
                    <input
                      inputMode="decimal"
                      value={draft.budget}
                      onChange={(event) =>
                        patch({ budget: event.target.value })
                      }
                      required
                      placeholder="Total to allocate"
                    />
                  </label>
                  <label>
                    Interval · minutes
                    <input
                      type="number"
                      min="1"
                      max="525600"
                      value={draft.intervalMinutes}
                      onChange={(event) =>
                        patch({ intervalMinutes: event.target.value })
                      }
                      required
                    />
                  </label>
                </>
              )}
            </div>
            <ConditionEditor
              slot="start"
              label="Wait for a start condition"
              group={draft.groups.start}
              assets={state.assets}
              disabled={!!pending}
              onChange={(group) => patchGroup("start", group)}
            />
            {draft.groups.start.enabled && (
              <div className="automation-trigger-options">
                <label>
                  Trigger behaviour
                  <select
                    value={draft.startMode}
                    onChange={(event) =>
                      patch({
                        startMode: event.target
                          .value as AutomationTrigger["mode"],
                      })
                    }
                  >
                    <option value="level">When the condition is true</option>
                    <option value="rising">When false changes to true</option>
                    <option value="falling">When true changes to false</option>
                  </select>
                </label>
                <label>
                  Must remain satisfied · seconds
                  <input
                    type="number"
                    min="0"
                    max="604800"
                    value={draft.sustainSeconds}
                    onChange={(event) =>
                      patch({ sustainSeconds: event.target.value })
                    }
                  />
                </label>
              </div>
            )}
            <details className="automation-advanced">
              <summary>
                Lifecycle and execution settings
                <ChevronDown size={17} aria-hidden="true" />
              </summary>
              <div className="automation-advanced-body">
                <ConditionEditor
                  slot="runWhile"
                  label="Trade only while conditions hold"
                  group={draft.groups.runWhile}
                  assets={state.assets}
                  disabled={!!pending}
                  onChange={(group) => patchGroup("runWhile", group)}
                />
                <ConditionEditor
                  slot="pause"
                  label="Pause when conditions match"
                  group={draft.groups.pause}
                  assets={state.assets}
                  disabled={!!pending}
                  onChange={(group) => patchGroup("pause", group)}
                />
                <ConditionEditor
                  slot="resume"
                  label="Resume an automatic pause"
                  group={draft.groups.resume}
                  assets={state.assets}
                  disabled={!!pending}
                  onChange={(group) => patchGroup("resume", group)}
                />
                <ConditionEditor
                  slot="stop"
                  label="Stop future trades when conditions match"
                  group={draft.groups.stop}
                  assets={state.assets}
                  disabled={!!pending}
                  onChange={(group) => patchGroup("stop", group)}
                />
                {canExit && (
                  <ConditionEditor
                    slot="exit"
                    label="Sell this strategy’s acquired position when conditions match"
                    group={draft.groups.exit}
                    assets={state.assets}
                    disabled={!!pending}
                    onChange={(group) => patchGroup("exit", group)}
                  />
                )}
                <div className="automation-settings-grid">
                  {draft.kind === "dca" && (
                    <label>
                      Maximum installments · optional
                      <input
                        type="number"
                        min="1"
                        max="100000"
                        value={draft.maxInstallments}
                        onChange={(event) =>
                          patch({ maxInstallments: event.target.value })
                        }
                        placeholder="Until the budget is spent"
                      />
                    </label>
                  )}
                  <label>
                    End date · UTC, optional
                    <input
                      type="datetime-local"
                      value={draft.expiresAt}
                      onChange={(event) =>
                        patch({ expiresAt: event.target.value })
                      }
                    />
                    <span className="automation-hint">
                      No expiry when left empty.
                    </span>
                  </label>
                  <label>
                    Maximum slippage · %
                    <input
                      inputMode="decimal"
                      value={draft.slippagePercent}
                      onChange={(event) =>
                        patch({ slippagePercent: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Maximum transaction fee · SOL
                    <input
                      inputMode="decimal"
                      value={draft.maxFeeSol}
                      onChange={(event) =>
                        patch({ maxFeeSol: event.target.value })
                      }
                    />
                  </label>
                </div>
                <label className="automation-check">
                  <input
                    type="checkbox"
                    checked={draft.repeat}
                    onChange={(event) =>
                      patch({ repeat: event.target.checked })
                    }
                  />
                  Repeat after a completed cycle
                </label>
                {draft.repeat && (
                  <div className="automation-trigger-options">
                    <label>
                      Maximum cycles · includes the first
                      <input
                        type="number"
                        min="2"
                        max="1000"
                        value={draft.maxCycles}
                        onChange={(event) =>
                          patch({ maxCycles: event.target.value })
                        }
                      />
                    </label>
                    <label>
                      Wait between cycles · minutes
                      <input
                        type="number"
                        min="1"
                        max="525600"
                        value={draft.cooldownMinutes}
                        onChange={(event) =>
                          patch({ cooldownMinutes: event.target.value })
                        }
                      />
                    </label>
                    <p className="automation-hint">
                      Each cycle uses the configured trade or DCA budget.
                      Authorisation covers the combined maximum allocation.
                    </p>
                  </div>
                )}
              </div>
            </details>
            <p className="automation-hint" role="status">
              {saveStatus}
            </p>
            <div className="automation-save-row">
              <p>
                {modeLabel} ·{" "}
                {executionMode === "wallet"
                  ? "Saving grants no trading permission. Review and fund the strategy vault before activation."
                  : "Trades are simulated using live observations. No wallet funds move."}
              </p>
              <div className="automation-save-actions">
                <button type="submit" disabled={!!pending || !targets.length}>
                  Activate
                </button>
                {saveConflict && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      const latest = currentData.current?.strategies.find(
                        (item) => item.id === draftId.current,
                      );
                      if (!latest) return;
                      expectedRevision.current = latest.revision;
                      savedDefinition.current = automationDefinitionFingerprint(
                        latest.definition,
                      );
                      setSaveConflict(false);
                      setDraft(
                        automationDraftFromDefinition(latest.definition, state),
                      );
                      setEditing(latest);
                    }}
                  >
                    Load saved version
                  </button>
                )}
                {draftReady && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={!!pending}
                    onClick={newAutomation}
                  >
                    New automation
                  </button>
                )}
              </div>
            </div>
          </fieldset>
        </form>
      )}
      {!data && !loadError && (
        <div className="automation-loading" role="status">
          <div />
          <div />
          <span>Loading automations…</span>
        </div>
      )}
      {data && view !== "activity" && (
        <div className="automation-strategies">
          {view === "builder" && records.length > 0 && (
            <h3>Saved automations</h3>
          )}
          {!records.length && (
            <div className="automation-empty">
              <h3>No automations yet</h3>
              <p>
                {view === "builder"
                  ? "Choose a single trade or DCA above. Changes save automatically; Activate opens a review."
                  : "Create a single trade or DCA to manage its schedule and limits here."}
              </p>
              {view === "plans" && (
                <Link
                  className="button secondary"
                  href="/rules?surface=actions"
                >
                  Create automation
                </Link>
              )}
            </div>
          )}
          {records.map((strategy) => (
            <article key={strategy.id} className="automation-strategy">
              <div className="automation-strategy-title">
                <div>
                  <h3>{strategy.definition.name}</h3>
                  <p>{actionSummary(strategy.definition, state)}</p>
                </div>
                <span
                  className="automation-status"
                  data-status={strategy.runtime.status}
                >
                  {strategy.runtime.status === "armed"
                    ? "Waiting for start"
                    : strategy.runtime.status}
                </span>
              </div>
              <dl className="automation-facts">
                <div>
                  <dt>Execution</dt>
                  <dd>
                    {strategy.executionMode === "wallet"
                      ? "Live · strategy vault"
                      : "Demo · simulated"}
                  </dd>
                </div>
                <div>
                  <dt>Maximum allocation</dt>
                  <dd>{budgetSummary(strategy.definition, state)}</dd>
                </div>
                <div>
                  <dt>Lifetime</dt>
                  <dd>
                    {strategy.definition.expiresAt
                      ? `Until ${time(strategy.definition.expiresAt)}`
                      : "No expiry"}
                  </dd>
                </div>
                <div>
                  <dt>
                    {strategy.definition.action.type === "dca"
                      ? "Next installment"
                      : "Next trade"}
                  </dt>
                  <dd>
                    {strategy.runtime.status === "armed"
                      ? "Waiting for start"
                      : strategy.runtime.status === "paused"
                        ? "Paused"
                        : strategy.runtime.nextDueAt &&
                            strategy.runtime.status === "running"
                          ? time(strategy.runtime.nextDueAt)
                          : "—"}
                  </dd>
                </div>
              </dl>
              {strategy.runtime.blockedReason && (
                <p className="automation-blocked" role="status">
                  {strategy.runtime.blockedReason}
                </p>
              )}
              {strategy.runtime.pendingIntent && (
                <p className="automation-hint">
                  Execution pending. A submitted transaction continues to
                  reconcile if you pause or stop.
                </p>
              )}
              {strategy.executionMode === "wallet" &&
                vaultRequests.get(strategy.id) && (
                  <div className="automation-vault-state" role="status">
                    <p>
                      Vault{" "}
                      {vaultRequests.get(strategy.id)!.summary.operation ===
                      "initialize"
                        ? "authorisation"
                        : vaultRequests.get(strategy.id)!.summary.operation ===
                            "revoke"
                          ? "revocation"
                          : "withdrawal"}{" "}
                      ·{" "}
                      {vaultRequests
                        .get(strategy.id)!
                        .status.replaceAll("_", " ")}
                    </p>
                    {vaultRequests.get(strategy.id)!.signature &&
                      /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(
                        vaultRequests.get(strategy.id)!.signature!,
                      ) && (
                        <a
                          href={`https://solscan.io/tx/${vaultRequests.get(strategy.id)!.signature}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          View transaction
                        </a>
                      )}
                    {vaultRequests.get(strategy.id)!.status === "failed" && (
                      <p className="automation-hint">
                        This vault operation failed. Review its transaction
                        before preparing another request.
                      </p>
                    )}
                  </div>
                )}
              <div className="automation-record-actions">
                {strategy.runtime.status === "draft" && (
                  <>
                    {view === "builder" && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={!!pending}
                        onClick={() => {
                          try {
                            setDraft(
                              automationDraftFromDefinition(
                                strategy.definition,
                                state,
                              ),
                            );
                            draftId.current = strategy.id;
                            expectedRevision.current = strategy.revision;
                            setSaveConflict(false);
                            savedDefinition.current =
                              automationDefinitionFingerprint(
                                strategy.definition,
                              );
                            setEditing(strategy);
                            setError("");
                            setNotice(
                              "Editing this automation. Changes save automatically.",
                            );
                            window.setTimeout(
                              () =>
                                document
                                  .getElementById(`${formId}-name`)
                                  ?.focus(),
                              0,
                            );
                          } catch (cause) {
                            setError(
                              cause instanceof Error
                                ? cause.message
                                : "This draft could not be loaded for editing.",
                            );
                          }
                        }}
                      >
                        Edit draft
                      </button>
                    )}
                    {strategy.executionMode === "wallet" && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={!!pending || !state.walletAddress}
                        onClick={() => void prepare(strategy)}
                      >
                        {pending === `${strategy.id}:prepare`
                          ? "Preparing…"
                          : "Authorise vault"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={
                        !!pending ||
                        (strategy.executionMode === "wallet" &&
                          (!state.walletAddress ||
                            ["submitted", "outcome_unknown"].includes(
                              vaultRequests.get(strategy.id)?.status || "",
                            )))
                      }
                      onClick={async () => {
                        if (
                          view === "builder" &&
                          draftId.current === strategy.id
                        ) {
                          const latest = await persistDraft();
                          if (latest) {
                            setError("");
                            setActivationReview(latest);
                          } else
                            setError(
                              "Sync your latest changes before activation.",
                            );
                        } else {
                          setError("");
                          setActivationReview(strategy);
                        }
                      }}
                    >
                      <Play size={15} aria-hidden="true" />
                      Activate
                    </button>
                  </>
                )}
                {["armed", "running"].includes(strategy.runtime.status) && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={!!pending}
                    onClick={() =>
                      void command(
                        {
                          type: "pause",
                          id: strategy.id,
                          revision: strategy.revision,
                        },
                        `${strategy.id}:pause`,
                      )
                    }
                  >
                    <Pause size={15} aria-hidden="true" />
                    Pause
                  </button>
                )}
                {strategy.runtime.status === "paused" && (
                  <button
                    type="button"
                    disabled={!!pending}
                    onClick={() =>
                      void command(
                        {
                          type: "resume",
                          id: strategy.id,
                          revision: strategy.revision,
                        },
                        `${strategy.id}:resume`,
                      )
                    }
                  >
                    <Play size={15} aria-hidden="true" />
                    Resume
                  </button>
                )}
                {["armed", "running", "paused"].includes(
                  strategy.runtime.status,
                ) && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={!!pending}
                    onClick={() =>
                      setConfirmControl({ strategy, type: "stop" })
                    }
                  >
                    <Square size={15} aria-hidden="true" />
                    Stop future trades
                  </button>
                )}
                {BigInt(strategy.runtime.positionAtomic) > 0n && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={!!pending}
                    onClick={() =>
                      setConfirmControl({ strategy, type: "exit" })
                    }
                  >
                    <ArrowUpRight size={15} aria-hidden="true" />
                    Exit acquired position
                  </button>
                )}
                {strategy.executionMode === "wallet" && (
                  <>
                    <button
                      type="button"
                      className="secondary"
                      disabled={!!pending || !state.walletAddress}
                      onClick={() => void prepare(strategy, "revoke")}
                    >
                      Revoke vault permission
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={!!pending || !state.walletAddress}
                      onClick={() => {
                        setWithdrawalAmount("");
                        setError("");
                        setWithdrawal({ strategy, operation: "withdraw_usdc" });
                      }}
                    >
                      Withdraw USDC
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={!!pending || !state.walletAddress}
                      onClick={() => {
                        setWithdrawalAmount("");
                        setError("");
                        setWithdrawal({
                          strategy,
                          operation: "withdraw_token",
                        });
                      }}
                    >
                      Withdraw{" "}
                      {state.assets.find(
                        (asset) =>
                          asset.id === strategy.definition.action.assetId,
                      )?.symbol || "tokens"}
                    </button>
                  </>
                )}
              </div>
              {strategy.executionMode === "wallet" &&
                strategy.runtime.status === "draft" &&
                !state.walletAddress && (
                  <p className="automation-hint">
                    Verify your wallet in the shared header to authorise this
                    strategy.
                  </p>
                )}
            </article>
          ))}
        </div>
      )}
      {data && view === "activity" && (
        <div className="automation-activity">
          {!data.events.length && !data.intents.length ? (
            <div className="automation-empty">
              <h3>No automation activity yet</h3>
              <p>
                Active strategies record lifecycle changes and each attempted
                trade here.
              </p>
            </div>
          ) : (
            <>
              <h3>Trade executions</h3>
              {!data.intents.length && (
                <p className="automation-hint">
                  No trades have been scheduled yet. Strategy changes appear in
                  the lifecycle history below.
                </p>
              )}
              {data.intents.map((intent) => (
                <div className="automation-activity-row" key={intent.id}>
                  {intent.payload.kind === "buy" ? (
                    <ArrowDownLeft size={18} aria-hidden="true" />
                  ) : (
                    <ArrowUpRight size={18} aria-hidden="true" />
                  )}
                  <div>
                    <strong>
                      {records.find(
                        (strategy) => strategy.id === intent.strategy_id,
                      )?.definition.name || "Strategy"}
                    </strong>
                    <p>
                      {intent.payload.kind === "buy" ? "Buy" : "Sell"} ·{" "}
                      {intent.payload.reason} ·{" "}
                      {intent.result?.simulated ||
                      records.find(
                        (strategy) => strategy.id === intent.strategy_id,
                      )?.executionMode === "paper"
                        ? "Demo simulation"
                        : "Live execution"}
                    </p>
                    {intent.result?.reason && (
                      <p className="automation-hint">{intent.result.reason}</p>
                    )}
                  </div>
                  <span className="automation-status">{intent.status}</span>
                  <time dateTime={intent.created_at}>
                    {time(intent.created_at)}
                  </time>
                </div>
              ))}
              <h3>Lifecycle history</h3>
              {data.events.map((event) => (
                <div className="automation-event" key={String(event.id)}>
                  <p>
                    {event.message
                      .replace(/\barming\b/gi, "activation")
                      .replace(/\barmed\b/gi, "activated")
                      .replace(/\barm\b/gi, "activate")}
                  </p>
                  <time dateTime={event.created_at}>
                    {time(event.created_at)}
                  </time>
                </div>
              ))}
            </>
          )}
        </div>
      )}
      {activationReview && (
        <Modal
          title="Activate automation"
          onClose={() => setActivationReview(null)}
          preventClose={!!pending}
          error={error}
        >
          <p className="automation-review-intro">
            {actionSummary(activationReview.definition, state)}
          </p>
          <dl className="automation-review-facts">
            <div>
              <dt>Mode</dt>
              <dd>
                {activationReview.executionMode === "wallet"
                  ? "Live · real funds"
                  : "Demo · simulated trades"}
              </dd>
            </div>
            <div>
              <dt>Maximum allocation</dt>
              <dd>{budgetSummary(activationReview.definition, state)}</dd>
            </div>
          </dl>
          <p className="automation-hint">
            {activationReview.executionMode === "wallet"
              ? "Review and authorise the vault before activating real trading. Saving changes grants no trading permission."
              : "Activation starts monitoring your conditions. Any resulting trades are simulated."}
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="secondary"
              disabled={!!pending}
              onClick={() => setActivationReview(null)}
            >
              Keep editing
            </button>
            <button
              type="button"
              disabled={
                !!pending ||
                (activationReview.executionMode === "wallet" &&
                  !state.walletAddress)
              }
              onClick={async () => {
                const strategy = activationReview;
                if (needsVaultReview) {
                  setActivationReview(null);
                  await prepare(strategy);
                } else if (
                  await command(
                    {
                      type: "arm",
                      id: strategy.id,
                      revision: strategy.revision,
                    },
                    `${strategy.id}:arm`,
                  )
                ) {
                  setActivationReview(null);
                  setNotice("Automation activated.");
                  router.push("/plans");
                }
              }}
            >
              {pending
                ? "Activating…"
                : needsVaultReview
                  ? "Review vault authorisation"
                  : activationReview.executionMode === "wallet"
                    ? "Activate Live"
                    : "Activate Demo"}
            </button>
          </div>
        </Modal>
      )}
      {setup && (
        <Modal
          title={
            setup.prepared.summary.operation === "initialize"
              ? "Authorise unattended trading"
              : setup.prepared.summary.operation === "revoke"
                ? "Revoke vault trading permission"
                : "Withdraw from your strategy vault"
          }
          onClose={() => {
            if (pending) return false;
            setSetup(null);
            setError("");
          }}
          preventClose={!!pending}
          error={error}
          className="automation-vault-review"
        >
          <p className="automation-review-intro">
            {setup.prepared.summary.operation === "initialize"
              ? "Review this allocation before signing. After confirmation and activation, the server can trade within the vault’s permissions while your browser is closed."
              : setup.prepared.summary.operation === "revoke"
                ? "This owner-signed transaction revokes the executor’s trading permission. Previously submitted trades may settle before revocation confirms."
                : "This owner-signed transaction returns the specified assets from your vault to your verified wallet. Trading permission must be revoked first."}
          </p>
          <dl className="automation-review-facts">
            <div>
              <dt>Strategy</dt>
              <dd>{setup.strategy.definition.name}</dd>
            </div>
            <div>
              <dt>Action</dt>
              <dd>{actionSummary(setup.strategy.definition, state)}</dd>
            </div>
            <div>
              <dt>
                {setup.prepared.summary.operation.startsWith("withdraw")
                  ? "Withdrawal amount"
                  : "Maximum input allocation"}
              </dt>
              <dd>
                {setup.prepared.summary.operation === "revoke"
                  ? "No funds transferred"
                  : `${automationAmountLabel(setup.prepared.summary.inputAmountAtomic, setup.prepared.summary.inputDecimals)} ${setup.prepared.summary.inputSymbol}`}
              </dd>
            </div>
            <div>
              <dt>Slippage limit</dt>
              <dd>
                {number(
                  new Exact(setup.prepared.summary.slippageBps)
                    .div(100)
                    .toFixed(),
                  2,
                )}
                %
              </dd>
            </div>
            <div>
              <dt>Permission lifetime</dt>
              <dd>
                {setup.prepared.summary.expiresAt
                  ? time(setup.prepared.summary.expiresAt)
                  : "No expiry · revoke from your vault"}
              </dd>
            </div>
            <div>
              <dt>Your strategy vault</dt>
              <dd className="automation-address">
                {setup.prepared.vaultAddress}
              </dd>
            </div>
          </dl>
          <p className="automation-hint">
            {setup.prepared.summary.operation === "initialize"
              ? "Signing grants trading authority and transfers the displayed allocation. Saving a draft or signing in grants no spending permission."
              : "Only your verified owner wallet can authorise this operation. Confirm the operation and amount in your wallet."}
          </p>
          {setup.prepared.summary.operation === "initialize" && (
            <p className="automation-hint">
              Network fees and account rent also require SOL.
            </p>
          )}
          <label className="automation-wallet-choice">
            Wallet
            <select
              value={selectedWallet}
              disabled={!!pending}
              onChange={(event) => setSelectedWallet(event.target.value)}
            >
              <option value="">Choose your verified wallet</option>
              {wallets.map((wallet) => (
                <option key={wallet.name} value={wallet.name}>
                  {wallet.name}
                </option>
              ))}
            </select>
          </label>
          <p className="automation-hint">
            Expected owner: {shortAddress(state.walletAddress || "")}
          </p>
          <div className="automation-record-actions">
            <button
              type="button"
              disabled={!!pending || !selectedWallet}
              onClick={() => void approveVault()}
            >
              {pending
                ? "Awaiting wallet and submission…"
                : setup.prepared.summary.operation === "initialize"
                  ? "Approve strategy allocation"
                  : setup.prepared.summary.operation === "revoke"
                    ? "Sign permission revocation"
                    : "Sign vault withdrawal"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={!!pending}
              onClick={() => {
                setSetup(null);
                setError("");
              }}
            >
              Cancel
            </button>
          </div>
        </Modal>
      )}
      {withdrawal && (
        <Modal
          title="Withdraw vault funds"
          onClose={() => {
            if (pending) return false;
            setWithdrawal(null);
            setError("");
          }}
          preventClose={!!pending}
          error={error}
          className="automation-vault-review"
        >
          <p className="automation-review-intro">
            Revoke this vault’s trading permission before withdrawing. Enter the
            amount to return to your verified wallet; your wallet will review
            the transaction before signing.
          </p>
          <label className="automation-wallet-choice">
            Amount ·{" "}
            {withdrawal.operation === "withdraw_usdc"
              ? "USDC"
              : state.assets.find(
                  (asset) =>
                    asset.id === withdrawal.strategy.definition.action.assetId,
                )?.symbol || "tokens"}
            <input
              inputMode="decimal"
              value={withdrawalAmount}
              disabled={!!pending}
              onChange={(event) => setWithdrawalAmount(event.target.value)}
              autoFocus
            />
          </label>
          <div className="automation-record-actions">
            <button
              type="button"
              disabled={!!pending || !withdrawalAmount}
              onClick={() => {
                try {
                  const decimals =
                    withdrawal.operation === "withdraw_usdc"
                      ? 6
                      : state.assets.find(
                          (asset) =>
                            asset.id ===
                            withdrawal.strategy.definition.action.assetId,
                        )?.decimals;
                  if (decimals === undefined)
                    throw new Error(
                      "Token metadata is unavailable. Refresh the workspace before withdrawing.",
                    );
                  const amountAtomic = automationHumanToAtomic(
                    withdrawalAmount,
                    decimals,
                  );
                  void prepare(
                    withdrawal.strategy,
                    withdrawal.operation,
                    amountAtomic,
                  );
                } catch (cause) {
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "Enter a valid withdrawal amount.",
                  );
                }
              }}
            >
              {pending ? "Preparing…" : "Review withdrawal"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={!!pending}
              onClick={() => {
                setWithdrawal(null);
                setError("");
              }}
            >
              Cancel
            </button>
          </div>
        </Modal>
      )}
      {confirmControl && (
        <Modal
          title={
            confirmControl.type === "stop"
              ? "Stop future trades?"
              : "Exit this strategy’s position?"
          }
          onClose={() => {
            if (pending) return false;
            setConfirmControl(null);
          }}
          preventClose={!!pending}
          error={error}
        >
          <p>
            {confirmControl.type === "stop"
              ? "Future unsent trades will stop. Acquired holdings remain in place, and transactions already submitted will still reconcile."
              : "This schedules a sale of the holdings acquired by this strategy and stops future purchases. It does not sell unrelated wallet holdings."}
          </p>
          <div className="automation-record-actions">
            <button
              type="button"
              disabled={!!pending}
              onClick={async () => {
                const current = confirmControl;
                if (
                  await command(
                    {
                      type: current.type,
                      id: current.strategy.id,
                      revision: current.strategy.revision,
                    },
                    `${current.strategy.id}:${current.type}`,
                  )
                )
                  setConfirmControl(null);
              }}
            >
              {pending
                ? "Updating…"
                : confirmControl.type === "stop"
                  ? "Stop future trades"
                  : "Schedule position exit"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={!!pending}
              onClick={() => setConfirmControl(null)}
            >
              Keep strategy
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
