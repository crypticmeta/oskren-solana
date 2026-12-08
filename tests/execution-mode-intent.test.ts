import { describe, expect, it } from "vitest";
import {
  resolveExecutionMode,
  withoutModeIntent,
} from "../src/client/execution-mode-intent";

describe("mode intent from landing visits", () => {
  it("opens Demo after a previous Live selection", () => {
    expect(
      resolveExecutionMode({
        search: "?mode=demo",
        hash: "",
        stored: "wallet",
      }),
    ).toBe("paper");
  });

  it("opens Live after a previous Demo selection", () => {
    expect(
      resolveExecutionMode({ search: "?mode=live", hash: "", stored: "paper" }),
    ).toBe("wallet");
  });

  it.each(["?mode=live", "?mode=demo", "", "?mode=invalid"])(
    "shared templates force Demo over %s and stored Live",
    (search) => {
      expect(
        resolveExecutionMode({
          search,
          hash: "#rule=shared-settings",
          stored: "wallet",
        }),
      ).toBe("paper");
    },
  );

  it.each(["?mode=wallet", "?mode=LIVE", "?mode=", "?mode=demo&mode=live"])(
    "ignores invalid or ambiguous intent %s",
    (search) => {
      expect(resolveExecutionMode({ search, hash: "", stored: "wallet" })).toBe(
        "wallet",
      );
      expect(resolveExecutionMode({ search, hash: "", stored: null })).toBe(
        "paper",
      );
    },
  );

  it("retains an ordinary stored mode without treating unrelated fragments as templates", () => {
    expect(
      resolveExecutionMode({
        search: "?utm_source=x",
        hash: "#main",
        stored: "wallet",
      }),
    ).toBe("wallet");
    expect(
      resolveExecutionMode({ search: "", hash: "", stored: "invalid" }),
    ).toBe("paper");
  });

  it("consumes only the mode intent, preserving referral parameters and the rule fragment", () => {
    expect(
      withoutModeIntent(
        "https://app.oskren.space/rules?mode=live&utm_source=x#rule=abc",
      ),
    ).toBe("https://app.oskren.space/rules?utm_source=x#rule=abc");
  });

  it("lets a later manual Demo selection survive refresh after the Live visit was consumed", () => {
    const href = withoutModeIntent("https://app.oskren.space/rules?mode=live");
    const url = new URL(href);
    expect(
      resolveExecutionMode({
        search: url.search,
        hash: url.hash,
        stored: "paper",
      }),
    ).toBe("paper");
  });
});
