import { describe, expect, it } from "vitest";
import {
  resolveExecutionMode,
  withoutModeIntent,
} from "../src/client/execution-mode-intent";

describe("public Live visits", () => {
  it.each([
    "",
    "?mode=live",
    "?mode=demo",
    "?mode=paper",
    "?mode=invalid",
    "?mode=demo&mode=live",
  ])(
    "uses wallet execution for %s regardless of stale storage or shared settings",
    (search) => {
      for (const hash of ["", "#rule=shared-settings", "#main"])
        for (const stored of [null, "paper", "wallet", "invalid"])
          expect(resolveExecutionMode({ search, hash, stored })).toBe("wallet");
    },
  );
  it("removes obsolete mode selection while retaining referral parameters and an unactivated template", () => {
    expect(
      withoutModeIntent(
        "https://app.oskren.space/rules?mode=demo&utm_source=x#rule=abc",
      ),
    ).toBe("https://app.oskren.space/rules?utm_source=x#rule=abc");
  });
});
