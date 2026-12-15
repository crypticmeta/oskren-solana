import Decimal from "decimal.js";
import { z } from "zod";
import { evaluateFlow, flowGraphSchema, type FlowGraph } from "./flow";
import { assetIdSchema } from "./validation";
import { evaluateCondition, MAX_OBSERVATION_AGE_SECONDS } from "./engine";
import type { Prices, PriceObservation } from "./types";

const Quantity = Decimal.clone({
  precision: 100,
  rounding: Decimal.ROUND_DOWN,
});
const U64_MAX = 18_446_744_073_709_551_615n;
export const DEFAULT_AUTOMATION_EVALUATION_GAP_SECONDS = 15;
const atomicPattern = /^[1-9]\d{0,19}$/;
const decimalPattern = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const atomicSchema = z
  .string()
  .regex(atomicPattern)
  .refine(
    (value) => atomicPattern.test(value) && BigInt(value) <= U64_MAX,
    "Amount exceeds the token integer limit",
  );
const decimalSchema = z
  .string()
  .max(80)
  .regex(decimalPattern)
  .refine(
    (value) => decimalPattern.test(value) && new Quantity(value).isFinite(),
  );
const operatorSchema = z.enum(["gte", "lte", "gt", "lt"]);
export type AutomationOutcome = "true" | "false" | "unknown";
export type AutomationOperator = z.infer<typeof operatorSchema>;
export type AutomationMetric =
  "volume24hUsd" | "liquidityUsd" | "marketCapUsd" | "strategyPnlPct";
export type AutomationPredicate =
  | { type: "flow_action"; flow: FlowGraph; actionNodeId: string }
  | {
      type: "price";
      assetId: string;
      operator: AutomationOperator;
      threshold: string;
    }
  | {
      type: "price_change";
      assetId: string;
      operator: AutomationOperator;
      threshold: string;
      windowSeconds: number;
    }
  | {
      type: "metric";
      metric: AutomationMetric;
      assetId?: string;
      operator: AutomationOperator;
      threshold: string;
    }
  | {
      type: "schedule";
      after?: string;
      before?: string;
      weekdays?: number[];
      startMinuteUtc?: number;
      endMinuteUtc?: number;
    }
  | { type: "and" | "or"; conditions: AutomationPredicate[] }
  | { type: "not"; condition: AutomationPredicate };

const leafPredicateSchema = z.union([
  z
    .object({
      type: z.literal("flow_action"),
      flow: flowGraphSchema,
      actionNodeId: z.string().min(1).max(120),
    })
    .strict()
    .refine(
      (value) =>
        value.flow.nodes.some(
          (node) =>
            node.id === value.actionNodeId &&
            (node.type === "buy" || node.type === "sell"),
        ),
      "Choose a valid graph action",
    ),
  z
    .object({
      type: z.literal("price"),
      assetId: assetIdSchema,
      operator: operatorSchema,
      threshold: decimalSchema.refine(
        (v) => decimalPattern.test(v) && new Quantity(v).gt(0),
      ),
    })
    .strict(),
  z
    .object({
      type: z.literal("price_change"),
      assetId: assetIdSchema,
      operator: operatorSchema,
      threshold: decimalSchema,
      windowSeconds: z.number().int().min(60).max(31_536_000),
    })
    .strict(),
  z
    .object({
      type: z.literal("metric"),
      metric: z.enum([
        "volume24hUsd",
        "liquidityUsd",
        "marketCapUsd",
        "strategyPnlPct",
      ]),
      assetId: assetIdSchema.optional(),
      operator: operatorSchema,
      threshold: decimalSchema,
    })
    .strict()
    .refine(
      (v) => (v.metric === "strategyPnlPct" ? !v.assetId : Boolean(v.assetId)),
      "Market metrics require an asset; strategy P&L uses this strategy's ledger",
    ),
  z
    .object({
      type: z.literal("schedule"),
      after: z.iso.datetime().optional(),
      before: z.iso.datetime().optional(),
      weekdays: z
        .array(z.number().int().min(0).max(6))
        .min(1)
        .max(7)
        .optional(),
      startMinuteUtc: z.number().int().min(0).max(1439).optional(),
      endMinuteUtc: z.number().int().min(0).max(1439).optional(),
    })
    .strict()
    .refine(
      (v) =>
        Boolean(
          v.after ||
          v.before ||
          v.weekdays ||
          v.startMinuteUtc !== undefined ||
          v.endMinuteUtc !== undefined,
        ),
      "Choose a schedule condition",
    )
    .refine(
      (v) =>
        !v.after || !v.before || Date.parse(v.after) < Date.parse(v.before),
      "Schedule end must follow its start",
    ),
]);

