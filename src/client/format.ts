import Decimal from "decimal.js";
import type { Asset, Prices, PriceObservation } from "@/core/types";

export function isPriceFresh(
  observation?: PriceObservation,
  maxAgeSeconds = 120,
): boolean {
  if (!observation?.observedAt) return false;
  const observed = Date.parse(observation.observedAt);
  const fetched = Date.parse(observation.fetchedAt);
  const now = Date.now();
  return (
    Number.isFinite(observed) &&
    Number.isFinite(fetched) &&
    now - observed <= maxAgeSeconds * 1000 &&
    observed <= now + 5000 &&
    fetched <= now + 5000 &&
    observed <= fetched + 5000
  );
}

export function quantity(atomic: string, decimals: number): string {
  return new Decimal(atomic || "0")
    .div(new Decimal(10).pow(decimals))
    .toString();
}

export function number(
  value: string | number,
  maximumFractionDigits = 6,
): string {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? new Intl.NumberFormat("en-US", { maximumFractionDigits }).format(parsed)
    : "—";
}

export { money } from "@/core/money";

export function assetValue(
  asset: Asset,
  atomic: string,
  prices: Prices,
): Decimal | null {
  const price = prices[asset.id]?.priceUsd;
  try {
    if (
      !price ||
      !new Decimal(price).isFinite() ||
      !new Decimal(price).isPositive()
    )
      return null;
    return new Decimal(quantity(atomic, asset.decimals)).mul(price);
  } catch {
    return null;
  }
}

export function time(value?: string | null): string {
  if (!value) return "Not yet";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(date);
}

export function shortAddress(value: string): string {
  return `${value.slice(0, 5)}…${value.slice(-5)}`;
}
