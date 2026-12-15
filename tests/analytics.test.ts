import { beforeEach, describe, expect, it, vi } from "vitest";
const sdk = vi.hoisted(() => ({ init: vi.fn(), track: vi.fn() }));
vi.mock("mixpanel-browser", () => ({ default: sdk }));
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal("window", {
    location: {
      hostname: "app.oskren.space",
      protocol: "https:",
      search: "?wallet=private&amount=100&rule=secret",
    },
  });
  vi.stubGlobal("navigator", { doNotTrack: "0" });
  vi.stubGlobal("document", { referrer: "https://x.com/post?wallet=secret" });
});
describe("explicit anonymous product analytics", () => {
  it("records only bounded automation steps and existing execution modes", async () => {
    const a = await import("../src/client/analytics");
    for (const mode of ["demo", "live"] as const)
      for (const step of ["trade", "trigger", "review"] as const)
        a.track("automation_step_viewed", { mode, step });
    await a.initializeAnalytics();
    expect(sdk.track).toHaveBeenCalledTimes(6);
    expect(sdk.track).toHaveBeenCalledWith("automation_step_viewed", {
      mode: "live",
      step: "review",
      environment: "production",
      referrer_host: "x.com",
    });
  });
  it("drops free-text step labels, invalid modes and private wizard values", async () => {
    const a = await import("../src/client/analytics");
    a.track("automation_step_viewed", {
      step: "Buy 10 USDC for private-wallet",
      mode: "wallet",
      strategy_id: "private-strategy",
      threshold: "55.76",
      wallet: "private-wallet",
      amount: 10,
      condition: { signal: "solana", threshold: 55.76 },
    } as never);
    await a.initializeAnalytics();
    expect(sdk.track).toHaveBeenCalledWith("automation_step_viewed", {
      environment: "production",
      referrer_host: "x.com",
    });
    for (const step of ["", "Trade", "review?wallet=private", 2, null, {}])
      expect(a.safeProperties({ step, mode: "live" } as never)).toEqual({
        mode: "live",
      });
  });
  it("rejects unregistered wizard event names", async () => {
    const a = await import("../src/client/analytics");
    a.track(" automation_step_viewed" as never, { step: "trade" });
    a.track("automation_step_private-wallet" as never, { step: "review" });
    await a.initializeAnalytics();
    expect(sdk.track).not.toHaveBeenCalled();
  });
  it("drops user identifiers, amounts, free text and invalid enum values", async () => {
    const { safeProperties } = await import("../src/client/analytics");
    expect(
      safeProperties({
        mode: "demo",
        action: "buy",
        node_count: 4,
        wallet: "address",
        amount: 100,
        error: "private detail",
        source: "secret",
        condition_count: Infinity,
      } as never),
    ).toEqual({ mode: "demo", action: "buy", node_count: 4 });
  });
  it("allows only known campaign tags and bounded referrer hosts", async () => {
    const { safeAttribution } = await import("../src/client/analytics");
    expect(
      safeAttribution(
        "?utm_source=x&utm_medium=social&utm_campaign=hackathon&utm_content=wallet&email=secret",
        "https://x.com/user?secret=yes",
      ),
    ).toEqual({
      campaign_source: "x",
      campaign_medium: "social",
      campaign_name: "hackathon",
      referrer_host: "x.com",
    });
    expect(
      safeAttribution(
        "?utm_source=admxw8xxi3TfcA7VnwCGs1ZaH8adXLqPchwiCb22WN6&utm_campaign=private",
        "https://private-person.example/a",
      ),
    ).toEqual({ referrer_host: "other" });
  });
  it("disables requests when DNT or global privacy control is enabled", async () => {
    vi.stubGlobal("navigator", { doNotTrack: "1" });
    const a = await import("../src/client/analytics");
    a.track("wallet_connected");
    a.trackPage("/rules");
    await a.initializeAnalytics();
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.track).not.toHaveBeenCalled();
    expect(
      a.privacyRequested({ doNotTrack: "0", globalPrivacyControl: true }),
    ).toBe(true);
  });
  it("records a bounded route once across repeated effect setup and omits URL secrets", async () => {
    const a = await import("../src/client/analytics");
    a.trackPage("/rules");
    a.trackPage("/rules");
    await a.initializeAnalytics();
    expect(sdk.track).toHaveBeenCalledTimes(1);
    expect(sdk.track).toHaveBeenCalledWith("page_viewed", {
      page: "/rules",
      site: "app",
      environment: "production",
      referrer_host: "x.com",
    });
    expect(JSON.stringify(sdk.track.mock.calls)).not.toContain("private");
    a.trackPage("/plans");
    a.trackPage("/rules");
    expect(sdk.track).toHaveBeenCalledTimes(3);
  });
  it("labels local and preview traffic as development without sending hostnames", async () => {
    const a = await import("../src/client/analytics");
    expect(a.analyticsEnvironment("oskren.space")).toBe("production");
    expect(a.analyticsEnvironment("app.oskren.space")).toBe("production");
    expect(a.analyticsEnvironment("localhost")).toBe("development");
    expect(a.analyticsEnvironment("private-preview.example")).toBe(
      "development",
    );
    vi.stubGlobal("window", {
      location: { hostname: "localhost", protocol: "http:", search: "" },
    });
    a.track("rule_saved", { mode: "demo" });
    await a.initializeAnalytics();
    expect(sdk.track.mock.calls[0][1].environment).toBe("development");
    expect(JSON.stringify(sdk.track.mock.calls)).not.toContain("localhost");
  });
  it("bounds unknown routes instead of sending dynamic identifiers", async () => {
    const a = await import("../src/client/analytics");
    a.trackPage("/users/private-wallet");
    await a.initializeAnalytics();
    expect(sdk.track.mock.calls[0][1].page).toBe("/other");
  });
  it("uses shared anonymous cookies and disables invasive SDK defaults", async () => {
    const a = await import("../src/client/analytics");
    await a.initializeAnalytics();
    expect(sdk.init.mock.calls[0][1]).toMatchObject({
      cookie_domain: ".oskren.space",
      ip: false,
      autocapture: false,
      record_sessions_percent: 0,
      track_pageview: false,
      track_marketing: false,
      save_referrer: false,
    });
    expect(sdk.init.mock.calls[0][1].property_blacklist).toContain(
      "$current_url",
    );
  });
  it("bounds events awaiting SDK initialization", async () => {
    const a = await import("../src/client/analytics");
    for (let i = 0; i < 70; i++) a.track("rule_saved", { mode: "demo" });
    await a.initializeAnalytics();
    expect(sdk.track).toHaveBeenCalledTimes(40);
  });
  it("records a coarse mutation failure without leaking a server error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "private-wallet-and-amount" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const { jsonRequest } = await import("../src/client/use-workspace");
    const a = await import("../src/client/analytics");
    await expect(
      jsonRequest("/api/command", { method: "POST" }),
    ).rejects.toThrow("private-wallet-and-amount");
    await a.initializeAnalytics();
    expect(sdk.track).toHaveBeenCalledWith(
      "app_error",
      expect.objectContaining({
        error_code: "permission",
        outcome: "failed",
        environment: "production",
      }),
    );
    expect(JSON.stringify(sdk.track.mock.calls)).not.toContain(
      "private-wallet-and-amount",
    );
    expect(JSON.stringify(sdk.track.mock.calls)).not.toContain("/api/command");
  });
  it("does not flood analytics with polling failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status: 503 })),
    );
    const { jsonRequest } = await import("../src/client/use-workspace");
    await expect(jsonRequest("/api/state")).rejects.toThrow();
    expect(sdk.track).not.toHaveBeenCalled();
  });
  it("ignores cancelled mutation requests", async () => {
    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("aborted")));
    const { jsonRequest } = await import("../src/client/use-workspace");
    await expect(
      jsonRequest("/api/command", {
        method: "POST",
        signal: controller.signal,
      }),
    ).rejects.toThrow("aborted");
    expect(sdk.track).not.toHaveBeenCalled();
  });
  it("does not propagate SDK failures into product actions", async () => {
    const a = await import("../src/client/analytics");
    await a.initializeAnalytics();
    sdk.track.mockImplementationOnce(() => {
      throw Error("blocked");
    });
    expect(() => a.track("rule_saved")).not.toThrow();
  });
});
