import Decimal from "decimal.js";
import { ASSETS, getAsset } from "./registry";
import { conditionSchema, entryBudgetSchema } from "./validation";
import type {
  Asset,
  Basket,
  Condition,
  EvaluationResult,
  PaperSaleResult,
  PaperPurchaseResult,
  PlanAllocation,
  Portfolio,
  PriceObservation,
  Prices,
  SaleBasisPoints,
} from "./types";

const Money = Decimal.clone({ precision: 200, rounding: Decimal.ROUND_DOWN });
export const MAX_OBSERVATION_AGE_SECONDS = 120;
const FUTURE_TOLERANCE_MS = 5_000;

function atomic(value: string): bigint {
  if (!/^(?:0|[1-9]\d{0,77})$/.test(value))
    throw new Error("Invalid atomic-unit amount");
  return BigInt(value);
}

type CheckedPrice =
  | { ok: true; price: Decimal; observedAt: string }
  | { ok: false; reason: string };

function checkedPrice(
  observation: PriceObservation | undefined,
  expectedAssetId: string,
  nowMs: number,
  maxAgeSeconds: number,
): CheckedPrice {
  if (!observation)
    return { ok: false, reason: "Price observation is missing" };
  if (observation.assetId !== expectedAssetId)
    return { ok: false, reason: "Price asset identity does not match" };
  if (observation.source !== "coingecko" && observation.source !== "replay") {
    return { ok: false, reason: "Price source is unsupported" };
  }
  if (
    !Number.isFinite(nowMs) ||
    !Number.isFinite(maxAgeSeconds) ||
    maxAgeSeconds <= 0
  ) {
    return {
      ok: false,
      reason: "Invalid evaluation clock or freshness policy",
    };
  }
  const observedMs =
    observation.observedAt === null ? NaN : Date.parse(observation.observedAt);
  const fetchedMs = Date.parse(observation.fetchedAt);
  if (!Number.isFinite(observedMs) || !Number.isFinite(fetchedMs)) {
    return { ok: false, reason: "Price timestamp is missing or invalid" };
  }
  if (
    observedMs > nowMs + FUTURE_TOLERANCE_MS ||
    fetchedMs > nowMs + FUTURE_TOLERANCE_MS ||
    observedMs > fetchedMs + FUTURE_TOLERANCE_MS
  ) {
    return {
      ok: false,
      reason: "Price timestamp is implausibly in the future",
    };
  }
  if (nowMs - observedMs > maxAgeSeconds * 1000)
    return { ok: false, reason: "Price observation is stale" };
  const value = observation.priceUsd;
  if (
    typeof value !== "string" ||
    value.length > 120 ||
    !/^(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d{1,3})?$/i.test(value)
  ) {
    return { ok: false, reason: "Price is missing or malformed" };
  }
  try {
    const price = new Money(value);
    if (!price.isFinite() || !price.gt(0))
      return { ok: false, reason: "Price must be finite and positive" };
    return { ok: true, price, observedAt: observation.observedAt! };
  } catch {
    return { ok: false, reason: "Price is malformed" };
  }
}

export function evaluateCondition(
  condition: Condition,
  observation: PriceObservation | undefined,
  nowMs = Date.now(),
  maxAgeSeconds = MAX_OBSERVATION_AGE_SECONDS,
): EvaluationResult {
  const evaluatedAt = new Date(
    Number.isFinite(nowMs) ? nowMs : 0,
  ).toISOString();
  const parsed = conditionSchema.safeParse({
    signalId: condition.signalId,
    operator: condition.operator,
    threshold: condition.threshold,
  });
  if (!parsed.success)
    return {
      outcome: "unknown",
      reason: "Rule condition is invalid",
      evaluatedAt,
    };
  const checked = checkedPrice(
    observation,
    condition.signalId,
    nowMs,
    maxAgeSeconds,
  );
  if (!checked.ok)
    return { outcome: "unknown", reason: checked.reason, evaluatedAt };
  const result =
    condition.operator === "lte"
      ? checked.price.lte(condition.threshold)
      : checked.price.gte(condition.threshold);
  return {
    outcome: result ? "true" : "false",
    reason: result
      ? "The price threshold is satisfied"
      : "The price threshold is not satisfied",
    observedPriceUsd: checked.price.toFixed(),
    observedAt: checked.observedAt,
    evaluatedAt,
  };
}

export function calculateSaleAtomic(
  allocatedAtomic: string,
  sellBps: SaleBasisPoints,
): string {
  if (![2500, 5000, 10000].includes(sellBps))
    throw new Error("Unsupported sale percentage");
  return ((atomic(allocatedAtomic) * BigInt(sellBps)) / 10000n).toString();
}