// A bounded schema rejects excessive nesting before recursively parsing an untrusted graph.
function predicateSchemaAtDepth(depth: number): z.ZodType<AutomationPredicate> {
  if (depth === 0) return leafPredicateSchema;
  const child = predicateSchemaAtDepth(depth - 1);
  return z.union([
    leafPredicateSchema,
    z
      .object({
        type: z.enum(["and", "or"]),
        conditions: z.array(child).min(1).max(20),
      })
      .strict(),
    z.object({ type: z.literal("not"), condition: child }).strict(),
  ]);
}
export const automationPredicateSchema = predicateSchemaAtDepth(6).superRefine(
  (value, ctx) => {
    const pending = [value];
    let count = 0;
    while (pending.length) {
      const node = pending.pop()!;
      count += node.type === "flow_action" ? node.flow.nodes.length : 1;
      if (count > 100) {
        ctx.addIssue({
          code: "custom",
          message: "Use at most 100 condition nodes",
        });
        return;
      }
      if (node.type === "and" || node.type === "or")
        pending.push(...node.conditions);
      else if (node.type === "not") pending.push(node.condition);
    }
  },
);
export const automationTriggerSchema = z
  .object({
    condition: automationPredicateSchema,
    mode: z.enum(["level", "rising", "falling"]).default("level"),
    sustainSeconds: z.number().int().min(0).max(604800).default(0),
    cooldownSeconds: z.number().int().min(0).max(31_536_000).default(0),
  })
  .strict();
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;
const actionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("buy"),
      assetId: assetIdSchema,
      amountAtomic: atomicSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("sell"),
      assetId: assetIdSchema,
      amountAtomic: atomicSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("dca"),
      direction: z.enum(["buy", "sell"]),
      assetId: assetIdSchema,
      installmentAtomic: atomicSchema,
      budgetAtomic: atomicSchema,
      intervalSeconds: z.number().int().min(60).max(31_536_000),
      maxInstallments: z.number().int().min(1).max(100_000).optional(),
    })
    .strict()
    .refine(
      (value) =>
        !atomicSchema.safeParse(value.installmentAtomic).success ||
        !atomicSchema.safeParse(value.budgetAtomic).success ||
        BigInt(value.installmentAtomic) <= BigInt(value.budgetAtomic),
      "Installment exceeds the DCA budget",
    ),
]);
export const automationDefinitionSchema = z
  .object({
    version: z.literal(1).default(1),
    name: z.string().trim().min(1).max(80),
    action: actionSchema,
    start: automationTriggerSchema.optional(),
    runWhile: automationPredicateSchema.optional(),
    pause: automationTriggerSchema.optional(),
    resume: automationTriggerSchema.optional(),
    stop: automationTriggerSchema.optional(),
    exit: automationTriggerSchema.optional(),
    expiresAt: z.iso.datetime().optional(),
    repeat: z
      .object({
        maxCycles: z.number().int().min(1).max(1000),
        cooldownSeconds: z.number().int().min(60).max(31_536_000),
      })
      .strict()
      .optional(),
    lifetimeBudgetAtomic: atomicSchema.optional(),
    execution: z
      .object({
        slippageBps: z.number().int().min(1).max(300).default(50),
        maxFeeLamports: z
          .number()
          .int()
          .min(5000)
          .max(10_000_000)
          .default(1_000_000),
        minBuyRateAtomic: atomicSchema.optional(),
        minSellRateAtomic: atomicSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const baseAmount =
      value.action.type === "dca"
        ? value.action.budgetAtomic
        : value.action.amountAtomic;
    if (
      !atomicSchema.safeParse(baseAmount).success ||
      (value.lifetimeBudgetAtomic &&
        !atomicSchema.safeParse(value.lifetimeBudgetAtomic).success)
    )
      return;
    const baseBudget = BigInt(baseAmount);
    const lifetime = value.lifetimeBudgetAtomic
      ? BigInt(value.lifetimeBudgetAtomic)
      : baseBudget * BigInt(value.repeat?.maxCycles ?? 1);
    if (lifetime > U64_MAX)
      ctx.addIssue({
        code: "custom",
        path: ["lifetimeBudgetAtomic"],
        message: "Combined lifetime budget exceeds the token integer limit",
      });
    if (
      value.exit &&
      (value.action.type === "sell" ||
        (value.action.type === "dca" && value.action.direction === "sell"))
    )
      ctx.addIssue({
        code: "custom",
        path: ["exit"],
        message:
          "Exit conditions apply to positions accumulated by buy strategies",
      });
  });
export type AutomationDefinition = z.infer<typeof automationDefinitionSchema>;
export type AutomationAction = AutomationDefinition["action"];
export type AutomationStatus =
  "draft" | "armed" | "running" | "paused" | "stopped" | "completed";
export interface AutomationTriggerState {
  outcome: AutomationOutcome;
  evaluatedAt: string;
  since: string | null;
  pendingEdge: boolean;
  lastFiredAt: string | null;
}
export interface AutomationIntent {
  id: string;
  kind: "buy" | "sell";
  assetId: string;
  inputAtomic: string;
  reason: "action" | "installment" | "exit";
  slot: number;
  cycle: number;
  dueAt: string;
}
export interface AutomationRuntime {
  id: string;
  status: AutomationStatus;
  cycle: number;
  sequence: number;
  installments: number;
  spentAtomic: string;
  cycleSpentAtomic: string;
  positionAtomic: string;
  pendingIntent: AutomationIntent | null;
  nextDueAt: string | null;
  completedAt: string | null;
  createdAt: string;
  startedAt: string | null;
  updatedAt: string;
  blockedReason: string | null;
  pauseOrigin: "manual" | "condition" | "execution" | null;
  exitRequested: boolean;
  triggers: Partial<
    Record<
      "start" | "pause" | "resume" | "stop" | "exit",
      AutomationTriggerState
    >
  >;
}
export interface AutomationMetricObservation {
  value: string | null;
  observedAt: string | null;
  source: "coingecko" | "dexscreener" | "ledger";
}
export interface AutomationContext {
  nowMs: number;
  prices: Prices;
  maxObservationAgeSeconds?: number;
  /** Independent of provider freshness: an evaluation outage breaks observed continuity. */
  maxEvaluationGapSeconds?: number;
  metrics?: Record<string, AutomationMetricObservation>;
  priceHistory?: Record<string, PriceObservation[]>;
}
export interface AutomationTransition {
  runtime: AutomationRuntime;
  intents: AutomationIntent[];
}

export function automationMetricKey(
  metric: AutomationMetric,
  assetId?: string,
): string {
  return metric === "strategyPnlPct" ? metric : `${metric}:${assetId}`;
}
function compare(
  value: Decimal,
  operator: AutomationOperator,
  threshold: string,
): boolean {
  return operator === "gte"
    ? value.gte(threshold)
    : operator === "lte"
      ? value.lte(threshold)
      : operator === "gt"
        ? value.gt(threshold)
        : value.lt(threshold);
}
function asOutcome(value: boolean): AutomationOutcome {
  return value ? "true" : "false";
}
function currentPrice(
  assetId: string,
  observation: PriceObservation | undefined,
  context: AutomationContext,
  at = context.nowMs,
): string | null {
  const result = evaluateCondition(
    {
      signalId: assetId,
      operator: "gte",
      threshold:
        "0.000000000000000000000000000000000000000000000000000000000001",
    },
    observation,
    at,
    context.maxObservationAgeSeconds ?? MAX_OBSERVATION_AGE_SECONDS,
  );
  return result.outcome === "unknown"
    ? null
    : (result.observedPriceUsd ?? null);
}

export function evaluateAutomationPredicate(
  predicate: AutomationPredicate,
  context: AutomationContext,
): AutomationOutcome {
  if (
    !Number.isFinite(context.nowMs) ||
    !Number.isFinite(
      context.maxObservationAgeSeconds ?? MAX_OBSERVATION_AGE_SECONDS,
    ) ||
    (context.maxObservationAgeSeconds ?? MAX_OBSERVATION_AGE_SECONDS) <= 0
  )
    return "unknown";
  if (predicate.type === "flow_action") {
    return (
      evaluateFlow(
        predicate.flow,
        context.prices,
        context.nowMs,
        context.maxObservationAgeSeconds,
      ).actions[predicate.actionNodeId]?.outcome ?? "unknown"
    );
  }
  if (predicate.type === "and" || predicate.type === "or") {
    const outcomes = predicate.conditions.map((condition) =>
      evaluateAutomationPredicate(condition, context),
    );
    if (predicate.type === "and")
      return outcomes.includes("false")
        ? "false"
        : outcomes.includes("unknown")
          ? "unknown"
          : "true";
    return outcomes.includes("true")
      ? "true"
      : outcomes.includes("unknown")
        ? "unknown"
        : "false";
  }
  if (predicate.type === "not") {
    const result = evaluateAutomationPredicate(predicate.condition, context);
    return result === "unknown" ? result : result === "true" ? "false" : "true";
  }
  if (predicate.type === "price") {
    const price = currentPrice(
      predicate.assetId,
      context.prices[predicate.assetId],
      context,
    );
    return price === null
      ? "unknown"
      : asOutcome(
          compare(new Quantity(price), predicate.operator, predicate.threshold),
        );
  }
  if (predicate.type === "price_change") {
    const current = currentPrice(
      predicate.assetId,
      context.prices[predicate.assetId],
      context,
    );
    const target = context.nowMs - predicate.windowSeconds * 1000;
    const historical = (context.priceHistory?.[predicate.assetId] ?? [])
      .filter(
        (value) => value.observedAt && Date.parse(value.observedAt) <= target,
      )
      .sort((a, b) => Date.parse(b.observedAt!) - Date.parse(a.observedAt!))[0];
    if (historical?.source !== context.prices[predicate.assetId]?.source)
      return "unknown";
    const baseline = currentPrice(
      predicate.assetId,
      historical,
      context,
      target,
    );
    return current === null || baseline === null
      ? "unknown"
      : asOutcome(
          compare(
            new Quantity(current).minus(baseline).div(baseline).times(100),
            predicate.operator,
            predicate.threshold,
          ),
        );
  }
  if (predicate.type === "metric") {
    const value =
      context.metrics?.[
        automationMetricKey(predicate.metric, predicate.assetId)
      ];
    const maxAge =
      (context.maxObservationAgeSeconds ?? MAX_OBSERVATION_AGE_SECONDS) * 1000;
    const observedMs = value?.observedAt ? Date.parse(value.observedAt) : NaN;
    if (
      !value ||
      !value.value ||
      !Number.isFinite(observedMs) ||
      observedMs > context.nowMs + 5000 ||
      context.nowMs - observedMs > maxAge
    )
      return "unknown";
    if (
      predicate.metric === "strategyPnlPct"
        ? value.source !== "ledger"
        : predicate.metric === "liquidityUsd"
          ? value.source !== "dexscreener"
          : value.source !== "coingecko"
    )
      return "unknown";
    if (!decimalSchema.safeParse(value.value).success) return "unknown";
    if (
      predicate.metric !== "strategyPnlPct" &&
      new Quantity(value.value).lt(0)
    )
      return "unknown";
    return asOutcome(
      compare(
        new Quantity(value.value),
        predicate.operator,
        predicate.threshold,
      ),
    );
  }
  if (predicate.type === "schedule") {
    const date = new Date(context.nowMs);
    if (predicate.after && context.nowMs < Date.parse(predicate.after))
      return "false";
    if (predicate.before && context.nowMs >= Date.parse(predicate.before))
      return "false";
    if (predicate.weekdays && !predicate.weekdays.includes(date.getUTCDay()))
      return "false";
    const minute = date.getUTCHours() * 60 + date.getUTCMinutes();
    const { startMinuteUtc: start, endMinuteUtc: end } = predicate;
    if (start !== undefined && end !== undefined && start > end)
      return asOutcome(minute >= start || minute < end);
    return asOutcome(
      (start === undefined || minute >= start) &&
        (end === undefined || minute < end),
    );
  }
  return "unknown";
}

export function createAutomationRuntime(
  id: string,
  nowMs = Date.now(),
  status: AutomationStatus = "draft",
): AutomationRuntime {
  const at = new Date(nowMs).toISOString();
  return {
    id,
    status,
    cycle: 1,
    sequence: 0,
    installments: 0,
    spentAtomic: "0",
    cycleSpentAtomic: "0",
    positionAtomic: "0",
    pendingIntent: null,
    nextDueAt: null,
    completedAt: null,
    createdAt: at,
    startedAt: null,
    updatedAt: at,
    blockedReason: null,
    pauseOrigin: null,
    exitRequested: false,
    triggers: {},
  };
}
export function armAutomation(
  runtime: AutomationRuntime,
  nowMs = Date.now(),
): AutomationRuntime {
  if (runtime.status !== "draft")
    throw new Error("Only a draft automation can be armed");
  return {
    ...structuredClone(runtime),
    status: "armed",
    updatedAt: new Date(nowMs).toISOString(),
  };
}
export function controlAutomation(
  runtime: AutomationRuntime,
  action: "pause" | "resume" | "stop",
  nowMs = Date.now(),
): AutomationRuntime {
  const next = structuredClone(runtime);
  if (action === "stop") {
    next.status = "stopped";
    next.nextDueAt = null;
    next.pauseOrigin = null;
  } else if (action === "pause") {
    if (!["armed", "running"].includes(next.status))
      throw new Error("Only an armed or running automation can be paused");
    next.status = "paused";
    next.pauseOrigin = "manual";
  } else {
    if (next.status !== "paused")
      throw new Error("Only a paused automation can be resumed");
    next.status =
      next.startedAt || next.pauseOrigin === "execution" ? "running" : "armed";
    next.pauseOrigin = null;
    next.blockedReason = null;
  }
  next.updatedAt = new Date(nowMs).toISOString();
  return next;
}

/** Only call after the executor proves that the intent was never signed/submitted. */
export function cancelAutomationIntent(
  runtime: AutomationRuntime,
  intentId: string,
  nowMs = Date.now(),
): AutomationRuntime {
  const next = structuredClone(runtime);
  if (next.pendingIntent?.id === intentId) {
    next.pendingIntent = null;
    next.updatedAt = new Date(nowMs).toISOString();
  }
  return next;
}

/** Include signal assets even when they differ from the token being traded. */
export function automationAssetIds(definition: AutomationDefinition): string[] {
  const assets = new Set([definition.action.assetId]);
  const pending: AutomationPredicate[] = [];
  if (definition.runWhile) pending.push(definition.runWhile);
  for (const key of ["start", "pause", "resume", "stop", "exit"] as const) {
    if (definition[key]) pending.push(definition[key]!.condition);
  }
  while (pending.length) {
    const condition = pending.pop()!;
    if (condition.type === "and" || condition.type === "or")
      pending.push(...condition.conditions);
    else if (condition.type === "not") pending.push(condition.condition);
    else if (condition.type === "flow_action") {
      for (const node of condition.flow.nodes) {
        if (node.type === "signal") assets.add(node.assetId);
        else if (node.type === "buy" || node.type === "sell")
          node.assetIds.forEach((id) => assets.add(id));
      }
    } else if ("assetId" in condition && condition.assetId)
      assets.add(condition.assetId);
  }
  return [...assets];
}

type InitialControlOutcome = AutomationOutcome | "inapplicable";
function initialControlOutcome(
  condition: AutomationPredicate,
  context: AutomationContext,
): InitialControlOutcome {
  if (condition.type === "metric" && condition.metric === "strategyPnlPct")
    return "inapplicable";
  if (condition.type === "not") {
    const result = initialControlOutcome(condition.condition, context);
    return result === "inapplicable" || result === "unknown"
      ? result
      : result === "true"
        ? "false"
        : "true";
  }
  if (condition.type === "and" || condition.type === "or") {
    const outcomes = condition.conditions.map((value) =>
      initialControlOutcome(value, context),
    );
    if (condition.type === "and")
      return outcomes.includes("false")
        ? "false"
        : outcomes.includes("inapplicable")
          ? "inapplicable"
          : outcomes.includes("unknown")
            ? "unknown"
            : "true";
    return outcomes.includes("true")
      ? "true"
      : outcomes.includes("unknown")
        ? "unknown"
        : outcomes.includes("inapplicable")
          ? "inapplicable"
          : "false";
  }
  return evaluateAutomationPredicate(condition, context);
}

/** Unknown safety controls cannot grant permission for another accumulation trade. */
export function unknownAutomationControls(
  definition: AutomationDefinition,
  context: AutomationContext,
  runtime: Pick<AutomationRuntime, "positionAtomic" | "spentAtomic">,
): ("pause" | "stop" | "exit")[] {
  return (["pause", "stop", "exit"] as const).filter(
    (key) =>
      (key !== "exit" || runtime.positionAtomic !== "0") &&
      definition[key] &&
      (runtime.positionAtomic === "0" && runtime.spentAtomic === "0"
        ? initialControlOutcome(definition[key]!.condition, context)
        : evaluateAutomationPredicate(definition[key]!.condition, context)) ===
        "unknown",
  );
}

function triggerFires(
  trigger: AutomationTrigger | undefined,
  previous: AutomationTriggerState | undefined,
  context: AutomationContext,
): {
  state?: AutomationTriggerState;
  fires: boolean;
  outcome: AutomationOutcome;
} {
  if (!trigger) return { fires: false, outcome: "false" };
  const outcome = evaluateAutomationPredicate(trigger.condition, context);
  const at = new Date(context.nowMs).toISOString();
  const previousMs = previous?.evaluatedAt
    ? Date.parse(previous.evaluatedAt)
    : NaN;
  const maxGap =
    context.maxEvaluationGapSeconds ??
    DEFAULT_AUTOMATION_EVALUATION_GAP_SECONDS;
  const observationsContinuous =
    Number.isFinite(previousMs) &&
    Number.isFinite(maxGap) &&
    maxGap > 0 &&
    context.nowMs >= previousMs &&
    context.nowMs - previousMs <= maxGap * 1000;
  // A fresh current price cannot prove what happened while the worker was absent.
  // Legacy checkpoints without evaluatedAt restart conservatively as well.
  const precedingOutcome = observationsContinuous
    ? previous?.outcome
    : undefined;
  const wanted = trigger.mode === "falling" ? "false" : "true";
  const crossed =
    trigger.mode === "rising"
      ? precedingOutcome === "false" && outcome === "true"
      : trigger.mode === "falling"
        ? precedingOutcome === "true" && outcome === "false"
        : outcome === "true";
  const contiguous = observationsContinuous && precedingOutcome === outcome;
  const since =
    outcome === wanted
      ? contiguous && previous?.since
        ? previous.since
        : at
      : null;
  const pendingEdge =
    outcome !== "unknown" &&
    outcome === wanted &&
    (crossed || Boolean(contiguous && previous?.pendingEdge));
  const eligible = trigger.mode === "level" ? outcome === "true" : pendingEdge;
  const cooldown =
    !previous?.lastFiredAt ||
    context.nowMs - Date.parse(previous.lastFiredAt) >=
      trigger.cooldownSeconds * 1000;
  const sustained =
    since !== null &&
    context.nowMs - Date.parse(since) >= trigger.sustainSeconds * 1000;
  const fires = eligible && cooldown && sustained;
  return {
    outcome,
    fires,
    state: {
      outcome,
      evaluatedAt: at,
      since,
      pendingEdge: fires ? false : pendingEdge,
      lastFiredAt: fires ? at : (previous?.lastFiredAt ?? null),
    },
  };
}
function baseBudget(definition: AutomationDefinition): bigint {
  return BigInt(
    definition.action.type === "dca"
      ? definition.action.budgetAtomic
      : definition.action.amountAtomic,
  );
}
function lifetimeBudget(definition: AutomationDefinition): bigint {
  return definition.lifetimeBudgetAtomic
    ? BigInt(definition.lifetimeBudgetAtomic)
    : baseBudget(definition) * BigInt(definition.repeat?.maxCycles ?? 1);
}

export function transitionAutomation(
  definition: AutomationDefinition,
  runtime: AutomationRuntime,
  context: AutomationContext,
): AutomationTransition {
  if (!Number.isFinite(context.nowMs))
    throw new Error("Invalid automation clock");
  const next = structuredClone(runtime);
  const intents: AutomationIntent[] = [];
  const at = new Date(context.nowMs).toISOString();
  if (next.status === "draft") return { runtime: next, intents };
  next.updatedAt = at;
  if (
    next.status === "completed" &&
    definition.repeat &&
    !next.pendingIntent &&
    next.completedAt &&
    next.cycle < definition.repeat.maxCycles &&
    context.nowMs - Date.parse(next.completedAt) >=
      definition.repeat.cooldownSeconds * 1000 &&
    BigInt(next.spentAtomic) < lifetimeBudget(definition)
  ) {
    next.status = "armed";
    next.cycle++;
    next.cycleSpentAtomic = "0";
    next.installments = 0;
    next.completedAt = null;
    next.nextDueAt = null;
    next.startedAt = null;
    // The prior known observation is retained: rearming cannot invent a crossing.
  }
  if (
    definition.expiresAt &&
    context.nowMs >= Date.parse(definition.expiresAt) &&
    next.status !== "completed"
  ) {
    next.status = "stopped";
    next.nextDueAt = null;
    next.blockedReason = "The configured end date was reached";
  }
  const events = Object.fromEntries(
    (["start", "pause", "resume", "stop", "exit"] as const).map((key) => {
      const result = triggerFires(definition[key], next.triggers[key], context);
      if (result.state) next.triggers[key] = result.state;
      return [key, result];
    }),
  ) as Record<
    "start" | "pause" | "resume" | "stop" | "exit",
    ReturnType<typeof triggerFires>
  >;
  if (events.stop.fires && !["stopped", "completed"].includes(next.status)) {
    next.status = "stopped";
    next.nextDueAt = null;
    next.pauseOrigin = null;
    next.blockedReason = null;
  }
  if (
    events.exit.fires &&
    BigInt(next.positionAtomic) > 0n &&
    next.pauseOrigin !== "execution"
  ) {
    next.exitRequested = true;
    next.status = "stopped";
    next.nextDueAt = null;
  }
  // Lifecycle controls must reach queued work before the executor can submit it.
  if (
    events.pause.fires &&
    (next.status === "running" || next.status === "armed")
  ) {
    next.status = "paused";
    next.pauseOrigin = "condition";
  } else if (
    next.status === "paused" &&
    next.pauseOrigin === "condition" &&
    events.resume.fires &&
    !events.pause.fires
  ) {
    next.status = next.startedAt ? "running" : "armed";
    next.pauseOrigin = null;
  }
  if (next.pendingIntent || next.pauseOrigin === "execution")
    return { runtime: next, intents };
  if (next.exitRequested && BigInt(next.positionAtomic) > 0n) {
    const intent: AutomationIntent = {
      id: `${next.id}:cycle:${next.cycle}:exit:${next.sequence}`,
      kind: "sell",
      assetId: definition.action.assetId,
      inputAtomic: next.positionAtomic,
      reason: "exit",
      slot: next.sequence++,
      cycle: next.cycle,
      dueAt: at,
    };
    next.pendingIntent = intent;
    intents.push(intent);
    return { runtime: next, intents };
  }
  if (["stopped", "completed"].includes(next.status))
    return { runtime: next, intents };
  if (next.status === "paused") return { runtime: next, intents };
  if (next.status === "armed") {
    if (definition.start && !events.start.fires) {
      next.blockedReason =
        events.start.outcome === "unknown"
          ? "Start condition data is missing or stale"
          : null;
      return { runtime: next, intents };
    }
    next.status = "running";
    next.startedAt = at;
    next.nextDueAt = at;
    next.blockedReason = null;
  }
  const unknownControls = unknownAutomationControls(definition, context, next);
  if (unknownControls.length) {
    next.blockedReason = `Waiting for fresh ${unknownControls.join("/")} condition data before trading`;
    return { runtime: next, intents };
  }
  const runCondition = definition.runWhile
    ? evaluateAutomationPredicate(definition.runWhile, context)
    : "true";
  if (runCondition !== "true") {
    next.blockedReason =
      runCondition === "unknown"
        ? "Installment condition data is missing or stale"
        : "Waiting for the installment condition";
    return { runtime: next, intents };
  }
  next.blockedReason = null;
  const action = definition.action;
  const remainingLifetime =
    lifetimeBudget(definition) - BigInt(next.spentAtomic);
  const remainingCycle = baseBudget(definition) - BigInt(next.cycleSpentAtomic);
  if (
    remainingLifetime <= 0n ||
    remainingCycle <= 0n ||
    (action.type === "dca" &&
      action.maxInstallments &&
      next.installments >= action.maxInstallments)
  ) {
    next.status = "completed";
    next.completedAt = at;
    next.nextDueAt = null;
    return { runtime: next, intents };
  }
  const dueMs = next.nextDueAt ? Date.parse(next.nextDueAt) : context.nowMs;
  if (context.nowMs < dueMs) return { runtime: next, intents };
  const amount = BigInt(
    action.type === "dca" ? action.installmentAtomic : action.amountAtomic,
  );
  const inputAtomic =
    (amount < remainingCycle ? amount : remainingCycle) < remainingLifetime
      ? amount < remainingCycle
        ? amount
        : remainingCycle
      : remainingLifetime;
  // Pick the latest due slot after a delay; missed slots never become a burst of orders.
  const interval = action.type === "dca" ? action.intervalSeconds * 1000 : 0;
  const scheduledMs = interval
    ? dueMs + Math.floor((context.nowMs - dueMs) / interval) * interval
    : dueMs;
  const intent: AutomationIntent = {
    id: `${next.id}:cycle:${next.cycle}:slot:${next.sequence}`,
    kind: action.type === "dca" ? action.direction : action.type,
    assetId: action.assetId,
    inputAtomic: inputAtomic.toString(),
    reason: action.type === "dca" ? "installment" : "action",
    slot: next.sequence++,
    cycle: next.cycle,
    dueAt: new Date(scheduledMs).toISOString(),
  };
  next.pendingIntent = intent;
  next.nextDueAt = interval
    ? new Date(scheduledMs + interval).toISOString()
    : null;
  intents.push(intent);
  return { runtime: next, intents };
}

export function settleAutomationIntent(
  runtime: AutomationRuntime,
  intentId: string,
  outcome: {
    status: "confirmed" | "failed";
    spentAtomic?: string;
    receivedAtomic?: string;
  },
  nowMs = Date.now(),
): AutomationRuntime {
  const next = structuredClone(runtime);
  const intent = next.pendingIntent;
  if (!intent || intent.id !== intentId) return next;
  const at = new Date(nowMs).toISOString();
  if (outcome.status === "confirmed") {
    const spent =
      outcome.spentAtomic === undefined
        ? BigInt(intent.inputAtomic)
        : BigInt(outcome.spentAtomic);
    if (spent <= 0n || spent > BigInt(intent.inputAtomic))
      throw new Error("Confirmed spend exceeds the authorised intent");
    const received = BigInt(outcome.receivedAtomic ?? "0");
    if (received < 0n || received > U64_MAX)
      throw new Error("Invalid confirmed output amount");
    if (intent.reason === "exit") {
      next.positionAtomic = (
        BigInt(next.positionAtomic) > spent
          ? BigInt(next.positionAtomic) - spent
          : 0n
      ).toString();
      next.exitRequested = BigInt(next.positionAtomic) > 0n;
    } else {
      next.spentAtomic = (BigInt(next.spentAtomic) + spent).toString();
      next.cycleSpentAtomic = (
        BigInt(next.cycleSpentAtomic) + spent
      ).toString();
      next.installments++;
      if (intent.kind === "buy")
        next.positionAtomic = (
          BigInt(next.positionAtomic) + received
        ).toString();
      if (intent.reason === "action" && next.status !== "stopped") {
        next.status = "completed";
        next.completedAt = at;
      }
    }
    next.blockedReason = null;
  } else {
    next.blockedReason = "Execution failed; review and resume explicitly";
    if (next.status !== "stopped" || intent.reason === "exit") {
      next.status = "paused";
      next.pauseOrigin = "execution";
    }
  }
  next.pendingIntent = null;
  next.updatedAt = at;
  return next;
}
