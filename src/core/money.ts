import Decimal from "decimal.js";

// Display rounding never changes the atomic quantities used by transactions.
// Keep string inputs decimal throughout, including integers beyond Number's range.
const DisplayDecimal = Decimal.clone({ rounding: Decimal.ROUND_HALF_UP });
const MAX_PRICE_DECIMALS = 12;
const CUTOFF = "0.000000000001";
type Value = string | number | Decimal;
function parse(value: Value): Decimal | null {
  try {
    const result = new DisplayDecimal(value);
    return result.isFinite() && result.e <= 1000 ? result : null;
  } catch {
    return null;
  }
}
function fixed(value: Decimal, places: number, trim = false): string {
  let text = value.toFixed(places, Decimal.ROUND_HALF_UP);
  if (/^-0(?:\.0*)?$/.test(text)) text = text.slice(1);
  return trim && text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}
function grouped(text: string): string {
  const [integer, fraction] = text.split(".");
  return (
    integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    (fraction === undefined ? "" : `.${fraction}`)
  );
}
function pricePlaces(value: Decimal): number {
  return value.abs().gte(1) || value.isZero()
    ? 2
    : Math.min(MAX_PRICE_DECIMALS, Math.max(2, 3 - value.e));
}
function cutoff(value: Decimal, currency = ""): string {
  return value.isNegative()
    ? `>-${currency}${CUTOFF}`
    : `<${currency}${CUTOFF}`;
}

/** USDC allocations retain up to six decimal places, rather than USD cents. */
export function usdcAmount(value: string): string {
  const parsed = parse(value);
  return parsed ? grouped(fixed(parsed, 6, true)) : "—";
}

/** USD valuations use cents; unit prices retain four significant sub-dollar digits. */
export function money(value: Value, small = false): string {
  const parsed = parse(value);
  if (!parsed) return "—";
  if (small && !parsed.isZero() && parsed.abs().lt(CUTOFF))
    return cutoff(parsed, "$");
  let places = small ? pricePlaces(parsed) : 2;
  const rounded = parsed.toDecimalPlaces(places, Decimal.ROUND_HALF_UP);
  if (small && rounded.abs().gte(1)) places = 2;
  const plain = fixed(parsed, places, small);
  const [integer, fraction = ""] = plain.split(".");
  const text = grouped(`${integer}.${fraction.padEnd(2, "0")}`);
  return text.startsWith("-") ? `-$${text.slice(1)}` : `$${text}`;
}

/** User-set trigger prices are rules, so never round them like market quotes. */
export function exactPrice(value: string): string {
  const input = value.trim();
  if (input.length > 1000 || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(input))
    return "—";
  const parsed = parse(input);
  if (!parsed) return "—";
  const decimals = Math.max(2, input.split(".")[1]?.length ?? 0);
  const text = grouped(fixed(parsed, decimals));
  return text.startsWith("-") ? `-$${text.slice(1)}` : `$${text}`;
}

/** Quantities preserve large integers and distinguish tiny holdings from zero. */
export function formatDecimalNumber(
  value: string | number,
  maximumFractionDigits = 6,
): string {
  const parsed = parse(value);
  if (!parsed) return "—";
  const maximum = Number.isFinite(maximumFractionDigits)
    ? Math.min(100, Math.max(0, Math.floor(maximumFractionDigits)))
    : 6;
  let places = maximum;
  if (
    !parsed.isZero() &&
    parsed.toDecimalPlaces(places, Decimal.ROUND_HALF_UP).isZero()
  ) {
    if (parsed.abs().lt(CUTOFF)) return cutoff(parsed);
    places = Math.min(MAX_PRICE_DECIMALS, Math.max(places, 3 - parsed.e));
  }
  return grouped(fixed(parsed, places, true));
}

/** Format a provider price once when populating an input, never on each keystroke.
 * Below the display cutoff, retain the exact decimal rather than a comparison sign.
 */
export function editablePrice(value: Value): string {
  const parsed = parse(value);
  if (!parsed) return "";
  if (!parsed.isZero() && parsed.abs().lt(CUTOFF)) {
    return parsed.e >= -1000 ? parsed.toFixed() : "";
  }
  const places = pricePlaces(parsed);
  const rounded = parsed.toDecimalPlaces(places, Decimal.ROUND_HALF_UP);
  return fixed(parsed, rounded.abs().gte(1) ? 2 : places, true);
}
