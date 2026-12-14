import { afterEach, describe, expect, it, vi } from "vitest";
import { requireAllowedAutomationOwner } from "../src/server/automation-access";
import { AppError } from "../src/server/errors";

const owner = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const anotherOwner = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const env = "AUTOMATION_ALLOWED_OWNER_ADDRESSES";

function expectDenied(status: number, address = owner) {
  try {
    requireAllowedAutomationOwner(address);
    expect.fail("Expected private-pilot access to be denied");
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(status);
  }
}

afterEach(() => vi.unstubAllEnvs());

describe("private automation owner access", () => {
  it.each([undefined, "", "   "])(
    "fails closed when private access is unconfigured (%s)",
    (value) => {
      vi.stubEnv(env, value);
      expectDenied(503);
    },
  );

  it.each(["*", "not-a-wallet", `1${owner}`, `${owner},`, `${owner},garbage`])(
    "rejects the entire malformed configuration (%s)",
    (value) => {
      vi.stubEnv(env, value);
      expectDenied(503);
    },
  );

  it("accepts an exact canonical configured address", () => {
    vi.stubEnv(env, owner);
    expect(() => requireAllowedAutomationOwner(owner)).not.toThrow();
  });

  it("accepts configured comma-separated addresses with surrounding whitespace", () => {
    vi.stubEnv(env, ` ${owner}, ${anotherOwner} `);
    expect(() => requireAllowedAutomationOwner(owner)).not.toThrow();
    expect(() => requireAllowedAutomationOwner(anotherOwner)).not.toThrow();
  });

  it("denies a canonical address outside the configured pilot", () => {
    vi.stubEnv(env, owner);
    expectDenied(403, anotherOwner);
  });

  it.each(["", "*", "garbage", ` ${owner}`])(
    "denies a noncanonical caller address (%s)",
    (value) => {
      vi.stubEnv(env, owner);
      expectDenied(403, value);
    },
  );
});
