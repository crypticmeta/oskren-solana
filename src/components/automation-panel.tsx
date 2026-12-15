"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import Decimal from "decimal.js";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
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
  automationPredicateSchema,
  type AutomationDefinition,
  type AutomationIntent,
  type AutomationPredicate,
  type AutomationRuntime,
  type AutomationTrigger,
} from "@/core/automation";
import type { Command } from "@/client/use-workspace";
import type { TokenSearchResult } from "@/client/token-search-types";
import { availableTradeBalances } from "@/client/trade-balances";
import { activationStatusCopy } from "@/client/activation-status";
import { tradeAssetDisplay } from "@/client/asset-display";
import { TokenPicker } from "./token-picker";
import { jsonRequest } from "@/client/use-workspace";
import {
  detectWallets,
  signSwapTransaction,
  subscribeWallets,
  type WalletDescriptor,
} from "@/client/wallet";
import { number, shortAddress, time } from "@/client/format";
import { exactPrice, usdcAmount } from "@/core/money";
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
import { ExecutionReserveLine, ExecutionBudgetPanel } from "./execution-budget";

interface StrategyRecord {
  sourcePlanId?: string;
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
    activation?: {
      revision: number;
      status: "pending" | "activated" | "cancelled";
      error?: string | null;
    };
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
    executionBudgetLamports?: string;
    executionBudgetId?: string;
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
  if (amount.lte(0)) throw new Error("Enter an amount greater than zero.");
  if (amount.gt("18446744073709551615"))
    throw new Error(
      "This amount exceeds the token limit. Enter a smaller amount.",
    );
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
export type AutomationSetupStep = 0 | 1 | 2;
export function automationSetupStep(value: unknown): AutomationSetupStep {
  return value === 1 || value === 2 ? value : 0;
}
export function automationVaultTransferDisplay(
  definition: AutomationDefinition,
  operation: "initialize" | "revoke" | "withdraw_usdc" | "withdraw_token",
  state: Pick<AppState, "assets">,
  fallbackSymbol = "tokens",
) {
  const action = definition.action;
  const direction = action.type === "dca" ? action.direction : action.type;
  const transfersTradeToken =
    operation === "withdraw_token" ||
    (operation === "initialize" && direction === "sell");
  if (!transfersTradeToken) return { symbol: "USDC", note: undefined };
  const asset = state.assets.find((asset) => asset.id === action.assetId);
  if (!asset) return { symbol: fallbackSymbol, note: undefined };
  const display = tradeAssetDisplay(asset);
  return {
    symbol: display.symbol,
    note: display.isWrappedSol
      ? operation === "withdraw_token"
        ? "Returned as wrapped SOL in your wallet."
        : "Only your wrapped SOL balance funds this allocation. Native SOL for network fees is separate."
      : undefined,
  };
}

export function automationSetupName(
  draft: AutomationFormDraft,
  state: Pick<AppState, "assets">,
): string {
  const direction = draft.kind === "dca" ? draft.direction : draft.kind;
  const asset = state.assets.find((asset) => asset.id === draft.assetId);
  const symbol = asset ? tradeAssetDisplay(asset).symbol : "token";
  return (
    draft.name.trim() ||
    `${draft.kind === "dca" ? "DCA " : ""}${direction === "buy" ? "Buy" : "Sell"} ${symbol}`
  );
}
export function automationSetupDefinition(
  draft: AutomationFormDraft,
  state: Pick<AppState, "assets">,
): AutomationDefinition {
  return automationDefinitionFromDraft(
    { ...draft, name: automationSetupName(draft, state) },
    state,
  );
}
export function automationConditionIssue(draft: AutomationFormDraft): {
  slot: ConditionSlot;
  index: number;
  field: "threshold" | "after" | "before";
  message: string;
} | null {
  const labels = {
    start: "Start",
    runWhile: "Trade while",
    pause: "Pause",
    resume: "Resume",
    stop: "Stop",
    exit: "Exit",
  };
  for (const slot of slots) {
    if (!draft.groups[slot].enabled) continue;
    for (const [index, condition] of draft.groups[slot].conditions.entries()) {
      try {
        if (
          automationPredicateSchema.safeParse(conditionFromDraft(condition))
            .success
        )
          continue;
      } catch {
        /* Invalid raw dates are reported beside the relevant visible control. */
      }
      let field: "threshold" | "after" | "before" = "threshold";
      let message =
        condition.kind === "price"
          ? "Enter a price greater than zero."
          : "Enter a valid number for the threshold.";
      if (condition.kind === "schedule") {
        field = "after";
        if (condition.after) {
          try {
            utcInput(condition.after);
            field = "before";
          } catch {
            field = "after";
          }
        } else if (condition.before) field = "before";
        message =
          condition.after || condition.before
            ? "Enter a valid UTC time window with the end after the start."
            : "Choose a start or end time for this window.";
      }
      return {
        slot,
        index,
        field,
        message: `${labels[slot]} condition ${index + 1}: ${message}`,
      };
    }
  }
  return null;
}

export function automationSetupIssue(
  draft: AutomationFormDraft,
  state: Pick<AppState, "assets">,
  step: AutomationSetupStep,
): string | null {
  try {
    const defaults = createAutomationFormDraft(state);
    if (step === 0) {
      const asset = state.assets.find(
        (item) => item.id === draft.assetId && item.canSell && item.mint,
      );
      if (!asset) return "Trade token: choose a supported token.";
      const decimals =
        (draft.kind === "dca" ? draft.direction : draft.kind) === "buy"
          ? 6
          : asset.decimals;
      try {
        automationHumanToAtomic(draft.amount, decimals);
      } catch (cause) {
        return `Trade amount: ${cause instanceof Error ? cause.message : "Enter an amount."}`;
      }
      if (draft.kind === "dca") {
        try {
          automationHumanToAtomic(draft.budget, decimals);
        } catch (cause) {
          return `Total budget: ${cause instanceof Error ? cause.message : "Enter a budget."}`;
        }
        if (new Exact(draft.budget).lt(draft.amount))
          return "Total budget must cover at least one trade.";
        if (
          !/^\d+$/.test(draft.intervalMinutes) ||
          Number(draft.intervalMinutes) < 1 ||
          Number(draft.intervalMinutes) > 525600
        )
          return "Interval: enter whole minutes between 1 and 525600.";
      }
    }
    if (step !== 0) {
      const problem = automationConditionIssue(draft);
      if (problem) return problem.message;
    }
    automationSetupDefinition(
      step === 0
        ? {
            ...draft,
            groups: defaults.groups,
            startMode: "level",
            sustainSeconds: "0",
            expiresAt: "",
            repeat: false,
            slippagePercent: defaults.slippagePercent,
            maxFeeSol: defaults.maxFeeSol,
            maxInstallments: "",
          }
        : draft,
      state,
    );
    return null;
  } catch (cause) {
    return cause instanceof Error
      ? cause.message
      : "Check this step before continuing.";
  }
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
  const unit =
    direction === "buy"
      ? "USDC"
      : asset
        ? tradeAssetDisplay(asset).symbol
        : "tokens";
  const amount = automationAmountLabel(
    action.type === "dca" ? action.installmentAtomic : action.amountAtomic,
    direction === "buy" ? 6 : (asset?.decimals ?? 0),
  );
  const trade =
    direction === "buy"
      ? `Buy ${asset ? tradeAssetDisplay(asset).symbol : action.assetId} with ${amount} USDC`
      : `Sell ${amount} ${unit} for USDC`;
  return `${trade}${action.type === "dca" ? ` every ${action.intervalSeconds / 60} min` : definition.repeat ? " per cycle" : ""}`;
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
  return `${automationAmountLabel(total, direction === "buy" ? 6 : (asset?.decimals ?? 0))} ${direction === "buy" ? "USDC" : asset ? tradeAssetDisplay(asset).symbol : "tokens"}`;
}

export function automationTriggerSummary(
  predicate: AutomationPredicate,
  state: Pick<AppState, "assets">,
): string {
  const operator = (value: "gte" | "lte" | "gt" | "lt") =>
    ({ gte: "at or above", lte: "at or below", gt: "above", lt: "below" })[
      value
    ];
  if ("conditions" in predicate)
    return `(${predicate.conditions.map((item) => automationTriggerSummary(item, state)).join(predicate.type === "and" ? " and " : " or ")})`;
  if (predicate.type === "not")
    return `Not (${automationTriggerSummary(predicate.condition, state)})`;
  if (predicate.type === "flow_action")
    return "Conditions from the visual editor for this action";
  if (predicate.type === "price")
    return `${state.assets.find((asset) => asset.id === predicate.assetId)?.symbol || predicate.assetId} ${operator(predicate.operator)} ${exactPrice(predicate.threshold)}`;
  if (predicate.type === "schedule")
    return [
      predicate.after ? `From ${predicate.after} UTC` : "",
      predicate.before ? `Before ${predicate.before} UTC` : "",
      predicate.weekdays ? `UTC weekdays ${predicate.weekdays.join(", ")}` : "",
      predicate.startMinuteUtc !== undefined
        ? `From minute ${predicate.startMinuteUtc} UTC`
        : "",
      predicate.endMinuteUtc !== undefined
        ? `Before minute ${predicate.endMinuteUtc} UTC`
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
  if (predicate.type === "metric") {
    const labels = {
      marketCapUsd: "Market cap",
      volume24hUsd: "24-hour volume",
      liquidityUsd: "Liquidity",
      strategyPnlPct: "Strategy P&L",
    };
    const symbol = predicate.assetId
      ? state.assets.find((asset) => asset.id === predicate.assetId)?.symbol
      : undefined;
    return `${symbol ? `${symbol} ` : ""}${labels[predicate.metric]} ${operator(predicate.operator)} ${predicate.metric === "strategyPnlPct" ? `${exactPrice(predicate.threshold).replace("$", "")}%` : exactPrice(predicate.threshold)}`;
  }
  if (predicate.type === "price_change")
    return `Price change over ${predicate.windowSeconds} seconds ${operator(predicate.operator)} ${exactPrice(predicate.threshold).replace("$", "")}%`;
  const exhaustive: never = predicate;
  return exhaustive;
}
export function automationStartSummary(
  definition: AutomationDefinition,
  state: Pick<AppState, "assets">,
): string {
  const start = definition.start;
  if (!start) return "After activation";
  const transition =
    start.mode === "rising"
      ? " · When false changes to true"
      : start.mode === "falling"
        ? " · When true changes to false"
        : "";
  return `${automationTriggerSummary(start.condition, state)}${transition}${start.sustainSeconds ? ` · Must hold for ${start.sustainSeconds} seconds` : ""}`;
}
export function automationScheduleSummary(
  definition: AutomationDefinition,
): string {
  const details = [
    definition.expiresAt ? `Until ${definition.expiresAt} UTC` : "No expiry",
  ];
  if (definition.action.type === "dca")
    details.push(
      definition.action.maxInstallments
        ? `Up to ${definition.action.maxInstallments} trades${definition.repeat ? " per cycle" : ""}`
        : `Until the budget is spent${definition.repeat ? " each cycle" : ""}`,
    );
  if (definition.repeat)
    details.push(
      `Up to ${definition.repeat.maxCycles} cycles`,
      `${definition.repeat.cooldownSeconds / 60} min between cycles`,
    );
  else if (definition.action.type !== "dca") details.push("Runs once");
  return details.join(" · ");
}

export function automationLifecycleSummary(
  definition: AutomationDefinition,
  state: Pick<AppState, "assets">,
): string[] {
  const rows: string[] = [];
  if (definition.runWhile)
    rows.push(
      `Trade only while ${automationTriggerSummary(definition.runWhile, state)}`,
    );
  for (const slot of ["pause", "resume", "stop", "exit"] as const) {
    const trigger = definition[slot];
    if (trigger)
      rows.push(
        `${{ pause: "Pause", resume: "Resume", stop: "Stop future trades", exit: "Sell acquired position" }[slot]}: ${automationTriggerSummary(trigger.condition, state)}${trigger.mode !== "level" ? ` · ${trigger.mode === "rising" ? "False to true" : "True to false"}` : ""}${trigger.sustainSeconds ? ` · Hold ${trigger.sustainSeconds} seconds` : ""}`,
      );
  }
  return rows;
}

function ConditionEditor({
  slot,
  label,
  group,
  assets,
  disabled,
  toggle = true,
  onChange,
}: {
  slot: ConditionSlot;
  label: string;
  group: AutomationConditionGroupDraft;
  assets: AppState["assets"];
  disabled: boolean;
  toggle?: boolean;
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
    <fieldset
      className="automation-condition-group"
      data-condition-slot={slot}
      disabled={disabled}
    >
      <legend>
        {toggle ? (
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
        ) : (
          <span className="sr-only">{label}</span>
        )}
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
            <div
              className="automation-condition-row"
              data-condition-index={index}
              key={`${slot}-${index}`}
            >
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
                      data-condition-field="after"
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
                      data-condition-field="before"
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
                      data-condition-threshold
                      data-condition-field="threshold"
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

function sellSelectionIssue(
  draft: AutomationFormDraft,
  balances: Record<string, string>,
) {
  return (draft.kind === "sell" ||
    (draft.kind === "dca" && draft.direction === "sell")) &&
    !balances[draft.assetId]
    ? "Trade token: choose a token with an available balance to sell."
    : null;
}

export function AutomationPanel({
  state,
  executionMode,
  view,
  refresh,
  workspaceCommand,
}: {
  workspaceCommand?: (
    value: Command,
    onSuccess?: (state: AppState) => void,
  ) => Promise<boolean>;
  state: AppState;
  executionMode: "paper" | "wallet";
  view: "builder" | "plans" | "activity";
  refresh: () => Promise<unknown>;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const requestedDraft = params.get("automation");
  const loadedDraft = useRef("");
  const [data, setData] = useState<AutomationList | null>(null);
  const [draft, setDraft] = useState(() => createAutomationFormDraft(state));
  const [editing, setEditing] = useState<StrategyRecord | null>(null);
  const [pending, setPending] = useState("");
  const [step, setStep] = useState<AutomationSetupStep>(0);
  const currentStep = useRef(step);
  currentStep.current = step;
  const [stepDirection, setStepDirection] = useState("forward");
  const [stepIssue, setStepIssue] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [permissionLocked, setPermissionLocked] = useState(false);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const invalidControl = useRef<HTMLElement | null>(null);
  const [saveStatus, setSaveStatus] = useState("Changes save automatically");
  const [draftReady, setDraftReady] = useState(false);
  const [recoveredKey, setRecoveredKey] = useState("");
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
    scope: string;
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
  const activationInFlight = useRef(false);
  const viewedSetupSteps = useRef(new Set<string>());
  const [selectedDraftId, setSelectedDraftId] = useState("");
  const workspaceScope = useRef("");
  workspaceScope.current = `${state.ownerId}:${executionMode}:${state.walletAddress || ""}`;
  useEffect(() => {
    setSetup(null);
    setActivationReview(null);
    setWithdrawal(null);
    setNotice("");
    setError("");
  }, [state.ownerId, executionMode, state.walletAddress]);
  const revision = useRef(0);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const formId = useId();
  const target = state.assets.find((asset) => asset.id === draft.assetId);
  const direction = draft.kind === "dca" ? draft.direction : draft.kind;
  const unit =
    direction === "buy"
      ? "USDC"
      : target
        ? tradeAssetDisplay(target).symbol
        : "tokens";
  const canExit = direction === "buy";
  const selectionScope = useRef("");
  selectionScope.current = `${draftKey}:${draftId.current}`;
  const sellBalances = useMemo(
    () => availableTradeBalances(state, executionMode),
    [state, executionMode],
  );
  async function selectTradeToken(
    assetId: string,
    token?: TokenSearchResult,
    context?: { signal: AbortSignal },
  ) {
    const scope = selectionScope.current;
    if (activationInFlight.current) return;
    let next = state;
    if (!state.assets.some((asset) => asset.id === assetId)) {
      if (
        !token?.mint ||
        !workspaceCommand ||
        !(await workspaceCommand(
          { type: "registerToken", mint: token.mint },
          (saved) => {
            next = saved;
          },
        ))
      )
        throw new Error("Token registration failed");
    }
    if (
      context?.signal.aborted ||
      scope !== selectionScope.current ||
      scope !== `${draftKey}:${draftId.current}` ||
      activationInFlight.current
    )
      return;
    const asset = next.assets.find((asset) => asset.id === assetId);
    if (
      !asset?.canSell ||
      !asset.mint ||
      asset.id === "usd-coin" ||
      (direction === "sell" && !sellBalances[assetId])
    )
      throw new Error("This token is not available for this trade.");
    patch({ assetId });
  }
  const targets = state.assets.filter(
    (asset) => asset.canSell && asset.mint && asset.id !== "usd-coin",
  );

  const load = useCallback(async () => {
    const current = ++revision.current;
    const scope = workspaceScope.current;
    try {
      const next = await jsonRequest<AutomationList>(
        `/api/automations?mode=${executionMode}`,
        {
          signal: AbortSignal.timeout(10000),
        },
      );
      if (
        alive.current &&
        scope === workspaceScope.current &&
        current === revision.current &&
        !mutation.current
      ) {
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
      if (
        alive.current &&
        scope === workspaceScope.current &&
        current === revision.current &&
        !mutation.current
      )
        setLoadError(
          cause instanceof Error
            ? cause.message
            : "Strategies could not be loaded. Try refreshing.",
        );
    }
  }, [executionMode]);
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
  function clearStepIssue() {
    const field = invalidControl.current;
    if (field) {
      field.removeAttribute("aria-invalid");
      const described = (field.getAttribute("aria-describedby") || "")
        .split(/\s+/)
        .filter((id) => id && id !== `${formId}-step-error`);
      if (described.length)
        field.setAttribute("aria-describedby", described.join(" "));
      else field.removeAttribute("aria-describedby");
      invalidControl.current = null;
    }
    setStepIssue("");
  }
  function patch(values: Partial<AutomationFormDraft>) {
    if (activationInFlight.current) return;
    clearStepIssue();
    setDraft((current) => {
      const next = { ...current, ...values };
      if (
        (next.kind === "sell" ||
          (next.kind === "dca" && next.direction === "sell")) &&
        !sellBalances[next.assetId]
      )
        next.assetId = "";
      return next;
    });
  }
  function patchGroup(
    slot: ConditionSlot,
    group: AutomationConditionGroupDraft,
  ) {
    if (activationInFlight.current) return;
    clearStepIssue();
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
    const scope = workspaceScope.current;
    mutation.current = true;
    ++revision.current;
    setPending(key);
    setError("");
    setNotice("");
    try {
      const next = await jsonRequest<AutomationList>(
        `/api/automations?mode=${executionMode}`,
        {
          method: "POST",
          body: JSON.stringify({ ...body, mode: executionMode }),
          signal: AbortSignal.timeout(20000),
        },
      );
      if (scope !== workspaceScope.current) return false;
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
    if (view !== "builder") {
      setRecoveredKey("");
      return;
    }
    setDraftReady(false);
    savedDefinition.current = "";
    expectedRevision.current = null;
    setSaveConflict(false);
    setEditing(null);
    setActivationReview(null);
    loadedDraft.current = "";
    setSelectedDraftId("");
    setPermissionLocked(false);
    setStep(0);
    setStepIssue("");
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
          let recoveredStep = automationSetupStep(stored.step);
          if (recoveredStep > 0 && automationSetupIssue(candidate, state, 0))
            recoveredStep = 0;
          else if (
            recoveredStep > 1 &&
            automationSetupIssue(candidate, state, 1)
          )
            recoveredStep = 1;
          setStep(recoveredStep);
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
    setRecoveredKey(draftKey);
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
          step,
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
  }, [draft, draftReady, draftKey, view, step]);

  useEffect(() => {
    if (
      view !== "builder" ||
      !data ||
      !draftReady ||
      !requestedDraft ||
      loadedDraft.current === requestedDraft
    )
      return;
    const saved = data.strategies.find((item) => item.id === requestedDraft);
    loadedDraft.current = requestedDraft;
    if (!saved || saved.executionMode !== executionMode) {
      setError(
        "This automation is unavailable in the selected account or mode.",
      );
      return;
    }
    if (saved.sourcePlanId) {
      draftId.current = saved.id;
      expectedRevision.current = saved.revision;
      setEditing(saved);
      setSelectedDraftId(saved.id);
      setPermissionLocked(true);
      setError(
        "This allocation belongs to a visual plan. Use its parent plan to review or copy the configuration.",
      );
      return;
    }
    try {
      draftId.current = saved.id;
      expectedRevision.current = saved.revision;
      savedDefinition.current = automationDefinitionFingerprint(
        saved.definition,
      );
      setEditing(saved);
      setDraft(automationDraftFromDefinition(saved.definition, state));
      setSelectedDraftId(saved.id);
      setStep(2);
      setStepIssue("");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "This automation could not be opened.",
      );
    }
  }, [data, draftReady, requestedDraft, view, executionMode]);

  async function persistDraft(): Promise<StrategyRecord | null> {
    while (saveFlight.current) await saveFlight.current;
    if (!draftReady || mutation.current || saveConflict) return null;
    let definition: AutomationDefinition;
    try {
      definition = automationSetupDefinition(currentDraft.current, state);
    } catch {
      return null;
    }
    const encoded = automationDefinitionFingerprint(definition);
    const existing = currentData.current?.strategies.find(
      (item) => item.id === draftId.current,
    );
    if (!existing && expectedRevision.current !== null) {
      setSaveConflict(true);
      setSaveStatus(
        "This saved automation was removed. Start a new draft to use these settings again.",
      );
      return null;
    }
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
    if (
      existing &&
      (existing.sourcePlanId || existing.runtime.status !== "draft")
    ) {
      setSaveStatus(
        "This automation is already activated. Create a new draft to change it.",
      );
      return null;
    }
    const id = draftId.current;
    const scope = workspaceScope.current;
    mutation.current = true;
    ++revision.current;
    setSaveStatus("Saving…");
    const work = (async () => {
      try {
        const next = await jsonRequest<AutomationList>(
          `/api/automations?mode=${executionMode}`,
          {
            method: "POST",
            body: JSON.stringify(
              existing
                ? {
                    type: "update",
                    mode: executionMode,
                    id,
                    revision: existing.revision,
                    definition,
                  }
                : {
                    type: "create",
                    id,
                    definition,
                    executionMode,
                    mode: executionMode,
                  },
            ),
            signal: AbortSignal.timeout(20000),
          },
        );
        if (scope !== workspaceScope.current) return null;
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
                automationSetupDefinition(currentDraft.current, state),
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
                step: currentStep.current,
                draft: currentDraft.current,
              }),
            );
          } catch {
            /* Server copy remains saved. */
          }
        }
        return alive.current && draftId.current === id ? saved : null;
      } catch (cause) {
        if (alive.current && draftId.current === id) {
          if (
            cause instanceof Error &&
            cause.message.includes("prepared vault permission")
          )
            setPermissionLocked(true);
          setSaveStatus(
            cause instanceof Error
              ? `Not synced: ${cause.message}`
              : "Not synced. Your changes remain on this device.",
          );
        }
        return null;
      } finally {
        mutation.current = false;
        saveFlight.current = null;
      }
    })();
    saveFlight.current = work;
    return work;
  }

