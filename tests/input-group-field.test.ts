import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InputGroupField } from "../src/components/ui/input-group-field";

describe("input group field feedback", () => {
  it("associates a visible validation error with its labelled input and existing guidance", () => {
    const html = renderToStaticMarkup(
      createElement(InputGroupField, {
        id: "budget",
        label: "USDC budget",
        hint: "Uses existing USDC.",
        error: "The maximum budget is 10,000 USDC",
        "aria-describedby": "funding-note",
        value: "10001",
        readOnly: true,
      }),
    );
    expect(html).toContain('<label for="budget"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(
      'aria-describedby="funding-note budget-hint budget-error"',
    );
    expect(html).toContain('id="budget-error" role="alert"');
    expect(html).toContain("The maximum budget is 10,000 USDC");
  });

  it("removes error announcements and their association when the field becomes valid", () => {
    const html = renderToStaticMarkup(
      createElement(InputGroupField, {
        id: "threshold",
        label: "Threshold in USD",
        hint: "Set your trigger price.",
        value: "200",
        readOnly: true,
      }),
    );
    expect(html).toContain('aria-describedby="threshold-hint"');
    expect(html).not.toContain("threshold-error");
    expect(html).not.toContain('aria-invalid="true"');
    expect(html).not.toContain('role="alert"');
  });
});
