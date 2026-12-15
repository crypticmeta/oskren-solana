import { describe, expect, it } from "vitest";
import { activationStatusCopy } from "../src/client/activation-status";
describe("recovered activation progress", () => {
  it.each(["submitted", "outcome_unknown"])(
    "does not promise monitoring for %s funding",
    (status) => {
      expect(
        activationStatusCopy({ status, activation: { status: "pending" } })
          .title,
      ).toBe("Confirming funding");
    },
  );
  it("keeps confirmed-but-unchecked allocation pending", () => {
    expect(
      activationStatusCopy({
        status: "confirmed",
        activation: { status: "pending" },
      }).title,
    ).toBe("Checking allocation");
  });
  it("preserves a recoverable allocation error", () => {
    expect(
      activationStatusCopy({
        status: "confirmed",
        activation: { status: "pending", error: "Allocation needs more funds" },
      }),
    ).toEqual({
      title: "Activation needs attention",
      detail: "Allocation needs more funds",
    });
  });
  it("distinguishes already-completed monitoring from active monitoring", () => {
    expect(
      activationStatusCopy(
        { status: "confirmed", activation: { status: "activated" } },
        "completed",
      ).title,
    ).toBe("Completed");
    expect(
      activationStatusCopy(
        { status: "confirmed", activation: { status: "activated" } },
        "armed",
      ).title,
    ).toBe("Monitoring started");
  });
  it("retains funding recovery guidance after cancellation", () => {
    expect(
      activationStatusCopy({
        status: "submitted",
        activation: { status: "cancelled" },
      }).detail,
    ).toContain("funding may still confirm");
  });
  it("does not let an old activation receipt imply that a stopped or paused plan is monitoring", () => {
    for (const status of ["paused", "stopped", "expired", "failed"]) {
      expect(
        activationStatusCopy(
          { status: "confirmed", activation: { status: "activated" } },
          status,
        ).title,
      ).not.toBe("Monitoring started");
    }
  });
});