export function allocatePlan(
  basket: Basket,
  portfolio: Portfolio,
  sellBps: SaleBasisPoints,
  catalog: readonly Asset[] = ASSETS,
): PlanAllocation[] {
  if (
    basket.assetIds.length < 1 ||
    basket.assetIds.length > 5 ||
    new Set(basket.assetIds).size !== basket.assetIds.length
  )
    throw new Error("Invalid basket membership");
  return basket.assetIds.map((assetId) => {
    if (!getAsset(assetId, catalog)?.canSell)
      throw new Error("Unsupported sale target");
    if (portfolio.tokenRestrictions?.[assetId])
      throw new Error(portfolio.tokenRestrictions[assetId]);
    const allocatedAtomic = portfolio.balances[assetId] ?? "0";
    const saleAtomic = calculateSaleAtomic(allocatedAtomic, sellBps);
    const reserved = atomic(portfolio.reserved[assetId] ?? "0");
    if (atomic(saleAtomic) + reserved > atomic(allocatedAtomic))
      throw new Error("Insufficient unreserved balance");
    return { assetId, allocatedAtomic, saleAtomic };
  });
}

export function reserveAllocations(
  portfolio: Portfolio,
  allocations: PlanAllocation[],
): Portfolio {
  const next: Portfolio = { ...portfolio, reserved: { ...portfolio.reserved } };
  for (const allocation of allocations) {
    const inputAssetId = allocation.inputAssetId || allocation.assetId;
    const current = atomic(next.reserved[inputAssetId] ?? "0");
    const total = current + atomic(allocation.saleAtomic);
    if (total > atomic(next.balances[inputAssetId] ?? "0"))
      throw new Error("Insufficient unreserved balance");
    next.reserved[inputAssetId] = total.toString();
  }
  return next;
}

export function releaseAllocations(
  portfolio: Portfolio,
  allocations: PlanAllocation[],
): Portfolio {
  const next: Portfolio = { ...portfolio, reserved: { ...portfolio.reserved } };
  for (const allocation of allocations) {
    const inputAssetId = allocation.inputAssetId || allocation.assetId;
    const current = atomic(next.reserved[inputAssetId] ?? "0");
    const release = atomic(allocation.saleAtomic);
    if (release > current)
      throw new Error("Cannot release more than the reserved balance");
    next.reserved[inputAssetId] = (current - release).toString();
  }
  return next;
}

/** Move simulated proceeds into spendable practice cash once, without mutating the snapshot. */
export function prepareEntryFunding(portfolio: Portfolio): Portfolio {
  const cash =
    atomic(portfolio.balances["usd-coin"] || "0") +
    atomic(portfolio.paperUsdcAtomic);
  atomic(cash.toString());
  return {
    ...portfolio,
    balances: { ...portfolio.balances, "usd-coin": cash.toString() },
    reserved: { ...portfolio.reserved },
    paperUsdcAtomic: "0",
    paperModified: true,
  };
}

export function allocateEntryPlan(
  basket: Basket,
  portfolio: Portfolio,
  budgetUsdc: string,
  catalog: readonly Asset[] = ASSETS,
): PlanAllocation[] {
  const budget = entryBudgetSchema.safeParse(budgetUsdc);
  if (!budget.success)
    throw new Error(
      "Enter a USDC budget above zero and at most 10,000, with up to six decimal places",
    );
  if (
    basket.assetIds.length < 1 ||
    basket.assetIds.length > 5 ||
    new Set(basket.assetIds).size !== basket.assetIds.length
  )
    throw new Error("Invalid basket membership");
  for (const assetId of basket.assetIds)
    if (!getAsset(assetId, catalog)?.canSell)
      throw new Error("Unsupported Entry target");
  const total = BigInt(new Money(budget.data).mul(1_000_000).toFixed(0));
  const legs = BigInt(basket.assetIds.length);
  if (total < legs)
    throw new Error(
      "The budget must cover at least one USDC atomic unit per token",
    );
  if (portfolio.tokenRestrictions?.["usd-coin"])
    throw new Error(portfolio.tokenRestrictions["usd-coin"]);
  for (const assetId of basket.assetIds)
    if (portfolio.tokenRestrictions?.[assetId])
      throw new Error(portfolio.tokenRestrictions[assetId]);
  const allocatedAtomic = portfolio.balances["usd-coin"] || "0";
  if (
    total + atomic(portfolio.reserved["usd-coin"] || "0") >
    atomic(allocatedAtomic)
  )
    throw new Error("Insufficient unreserved USDC balance");
  const perLeg = total / legs;
  const remainder = total % legs;
  // Frozen basket order assigns leftover atomic units deterministically.
  return basket.assetIds.map((assetId, index) => ({
    assetId,
    inputAssetId: "usd-coin",
    allocatedAtomic,
    saleAtomic: (perLeg + (BigInt(index) < remainder ? 1n : 0n)).toString(),
  }));
}

