import type Decimal from "decimal.js";

/** USDC budgets are token quantities, not two-decimal USD valuations. */
export function usdcAmount(value: string): string {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 }).format(
        parsed,
      )
    : "—";
}

export function money(value: string | number | Decimal, small = false): string {
  const parsed = Number(value.toString());
  return Number.isFinite(parsed)
    ? new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits:
          small && parsed > 0 && parsed < 1
            ? Math.min(12, Math.max(2, 6 - Math.ceil(Math.log10(parsed))))
            : 2,
      }).format(parsed)
    : "—";
}