  function moveStep(target: AutomationSetupStep) {
    if (activationInFlight.current) return;
    clearStepIssue();
    let problem =
      target > 0
        ? sellSelectionIssue(currentDraft.current, sellBalances) ||
          automationSetupIssue(currentDraft.current, state, 0)
        : null;
    let failed: AutomationSetupStep = 0;
    if (!problem && target > 1) {
      problem = automationSetupIssue(currentDraft.current, state, 1);
      failed = 1;
    }
    setStepDirection(target < step ? "backward" : "forward");
    if (problem) {
      setStep(failed);
      setStepIssue(problem);
    } else {
      setStep(target);
      setStepIssue("");
    }
    window.setTimeout(() => {
      const pane = stepHeading.current?.closest(".automation-step");
      if (!problem) {
        stepHeading.current?.focus();
        return;
      }
      const key = /budget|installmentAtomic/i.test(problem)
        ? "budget"
        : /interval/i.test(problem)
          ? "interval"
          : /trade token/i.test(problem)
            ? "token"
            : "amount";
      const advancedKey = /sustain/i.test(problem)
        ? "sustain"
        : /maxFee|transaction fee|token amount/i.test(problem)
          ? "fee"
          : /slippage/i.test(problem)
            ? "slippage"
            : /date|expiry|expires/i.test(problem)
              ? "expiry"
              : /maxInstallments/i.test(problem)
                ? "installments"
                : /maxCycles/i.test(problem)
                  ? "cycles"
                  : /cooldown/i.test(problem)
                    ? "cooldown"
                    : "";
      const conditionProblem =
        failed === 1 ? automationConditionIssue(currentDraft.current) : null;
      const field =
        failed === 0
          ? document.getElementById(`${formId}-${key}`)
          : advancedKey
            ? document.getElementById(`${formId}-${advancedKey}`)
            : conditionProblem
              ? pane?.querySelector<HTMLInputElement>(
                  `[data-condition-slot="${conditionProblem.slot}"] [data-condition-index="${conditionProblem.index}"] [data-condition-field="${conditionProblem.field}"]`,
                )
              : pane?.querySelector<HTMLInputElement>(
                  'input:invalid, input[data-condition-threshold], input[type="datetime-local"], select',
                );
      if (field instanceof HTMLElement) {
        let ancestor = field.parentElement;
        while (ancestor && ancestor !== pane) {
          if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
          ancestor = ancestor.parentElement;
        }
        field.setAttribute("aria-invalid", "true");
        const described = new Set(
          (field.getAttribute("aria-describedby") || "")
            .split(/\s+/)
            .filter(Boolean),
        );
        described.add(`${formId}-step-error`);
        field.setAttribute("aria-describedby", [...described].join(" "));
        invalidControl.current = field;
        field.focus();
      } else stepHeading.current?.focus();
    }, 0);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (step < 2) {
      moveStep((step + 1) as AutomationSetupStep);
      return;
    }
    const issue =
      sellSelectionIssue(draft, sellBalances) ||
      automationSetupIssue(draft, state, 1);
    if (issue) {
      moveStep(2);
      return;
    }
    if (activationInFlight.current) return;
    activationInFlight.current = true;
    setPending("save");
    try {
      const saved = await persistDraft();
      if (!saved) {
        setError(
          "Your latest changes could not be synced. Check the save status and retry Activate.",
        );
        return;
      }
      if (
        automationDefinitionFingerprint(
          automationSetupDefinition(currentDraft.current, state),
        ) !== automationDefinitionFingerprint(saved.definition)
      ) {
        setError(
          "The automation changed while saving. Review the latest settings before activating.",
        );
        return;
      }
      setError("");
      if (saved.executionMode === "wallet") {
        await prepare(saved);
        return;
      }
      if (
        await command(
          { type: "arm", id: saved.id, revision: saved.revision },
          `${saved.id}:arm`,
        )
      )
        router.push("/plans");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Review the automation settings.",
      );
    } finally {
      activationInFlight.current = false;
      if (alive.current) setPending("");
    }
  }
  async function prepare(
    strategy: StrategyRecord,
    operation: VaultPreparation["summary"]["operation"] = "initialize",
    amountAtomic?: string,
  ) {
    if (mutation.current) return;
    const scope = workspaceScope.current;
    mutation.current = true;
    ++revision.current;
    setPending(`${strategy.id}:prepare`);
    setError("");
    setNotice("");
    try {
      const prepared = await jsonRequest<
        | VaultPreparation
        | {
            status: "activated" | "activating";
            strategyId: string;
            requestId?: string;
          }
      >("/api/automation-vault", {
        method: "POST",
        body: JSON.stringify({
          type: "prepare",
          id: strategy.id,
          operation,
          mode: executionMode,
          ...(operation === "initialize"
            ? { activateAfterConfirmation: true, revision: strategy.revision }
            : {}),
          ...(amountAtomic ? { amountAtomic } : {}),
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (scope !== workspaceScope.current) return;
      if ("status" in prepared) {
        setNotice(
          prepared.status === "activated"
            ? "Monitoring started. You can close this page."
            : "Confirming funding and checking the allocation. Monitoring has not started yet.",
        );
        await load();
        router.push("/plans");
        return;
      }
      if (!("requestId" in prepared))
        throw new Error("Activation could not be verified.");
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
      setSetup({ strategy, prepared, scope });
      setWithdrawal(null);
    } catch (cause) {
      if (scope !== workspaceScope.current) return;
      setError(
        cause instanceof Error
          ? cause.message
          : "The strategy authorisation could not be prepared.",
      );
    } finally {
      mutation.current = false;
      setPending("");
      if (scope === workspaceScope.current) void load();
    }
  }
  async function approveVault() {
    const selected = wallets.find((wallet) => wallet.name === selectedWallet);
    if (!setup || mutation.current || !state.walletAddress || !selected) return;
    const current = setup;
    if (current.scope !== workspaceScope.current) return;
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
      if (current.scope !== workspaceScope.current) return;
      const result = await jsonRequest<{ status: string; signature?: string }>(
        "/api/automation-vault",
        {
          method: "POST",
          body: JSON.stringify({
            type: "submit",
            id: current.strategy.id,
            requestId: current.prepared.requestId,
            mode: executionMode,
            signedTransaction: signed.signedTransaction,
          }),
          signal: AbortSignal.timeout(20000),
        },
      );
      if (current.scope !== workspaceScope.current) return;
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
            ? "Funding confirmed. Checking monitoring status…"
            : "Funding submitted. Monitoring will start after chain confirmation and allocation checks. You can close this page; status is saved in Plans."
          : `${current.prepared.summary.operation === "revoke" ? "Permission revocation" : "Vault withdrawal"} ${result.status === "confirmed" ? "confirmed" : "submitted; wait for chain confirmation"}.`,
      );
      await refresh().catch(() =>
        setLoadError(
          "The authorisation was submitted, but the workspace could not refresh. Check its confirmation before activation.",
        ),
      );
    } catch (cause) {
      if (current.scope !== workspaceScope.current) return;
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
  const standaloneRecords = records.filter((item) => !item.sourcePlanId);
  const graphPlans = state.plans.filter(
    (plan) => (plan.executionMode ?? "paper") === executionMode,
  );
  const hasGraphActivity =
    graphPlans.length > 0 ||
    state.runs.some((run) => (run.executionMode ?? "paper") === executionMode);
  const graphVaults = Map.groupBy(
    records.filter((item) => item.sourcePlanId),
    (item) => item.sourcePlanId!,
  );
  const savedEditorStrategy = records.find(
    (item) => item.id === draftId.current,
  );
  const editorLocked =
    !!savedEditorStrategy &&
    (!!savedEditorStrategy.sourcePlanId ||
      savedEditorStrategy.runtime.status !== "draft" ||
      permissionLocked ||
      !!data?.vaultRequests?.some(
        (request) =>
          request.strategy_id === savedEditorStrategy.id &&
          request.summary.operation === "initialize",
      ));
  useEffect(() => {
    if (
      view !== "builder" ||
      !draftReady ||
      recoveredKey !== draftKey ||
      !data ||
      editorLocked ||
      (requestedDraft && selectedDraftId !== requestedDraft)
    )
      return;
    const visibleStep = (["trade", "trigger", "review"] as const)[step];
    const key = `${executionMode}:${visibleStep}`;
    if (viewedSetupSteps.current.has(key)) return;
    viewedSetupSteps.current.add(key);
    track("automation_step_viewed", {
      step: visibleStep,
      mode: executionMode === "wallet" ? "live" : "demo",
    });
  }, [
    view,
    draftReady,
    data,
    editorLocked,
    requestedDraft,
    selectedDraftId,
    step,
    executionMode,
    recoveredKey,
    draftKey,
  ]);
  function newAutomation() {
    if (activationInFlight.current) return;
    clearStepIssue();
    setEditing(null);
    draftId.current = crypto.randomUUID();
    savedDefinition.current = "";
    expectedRevision.current = null;
    setSaveConflict(false);
    setDraft(createAutomationFormDraft(state));
    setError("");
    setNotice("");
    setSaveStatus("Changes save automatically");
    setPermissionLocked(false);
    setStep(0);
    setStepIssue("");
    setAdvancedOpen(false);
    if (requestedDraft)
      router.replace(
        `/rules?surface=actions&mode=${executionMode === "wallet" ? "live" : "demo"}`,
        { scroll: false },
      );
  }
  let reviewDefinition: AutomationDefinition | null = null;
  try {
    reviewDefinition = automationSetupDefinition(draft, state);
  } catch {
    /* Review is reached only after step validation. */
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
  function vaultRecoveryControls(strategy: StrategyRecord) {
    return (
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
            setWithdrawal({
              strategy,
              operation: "withdraw_usdc",
            });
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
          {
            automationVaultTransferDisplay(
              strategy.definition,
              "withdraw_token",
              state,
            ).symbol
          }
        </button>
      </>
    );
  }
  const needsVaultReview =
    activationReview?.executionMode === "wallet" &&
    !data?.vaultRequests?.some(
      (request) =>
        request.strategy_id === activationReview.id &&
        request.summary.operation === "initialize" &&
        request.status === "confirmed",
    );
  const savedAllocationConfirmed =
    !!savedEditorStrategy &&
    !!data?.vaultRequests?.some(
      (request) =>
        request.strategy_id === savedEditorStrategy.id &&
        request.summary.operation === "initialize" &&
        request.status === "confirmed",
    );
  const modeLabel = executionMode === "wallet" ? "Live" : "Demo";
  const Heading = view === "builder" ? "h2" : "h1";

  return (
    <section
      className={`automation-panel${view === "builder" ? " automation-panel-builder automation-wizard" : ""}`}
      aria-label={view === "builder" ? "Automation setup" : undefined}
      aria-labelledby={view === "builder" ? undefined : `${formId}-title`}
    >
      {view !== "builder" && (
        <div className="automation-heading">
          <div>
            <Heading id={`${formId}-title`}>
              {view === "activity" ? "Activity" : "Plans"}
            </Heading>
            <p>
              {view === "activity"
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
      )}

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
      {data?.vaultRequests
        ?.filter(
          (request) =>
            !records.find((strategy) => strategy.id === request.strategy_id)
              ?.sourcePlanId &&
            request.activation &&
            (view === "builder"
              ? request.strategy_id === draftId.current
              : request.activation.status === "pending"),
        )
        .map((request) => (
          <div
            key={request.id}
            className="automation-activation-progress"
            role="status"
          >
            <strong>
              {
                activationStatusCopy(
                  request,
                  records.find(
                    (strategy) => strategy.id === request.strategy_id,
                  )?.runtime.status,
                ).title
              }
            </strong>
            <p>
              {
                activationStatusCopy(
                  request,
                  records.find(
                    (strategy) => strategy.id === request.strategy_id,
                  )?.runtime.status,
                ).detail
              }
            </p>
            {request.activation?.status === "pending" && (
              <button
                type="button"
                className="secondary"
                disabled={!!pending}
                onClick={() => {
                  const strategy = records.find(
                    (s) => s.id === request.strategy_id,
                  );
                  if (strategy)
                    void command(
                      {
                        type: "stop",
                        id: strategy.id,
                        revision: strategy.revision,
                      },
                      `${strategy.id}:stop`,
                    );
                }}
              >
                Cancel activation
              </button>
            )}
          </div>
        ))}
      {view === "builder" && editorLocked && (
        <section className="automation-empty" aria-label="Saved automation">
          <h2>{savedEditorStrategy.definition.name}</h2>
          <p>
            {savedEditorStrategy.runtime.status === "draft"
              ? savedAllocationConfirmed
                ? "Your allocation is confirmed. Activation checks the funds and starts monitoring."
                : "Review funding and activate this saved allocation, or create a new automation to change its settings."
              : `This automation is ${savedEditorStrategy.runtime.status === "armed" ? "waiting for its start condition" : savedEditorStrategy.runtime.status.replaceAll("_", " ")}. View its status in Plans.`}
          </p>
          <dl className="automation-review-list">
            <div>
              <dt>Trade</dt>
              <dd>{actionSummary(savedEditorStrategy.definition, state)}</dd>
            </div>
            <div>
              <dt>Start</dt>
              <dd>
                {automationStartSummary(savedEditorStrategy.definition, state)}
              </dd>
            </div>
            <div>
              <dt>Maximum allocation</dt>
              <dd>{budgetSummary(savedEditorStrategy.definition, state)}</dd>
            </div>
            <div>
              <dt>Mode</dt>
              <dd>
                {savedEditorStrategy.executionMode === "wallet"
                  ? "Live · real funds"
                  : "Demo · simulated trades"}
              </dd>
            </div>
            {savedEditorStrategy.executionMode === "wallet" && (
              <>
                <div>
                  <dt>Trading limits</dt>
                  <dd>
                    {number(
                      new Exact(
                        savedEditorStrategy.definition.execution?.slippageBps ??
                          50,
                      )
                        .div(100)
                        .toFixed(),
                      2,
                    )}
                    % maximum slippage ·{" "}
                    {automationAmountLabel(
                      String(
                        savedEditorStrategy.definition.execution
                          ?.maxFeeLamports ?? 1000000,
                      ),
                      9,
                    )}{" "}
                    SOL maximum transaction fee
                  </dd>
                </div>
                <div>
                  <dt>Permission lifetime</dt>
                  <dd>
                    {savedEditorStrategy.definition.expiresAt
                      ? `${savedEditorStrategy.definition.expiresAt} UTC`
                      : "No expiry"}
                  </dd>
                </div>
              </>
            )}
          </dl>
          {automationLifecycleSummary(savedEditorStrategy.definition, state)
            .length > 0 && (
            <ul>
              {automationLifecycleSummary(
                savedEditorStrategy.definition,
                state,
              ).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          <div className="automation-record-actions">
            {savedEditorStrategy.runtime.status === "draft" &&
              savedEditorStrategy.executionMode === "wallet" && (
                <button
                  type="button"
                  disabled={
                    !!pending ||
                    !state.walletAddress ||
                    data?.vaultRequests?.some(
                      (request) =>
                        request.strategy_id === savedEditorStrategy.id &&
                        ["submitted", "outcome_unknown"].includes(
                          request.status,
                        ),
                    )
                  }
                  onClick={() => void prepare(savedEditorStrategy)}
                >
                  {pending ? "Preparing…" : "Activate Live"}
                </button>
              )}
            <Link className="button secondary" href="/plans">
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
          noValidate
          aria-busy={pending === "save"}
        >
          <fieldset disabled={!!pending} className="automation-form-fields">
            <nav
              className="automation-stepper"
              aria-label="Automation setup progress"
            >
              <ol>
                {["Trade", "Trigger", "Review"].map((label, index) => (
                  <li key={label}>
                    <button
                      type="button"
                      aria-current={step === index ? "step" : undefined}
                      data-complete={index < step}
                      disabled={!!pending}
                      onClick={() => moveStep(index as AutomationSetupStep)}
                    >
                      <span className="automation-step-number">
                        {index + 1}
                      </span>
                      <span>{label}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </nav>
            <section
              key={step}
              className="automation-step"
              data-step={["trade", "trigger", "review"][step]}
              data-direction={stepDirection}
            >
              <h2 ref={stepHeading} tabIndex={-1}>
                {
                  [
                    "Choose your trade",
                    "Choose when it starts",
                    "Review your automation",
                  ][step]
                }
              </h2>
              <p className="automation-step-intro">
                {
                  [
                    "Buy or sell once, or split your budget into scheduled trades.",
                    "Start after activation, or wait for your conditions to match.",
                    "Check the amount and trading limits before activating.",
                  ][step]
                }
              </p>
              {stepIssue && (
                <p
                  id={`${formId}-step-error`}
                  className="field-error"
                  role="alert"
                >
                  {stepIssue}
                </p>
              )}
              {step === 0 && (
                <>
                  <div className="automation-main-fields">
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
                            patch({
                              direction: event.target.value as "buy" | "sell",
                            })
                          }
                        >
                          <option value="buy">Buy</option>
                          <option value="sell">Sell</option>
                        </select>
                      </label>
                    )}
                    <TokenPicker
                      key={`${draftKey}:${draftId.current}:${direction}`}
                      triggerId={`${formId}-token`}
                      label="Trade token"
                      value={draft.assetId}
                      purpose={direction}
                      assets={state.assets}
                      prices={state.prices}
                      holdingsOnly={direction === "sell"}
                      balanceContext={
                        executionMode === "paper" ? "Demo" : "Wallet snapshot"
                      }
                      walletBalances={sellBalances}
                      onChange={selectTradeToken}
                    />
                    <label>
                      {draft.kind === "dca"
                        ? `Per installment · ${unit}`
                        : `Trade amount · ${unit}`}
                      <input
                        inputMode="decimal"
                        id={`${formId}-amount`}
                        value={draft.amount}
                        onChange={(event) =>
                          patch({ amount: event.target.value })
                        }
                        required
                        placeholder="0.00"
                      />
                    </label>
                    {draft.kind === "dca" && (
                      <>
                        <label>
                          {draft.repeat ? "Cycle budget" : "Total budget"} ·{" "}
                          {unit}
                          <input
                            inputMode="decimal"
                            id={`${formId}-budget`}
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
                            id={`${formId}-interval`}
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
                </>
              )}
              {step === 1 && (
                <>
                  <SegmentedChoice
                    label="Start"
                    value={
                      draft.groups.start.enabled ? "condition" : "immediate"
                    }
                    onChange={(value) =>
                      patchGroup("start", {
                        ...draft.groups.start,
                        enabled: value === "condition",
                      })
                    }
                    options={[
                      { value: "immediate", label: "After activation" },
                      { value: "condition", label: "When conditions match" },
                    ]}
                  />
                  <ConditionEditor
                    toggle={false}
                    slot="start"
                    label="Wait for a start condition"
                    group={draft.groups.start}
                    assets={state.assets}
                    disabled={!!pending}
                    onChange={(group) => patchGroup("start", group)}
                  />
                  {draft.groups.start.enabled && (
                    <details className="automation-advanced">
                      <summary>
                        Trigger options
                        <ChevronDown size={17} aria-hidden="true" />
                      </summary>
                      <div className="automation-trigger-options automation-advanced-body">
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
                            <option value="level">
                              When the condition is true
                            </option>
                            <option value="rising">
                              When false changes to true
                            </option>
                            <option value="falling">
                              When true changes to false
                            </option>
                          </select>
                        </label>
                        <label>
                          Must remain satisfied · seconds
                          <input
                            type="number"
                            min="0"
                            max="604800"
                            id={`${formId}-sustain`}
                            value={draft.sustainSeconds}
                            onChange={(event) =>
                              patch({ sustainSeconds: event.target.value })
                            }
                          />
                        </label>
                      </div>
                    </details>
                  )}
                  <details
                    className="automation-advanced"
                    open={advancedOpen}
                    onToggle={(event) =>
                      setAdvancedOpen(event.currentTarget.open)
                    }
                  >
                    <summary>
                      More controls · optional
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
                              id={`${formId}-installments`}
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
                            id={`${formId}-expiry`}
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
                            id={`${formId}-slippage`}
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
                            id={`${formId}-fee`}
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
                              id={`${formId}-cycles`}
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
                              id={`${formId}-cooldown`}
                              value={draft.cooldownMinutes}
                              onChange={(event) =>
                                patch({ cooldownMinutes: event.target.value })
                              }
                            />
                          </label>
                          <p className="automation-hint">
                            Each cycle uses the configured trade or DCA budget.
                            Authorisation covers the combined maximum
                            allocation.
                          </p>
                        </div>
                      )}
                    </div>
                  </details>
                </>
              )}
              {step === 2 && reviewDefinition && (
                <>
                  <dl className="automation-review-list">
                    <div>
                      <dt>
                        Trade{" "}
                        <button
                          type="button"
                          className="automation-review-edit"
                          onClick={() => moveStep(0)}
                        >
                          Edit
                        </button>
                      </dt>
                      <dd>{actionSummary(reviewDefinition, state)}</dd>
                    </div>
                    <div>
                      <dt>
                        Start{" "}
                        <button
                          type="button"
                          className="automation-review-edit"
                          onClick={() => moveStep(1)}
                        >
                          Edit
                        </button>
                      </dt>
                      <dd>{automationStartSummary(reviewDefinition, state)}</dd>
                    </div>
                    <div>
                      <dt>Maximum allocation</dt>
                      <dd>{budgetSummary(reviewDefinition, state)}</dd>
                    </div>
                    <div>
                      <dt>Mode</dt>
                      <dd>
                        {executionMode === "wallet"
                          ? "Live · real funds"
                          : "Demo · simulated trades"}
                      </dd>
                    </div>
                    {executionMode === "wallet" && (
                      <div>
                        <dt>Trading limits</dt>
                        <dd>
                          {number(draft.slippagePercent, 2)}% maximum slippage ·{" "}
                          {number(draft.maxFeeSol, 9)} SOL maximum transaction
                          fee
                        </dd>
                      </div>
                    )}
                    {(executionMode === "wallet" ||
                      draft.repeat ||
                      draft.expiresAt ||
                      draft.kind === "dca") && (
                      <div>
                        <dt>Schedule</dt>
                        <dd>{automationScheduleSummary(reviewDefinition)}</dd>
                      </div>
                    )}
                  </dl>
                  {automationLifecycleSummary(reviewDefinition, state).length >
                    0 && (
                    <div className="automation-review-controls">
                      <h3>
                        Additional controls{" "}
                        <button
                          type="button"
                          className="automation-review-edit"
                          onClick={() => moveStep(1)}
                        >
                          Edit
                        </button>
                      </h3>
                      <ul>
                        {automationLifecycleSummary(
                          reviewDefinition,
                          state,
                        ).map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <label className="automation-name">
                    Name · optional
                    <input
                      id={`${formId}-name`}
                      value={draft.name}
                      onChange={(event) => patch({ name: event.target.value })}
                      maxLength={80}
                      placeholder={automationSetupName(
                        { ...draft, name: "" },
                        state,
                      )}
                    />
                  </label>
                  <p className="automation-hint">
                    {executionMode === "wallet"
                      ? "Activation requires a funded vault and explicit wallet authorisation. Saving changes never grants trading permission."
                      : "Activation starts condition monitoring. Trades are simulated; no wallet funds move."}
                  </p>
                </>
              )}
            </section>
            <div className="automation-step-actions">
              {step > 0 && (
                <button
                  type="button"
                  className="secondary"
                  disabled={!!pending}
                  onClick={() => moveStep((step - 1) as AutomationSetupStep)}
                >
                  Back
                </button>
              )}
              <button
                type="submit"
                disabled={!!pending || !targets.length || saveConflict}
              >
                {step < 2
                  ? "Next"
                  : pending
                    ? "Activating…"
                    : executionMode === "wallet"
                      ? "Activate Live"
                      : "Activate Demo"}
              </button>
            </div>
            <p className="automation-hint automation-save-hint" role="status">
              {saveStatus}
            </p>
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
            <div className="automation-builder-links">
              <Link href="/plans">View plans</Link>
              <button
                type="button"
                className="text-button"
                disabled={!!pending}
                onClick={newAutomation}
              >
                New draft
              </button>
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
      {data && view === "plans" && (
        <div className="automation-strategies">
          {!standaloneRecords.length &&
            !graphPlans.length &&
            !graphVaults.size && (
              <div className="automation-empty">
                <h3>No {executionMode === "wallet" ? "Live" : "Demo"} plans</h3>
                <p>
                  Create a single trade or DCA to manage its schedule and limits
                  here.
                </p>
                {view === "plans" && (
                  <Link
                    className="button secondary"
                    href={`/rules?surface=actions&mode=${executionMode === "wallet" ? "live" : "demo"}`}
                  >
                    Create automation
                  </Link>
                )}
              </div>
            )}
          {standaloneRecords.map((strategy) => (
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
                  {["armed", "running"].includes(strategy.runtime.status)
                    ? "Monitoring"
                    : strategy.runtime.status.charAt(0).toUpperCase() +
                      strategy.runtime.status.slice(1).replaceAll("_", " ")}
                </span>
                <div className="automation-row-primary">
                  {strategy.runtime.status === "draft" ? (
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
                      onClick={() =>
                        strategy.executionMode === "wallet"
                          ? void prepare(strategy)
                          : setActivationReview(strategy)
                      }
                    >
                      {vaultRequests.get(strategy.id)?.activation?.status ===
                      "pending"
                        ? ["submitted", "outcome_unknown"].includes(
                            vaultRequests.get(strategy.id)?.status || "",
                          )
                          ? "Confirming funding…"
                          : "Continue activation"
                        : "Activate"}
                    </button>
                  ) : ["armed", "running", "paused"].includes(
                      strategy.runtime.status,
                    ) ? (
                    <button
                      type="button"
                      className="secondary"
                      disabled={!!pending}
                      onClick={() =>
                        void command(
                          {
                            type:
                              strategy.runtime.status === "paused"
                                ? "resume"
                                : "pause",
                            id: strategy.id,
                            revision: strategy.revision,
                          },
                          `${strategy.id}:control`,
                        )
                      }
                    >
                      {strategy.runtime.status === "paused"
                        ? "Resume"
                        : "Pause"}
                    </button>
                  ) : null}
                </div>
              </div>
              <details className="automation-plan-details">
                <summary>
                  Details &amp; manage funds{" "}
                  <ChevronDown size={15} aria-hidden="true" />
                </summary>
                <dl className="automation-facts">
                  <div>
                    <dt>Start condition</dt>
                    <dd>
                      {automationStartSummary(strategy.definition, state)}
                    </dd>
                  </div>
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
                        ? "Monitoring · waiting for condition"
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
                          : vaultRequests.get(strategy.id)!.summary
                                .operation === "revoke"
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
                {!strategy.sourcePlanId &&
                  strategy.executionMode === "wallet" && (
                    <ExecutionBudgetPanel
                      scopeType="strategy"
                      scopeId={strategy.id}
                      accountId={state.ownerId}
                      walletAddress={state.walletAddress}
                      onUpdated={refresh}
                      refundReady={
                        !strategy.runtime.pendingIntent &&
                        !strategy.runtime.exitRequested &&
                        (["stopped", "expired"].includes(
                          strategy.runtime.status,
                        ) ||
                          (strategy.runtime.status === "completed" &&
                            (!strategy.definition.repeat ||
                              strategy.runtime.cycle >=
                                strategy.definition.repeat.maxCycles)))
                      }
                    />
                  )}
                <div className="automation-record-actions">
                  {strategy.runtime.status === "draft" && (
                    <Link
                      className="button secondary"
                      href={`/rules?surface=actions&mode=${strategy.executionMode === "wallet" ? "live" : "demo"}&automation=${strategy.id}`}
                    >
                      Review / edit
                    </Link>
                  )}
                  {(["armed", "running", "paused"].includes(
                    strategy.runtime.status,
                  ) ||
                    vaultRequests.get(strategy.id)?.activation?.status ===
                      "pending") && (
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
                  {strategy.executionMode === "wallet" &&
                    vaultRecoveryControls(strategy)}
                </div>
                {strategy.executionMode === "wallet" &&
                  strategy.runtime.status === "draft" &&
                  !state.walletAddress && (
                    <p className="automation-hint">
                      Verify your wallet in the shared header to authorise this
                      strategy.
                    </p>
                  )}
              </details>
            </article>
          ))}
          {!!graphVaults.size && (
            <details className="automation-plan-details">
              <summary>
                Vault funds <ChevronDown size={15} aria-hidden="true" />
              </summary>
              <p className="automation-hint">
                Recover funds or revoke permission for each allocation. Pausing
                or stopping a plan does not withdraw its funds.
              </p>
              {[...graphVaults].map(([planId, allocations]) => (
                <section key={planId}>
                  <h3>
                    {graphPlans.find((plan) => plan.id === planId)?.name ||
                      "Visual plan"}
                  </h3>
                  {allocations.map((strategy) => (
                    <div key={strategy.id} className="automation-event">
                      <strong>
                        {actionSummary(strategy.definition, state)}
                      </strong>
                      <p className="automation-hint">
                        Vault operation:{" "}
                        {vaultRequests
                          .get(strategy.id)
                          ?.status.replaceAll("_", " ") ||
                          "No recent operation"}
                      </p>
                      {strategy.runtime.blockedReason && (
                        <p className="automation-hint">
                          {strategy.runtime.blockedReason}
                        </p>
                      )}
                      <div className="automation-record-actions">
                        {vaultRecoveryControls(strategy)}
                      </div>
                    </div>
                  ))}
                </section>
              ))}
            </details>
          )}
        </div>
      )}
      {data && view === "activity" && (
        <div className="automation-activity">
          {!data.events.length && !data.intents.length ? (
            hasGraphActivity ? null : (
              <div className="automation-empty">
                <h3>No automation activity yet</h3>
                <p>
                  Active strategies record lifecycle changes and each attempted
                  trade here.
                </p>
              </div>
            )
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
              ? "Approve the allocation in your wallet. Monitoring starts automatically after funding confirms and the allocation is checked."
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
                if (strategy.executionMode === "wallet") {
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
                  ? "Activate Live"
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
              ? "Activate automation"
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
              ? "Review the allocation and fees, then approve the funding transaction in your wallet. Monitoring starts automatically after confirmation and allocation checks. You can then close the app."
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
                  : `${automationAmountLabel(setup.prepared.summary.inputAmountAtomic, setup.prepared.summary.inputDecimals)} ${automationVaultTransferDisplay(setup.strategy.definition, setup.prepared.summary.operation, state, setup.prepared.summary.inputSymbol).symbol}`}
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
          {setup.prepared.summary.operation === "initialize" && (
            <ExecutionReserveLine
              lamports={setup.prepared.summary.executionBudgetLamports}
            />
          )}
          <p className="automation-hint">
            {setup.prepared.summary.operation === "initialize"
              ? "Signing grants trading authority and transfers the displayed allocation. Saving a draft or signing in grants no spending permission."
              : "Only your verified owner wallet can authorise this operation. Confirm the operation and amount in your wallet."}
          </p>
          {setup.prepared.summary.operation === "initialize" && (
            <p className="automation-hint">
              The execution reserve is included in this approval. Your wallet
              also shows the funding transaction’s network fee and account rent.
            </p>
          )}
          {automationVaultTransferDisplay(
            setup.strategy.definition,
            setup.prepared.summary.operation,
            state,
          ).note && (
            <p className="automation-hint">
              {
                automationVaultTransferDisplay(
                  setup.strategy.definition,
                  setup.prepared.summary.operation,
                  state,
                ).note
              }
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
                  ? "Approve funding & activate"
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
          {automationVaultTransferDisplay(
            withdrawal.strategy.definition,
            withdrawal.operation,
            state,
          ).note && (
            <p className="automation-hint">
              {
                automationVaultTransferDisplay(
                  withdrawal.strategy.definition,
                  withdrawal.operation,
                  state,
                ).note
              }
            </p>
          )}
          <label className="automation-wallet-choice">
            Amount ·{" "}
            {
              automationVaultTransferDisplay(
                withdrawal.strategy.definition,
                withdrawal.operation,
                state,
              ).symbol
            }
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
