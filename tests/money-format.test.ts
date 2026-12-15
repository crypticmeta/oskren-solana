import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import {
  editablePrice,
  exactPrice,
  money,
  usdcAmount,
} from "../src/core/money";
import { number, quantity } from "../src/client/format";

describe("decimal display rounding", () => {
  it("keeps user-set trigger prices exact instead of rounding them as market quotes", () => {
    expect(exactPrice("10.004")).toBe("$10.004");
    expect(exactPrice("0.000000000000000001")).toBe("$0.000000000000000001");
    expect(exactPrice("9007199254740993.0010")).toBe(
      "$9,007,199,254,740,993.0010",
    );
    expect(exactPrice("95000")).toBe("$95,000.00");
    expect(exactPrice("0.")).toBe("—");
  });
  it("rounds USD half cents exactly and suppresses negative zero", () => {
    expect(money("1.005")).toBe("$1.01");
    expect(money("2.675")).toBe("$2.68");
    expect(money("-1.005")).toBe("-$1.01");
    expect(money("-0.004")).toBe("$0.00");
    expect(money("0")).toBe("$0.00");
    expect(money(new Decimal("999.995"))).toBe("$1,000.00");
  });
  it("keeps large decimal string integers exact", () => {
    expect(money("9007199254740993.125")).toBe("$9,007,199,254,740,993.13");
    expect(number("9007199254740993")).toBe("9,007,199,254,740,993");
    expect(usdcAmount("9007199254740993.123456")).toBe(
      "9,007,199,254,740,993.123456",
    );
  });
  it("shows adaptive positive and negative unit prices without false zero", () => {
    expect(money("0.123456", true)).toBe("$0.1235");
    expect(money("-0.0000123456", true)).toBe("-$0.00001235");
    expect(money("0.1", true)).toBe("$0.10");
    expect(money("0.99999", true)).toBe("$1.00");
    expect(money("0.000000001", true)).toBe("$0.000000001");
    expect(money("0.0000000000001", true)).toBe("<$0.000000000001");
    expect(money("-0.0000000000001", true)).toBe(">-$0.000000000001");
    expect(money("-0", true)).toBe("$0.00");
  });
  it("preserves six-digit USDC budgets independently of USD valuations", () => {
    expect(usdcAmount("1234.123456")).toBe("1,234.123456");
    expect(usdcAmount("0.000001")).toBe("0.000001");
    expect(usdcAmount("12.3456785")).toBe("12.345679");
    expect(usdcAmount("1000.000000")).toBe("1,000");
    expect(money("12.3456785")).toBe("$12.35");
  });
  it("distinguishes atomic tiny holdings from actual zero", () => {
    expect(number(quantity("1", 9))).toBe("0.000000001");
    expect(number(quantity("0", 9))).toBe("0");
    expect(number("0.000000000000000001", 18)).toBe("0.000000000000000001");
    expect(number("0.0000000000001")).toBe("<0.000000000001");
    expect(number("-0.0000000000001")).toBe(">-0.000000000001");
    expect(number("-0")).toBe("0");
    expect(number("1.2345675")).toBe("1.234568");
  });
  it.each(["", "invalid", "NaN", "Infinity", "-Infinity"])(
    "handles missing or nonfinite values: %s",
    (value) => {
      expect(money(value)).toBe("—");
      expect(usdcAmount(value)).toBe("—");
      expect(number(value)).toBe("—");
      expect(editablePrice(value)).toBe("");
    },
  );
  it("populates plain price inputs without changing typing precision", () => {
    expect(editablePrice("1234.56789999999")).toBe("1234.57");
    expect(editablePrice("0.0000123456789")).toBe("0.00001235");
    expect(editablePrice("0.0000000000001")).toBe("0.0000000000001");
    expect(editablePrice("-0")).toBe("0");
  });
});
