import { afterEach, describe, expect, it, vi } from "vitest";
import { requireAllowedAutomationOwner } from "../src/server/automation-access";

const owner = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const anotherOwner = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
afterEach(() => vi.unstubAllEnvs());
describe("public automation owners", () => {
  it.each([undefined, "", owner, "malformed-old-pilot-config"])(
    "accepts any canonical wallet independently of retired allowlist %s",
    (configured) => {
      vi.stubEnv("AUTOMATION_ALLOWED_OWNER_ADDRESSES", configured);
      expect(() => requireAllowedAutomationOwner(owner)).not.toThrow();
      expect(() => requireAllowedAutomationOwner(anotherOwner)).not.toThrow();
    },
  );
  it.each(["", "*", "garbage", ` ${owner}`])(
    "rejects malformed owner %s",
    (value) => {
      expect(() => requireAllowedAutomationOwner(value)).toThrow(
        "Connect and verify",
      );
    },
  );
});