export function simulatePaperSale(
  assetId: string,
  quantityAtomic: string,
  prices: Prices,
  nowMs = Date.now(),
  catalog: readonly Asset[] = ASSETS,
): PaperSaleResult {
  const asset = getAsset(assetId, catalog);
  if (!asset?.canSell)
    return { ok: false, reason: "Asset is not an eligible paper sale target" };
  let quantity: bigint;
  try {
    quantity = atomic(quantityAtomic);
  } catch {
    return { ok: false, reason: "Invalid sale quantity" };
  }
  if (quantity === 0n)
    return { ok: false, reason: "Sale quantity rounds down to zero" };
  const token = checkedPrice(
    prices[assetId],
    assetId,
    nowMs,
    MAX_OBSERVATION_AGE_SECONDS,
  );
  if (!token.ok)
    return { ok: false, reason: `${asset.symbol}: ${token.reason}` };
  const usdc = checkedPrice(
    prices["usd-coin"],
    "usd-coin",
    nowMs,
    MAX_OBSERVATION_AGE_SECONDS,
  );
  if (!usdc.ok) return { ok: false, reason: `USDC: ${usdc.reason}` };
  if (prices[assetId].source !== prices["usd-coin"].source) {
    return {
      ok: false,
      reason: "Cannot mix replay and live observations in a paper valuation",
    };
  }
  const proceeds = new Money(quantity.toString())
    .div(new Money(10).pow(asset.decimals))
    .mul(token.price)
    .div(usdc.price)
    .mul(1_000_000)
    .floor();
  if (proceeds.lte(0))
    return {
      ok: false,
      reason: "Estimated proceeds are below one USDC atomic unit",
    };
  return {
    ok: true,
    proceedsUsdcAtomic: proceeds.toFixed(0),
    tokenPriceUsd: token.price.toFixed(),
    usdcPriceUsd: usdc.price.toFixed(),
    tokenObservedAt: token.observedAt,
    usdcObservedAt: usdc.observedAt,
  };
}

export function simulatePaperPurchase(
  assetId: string,
  quantityUsdcAtomic: string,
  prices: Prices,
  nowMs = Date.now(),
  catalog: readonly Asset[] = ASSETS,
): PaperPurchaseResult {
  const asset = getAsset(assetId, catalog);
  if (!asset?.canSell)
    return { ok: false, reason: "Asset is not an eligible paper Entry target" };
  let quantity: bigint;
  try {
    quantity = atomic(quantityUsdcAtomic);
  } catch {
    return { ok: false, reason: "Invalid USDC spend amount" };
  }
  if (quantity === 0n)
    return { ok: false, reason: "USDC spend rounds down to zero" };
  if (quantity > 10_000_000_000n)
    return { ok: false, reason: "The maximum Entry budget is 10,000 USDC" };
  const token = checkedPrice(
    prices[assetId],
    assetId,
    nowMs,
    MAX_OBSERVATION_AGE_SECONDS,
  );
  if (!token.ok)
    return { ok: false, reason: `${asset.symbol}: ${token.reason}` };
  const usdc = checkedPrice(
    prices["usd-coin"],
    "usd-coin",
    nowMs,
    MAX_OBSERVATION_AGE_SECONDS,
  );
  if (!usdc.ok) return { ok: false, reason: `USDC: ${usdc.reason}` };
  if (prices[assetId].source !== prices["usd-coin"].source)
    return {
      ok: false,
      reason: "Cannot mix replay and live observations in a paper valuation",
    };
  const received = new Money(quantity.toString())
    .div(1_000_000)
    .mul(usdc.price)
    .div(token.price)
    .mul(new Money(10).pow(asset.decimals))
    .floor();
  if (received.lte(0))
    return {
      ok: false,
      reason: "Estimated purchase is below one token atomic unit",
    };
  const receivedAtomic = received.toFixed(0);
  try {
    atomic(receivedAtomic);
  } catch {
    return {
      ok: false,
      reason: "The estimated token amount is too large. Try a smaller budget.",
    };
  }
  return {
    ok: true,
    receivedAtomic,
    spentUsdcAtomic: quantity.toString(),
    tokenPriceUsd: token.price.toFixed(),
    usdcPriceUsd: usdc.price.toFixed(),
    tokenObservedAt: token.observedAt,
    usdcObservedAt: usdc.observedAt,
  };
}
