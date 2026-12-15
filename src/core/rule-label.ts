import { exactPrice, usdcAmount } from "./money";
import { ASSETS, getAsset } from "./registry";
import { positiveDecimalSchema } from "./validation";
import type { Asset, Condition } from "./types";

/** A rule describes itself; its UUID is the independent identity. */
export function ruleLabel(
  rule: Condition & {
    sellBps: number;
    direction?: "entry" | "exit" | "both";
    budgetUsdc?: string;
  },
  basketName: string,
  entryBasketName?: string,
  catalog: readonly Asset[] = ASSETS,
): string {
  const signal = getAsset(rule.signalId, catalog)?.symbol || "Asset";
  const comparison = rule.operator === "lte" ? "≤" : "≥";
  const price = positiveDecimalSchema.safeParse(rule.threshold).success
    ? exactPrice(rule.threshold)
    : "your price";
  if (rule.direction === "entry" || rule.direction === "both") {
    const budget = positiveDecimalSchema.safeParse(rule.budgetUsdc).success
      ? `${usdcAmount(rule.budgetUsdc!)} USDC`
      : "your USDC budget";
    if (rule.direction === "both")
      return `${signal} ${comparison} ${price} → Buy ${entryBasketName || "your buy basket"} with ${budget} AND Sell ${rule.sellBps / 100}% of ${basketName || "your sell basket"} → USDC`;
    return `${signal} ${comparison} ${price} → Buy ${basketName || "your basket"} with ${budget}`;
  }
  return `${signal} ${comparison} ${price} → Sell ${rule.sellBps / 100}% of ${basketName || "your basket"} → USDC`;
}
