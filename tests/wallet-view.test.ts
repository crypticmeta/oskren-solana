import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppState, Plan, PlanStatus } from "../src/core/types";
import { deriveWalletRestingView } from "../src/client/wallet-view";

afterEach(() => vi.restoreAllMocks());

function fixture(changes: Partial<AppState> = {}): AppState {
  return {
    ownerId: "wallet-view-fixture",
    walletAddress: "wallet-a",
    walletImport: { id: "import-a", address: "wallet-a", status: "ready" },
    portfolio: {
      id: "snapshot-a",
      snapshotAt: "2026-12-06T10:00:00Z",
      source: "wallet",
      walletAddress: "wallet-a",
      balances: {},
      reserved: {},
      paperUsdcAtomic: "0",
    },
    assets: [],
    prices: {},
    baskets: [],
    plans: [],
    runs: [],
    activity: [],
    market: { mode: "live", updatedAt: null },
    worker: {
      status: "healthy",
      lastSeenAt: null,
      lastEvaluatedAt: null,
    },
    ...changes,
  };
}

function plan(status: PlanStatus): Plan {
  return {
    id: "plan-a",
    name: "Fixture plan",
    basketId: "basket-a",
    basketVersion: 1,
    signalId: "bitcoin",
    operator: "lte",
    threshold: "1",
    sellBps: 5000,
    status,
    createdAt: "2026-12-06T10:00:00Z",
    updatedAt: "2026-12-06T10:00:00Z",
    allocations: [],
  };
}

describe("restored wallet dialog state", () => {
  it.each([null, undefined, fixture({ walletAddress: undefined })])(
    "starts at wallet choice without a verified workspace address",
    (state) => {
      expect(deriveWalletRestingView(state, true)).toMatchObject({
        step: "choose",
        title: "Connect wallet",
        error: "",
        errorAction: "retry",
        retry: "connect",
      });
    },
  );

  it("requires the registered provider again without exposing a saved address", () => {
    const view = deriveWalletRestingView(fixture(), false);
    expect(view).toMatchObject({
      step: "error",
      title: "Reconnect wallet",
      errorAction: "choose",
      retry: "connect",
      retryLabel: "Choose a wallet",
    });
    expect(view.error).not.toContain("wallet-a");
  });

  it("opens the connected view only for a ready matching import and wallet snapshot", () => {
    expect(deriveWalletRestingView(fixture(), true)).toMatchObject({
      step: "connected",
      title: "Your wallet",
      error: "",
    });
  });

  it("checks a fresh in-flight read instead of treating the previous matching snapshot as ready", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-06T12:00:00Z"));
    const state = fixture({
      walletImport: {
        id: "reading-import",
        address: "wallet-a",
        status: "pending",
        phase: "reading",
        startedAt: "2026-12-06T11:59:45Z",
      },
    });
    expect(deriveWalletRestingView(state, true)).toMatchObject({
      step: "error",
      title: "Loading balances",
      error: "Balances are still loading. Check their status shortly.",
      errorAction: "check",
      retry: "check",
      retryLabel: "Check status",
    });
  });

  it("keeps a fresh server read check-only even when the provider disappears or plans prevent a new import", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-06T12:00:00Z"));
    const state = fixture({
      plans: [plan("active")],
      walletImport: {
        id: "reading-import",
        address: "wallet-a",
        status: "pending",
        phase: "reading",
        startedAt: "2026-12-06T11:59:45Z",
      },
    });
    expect(deriveWalletRestingView(state, false).errorAction).toBe("check");
    expect(deriveWalletRestingView(state, true).errorAction).toBe("check");
  });

  it.each([
    { phase: "verified", startedAt: "2026-12-06T11:59:45Z" },
    { phase: "reading", startedAt: "2026-12-06T11:59:00Z" },
    { phase: "reading", startedAt: "invalid-time" },
    {},
  ] as const)(
    "offers an explicit load for verified-only, expired, invalid or legacy pending state: %j",
    (pending) => {
      vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-06T12:00:00Z"));
      expect(
        deriveWalletRestingView(
          fixture({
            walletImport: {
              id: "pending-import",
              address: "wallet-a",
              status: "pending",
              ...pending,
            },
          }),
          true,
        ),
      ).toMatchObject({
        step: "error",
        title: "Load balances",
        errorAction: "retry",
        retry: "import",
        retryLabel: "Load balances",
      });
    },
  );

  it.each([
    fixture({ walletImport: undefined }),
    fixture({
      walletImport: { id: "import-a", address: "wallet-a", status: "pending" },
    }),
    fixture({ portfolio: null }),
    fixture({
      walletImport: { id: "other", address: "wallet-b", status: "ready" },
    }),
    fixture({
      portfolio: { ...fixture().portfolio!, walletAddress: "wallet-b" },
    }),
    fixture({ portfolio: { ...fixture().portfolio!, source: "replay" } }),
  ])(
    "does not confuse a verified address or old snapshot with loaded balances",
    (state) => {
      expect(deriveWalletRestingView(state, true)).toMatchObject({
        step: "error",
        title: "Load balances",
        errorAction: "retry",
        retry: "import",
        retryLabel: "Load balances",
      });
    },
  );

  it("preserves import recovery after reopening and sanitizes unknown persisted provider errors", () => {
    const view = deriveWalletRestingView(
      fixture({
        walletImport: {
          id: "failed-import",
          address: "wallet-a",
          status: "error",
          error: "https://provider.example/private-key?session=private-session",
        },
      }),
      true,
    );
    expect(view).toMatchObject({
      step: "error",
      title: "Balances unavailable",
      errorAction: "retry",
      retry: "import",
      retryLabel: "Retry balances",
    });
    expect(view.error).toContain("balances could not load");
    expect(view.error).not.toMatch(/private|provider\.example|session/);
  });

  it("ignores persisted errors belonging to a different wallet import", () => {
    const view = deriveWalletRestingView(
      fixture({
        walletImport: {
          id: "other-wallet-import",
          address: "wallet-b",
          status: "error",
          error: "private-other-wallet-error",
        },
      }),
      true,
    );
    expect(view.title).toBe("Load balances");
    expect(view.error).not.toContain("private");
  });

  it.each<PlanStatus>(["active", "paused", "triggered", "partial", "failed"])(
    "offers plans instead of a blocked import while a %s plan is unfinished",
    (status) => {
      expect(
        deriveWalletRestingView(
          fixture({ walletImport: undefined, plans: [plan(status)] }),
          true,
        ),
      ).toMatchObject({
        step: "error",
        errorAction: "plans",
        retry: "import",
        retryLabel: "View plans",
      });
    },
  );

  it.each<PlanStatus>(["draft", "completed", "cancelled"])(
    "allows balance recovery when the only plan is %s",
    (status) => {
      expect(
        deriveWalletRestingView(
          fixture({ walletImport: undefined, plans: [plan(status)] }),
          true,
        ).errorAction,
      ).toBe("retry");
    },
  );

  it("offers live prices before attempting a balance import in replay mode", () => {
    expect(
      deriveWalletRestingView(
        fixture({
          walletImport: undefined,
          market: { mode: "replay", updatedAt: null },
        }),
        true,
      ),
    ).toMatchObject({
      step: "error",
      errorAction: "market",
      retryLabel: "Enable live prices",
    });
  });

  it("does not hide an already-loaded matching snapshot because import restrictions now apply", () => {
    expect(
      deriveWalletRestingView(
        fixture({
          plans: [plan("active")],
          market: { mode: "replay", updatedAt: null },
        }),
        true,
      ).step,
    ).toBe("connected");
  });

  it.each([
    [
      "Finish or cancel the unfinished plan before refreshing your wallet balances.",
      "plans",
      "View plans",
    ],
    [
      "Live market data is required before importing wallet balances.",
      "market",
      "Enable live prices",
    ],
    ["Your wallet account changed.", "choose", "Choose a wallet"],
  ])(
    "maps a known persisted refusal to its recovery destination",
    (error, action, label) => {
      const view = deriveWalletRestingView(
        fixture({
          walletImport: {
            id: "failed",
            address: "wallet-a",
            status: "error",
            error,
          },
          ...(action === "plans" ? { plans: [plan("active")] } : {}),
          ...(action === "market"
            ? { market: { mode: "replay", updatedAt: null } }
            : {}),
        }),
        true,
      );
      expect(view.errorAction).toBe(action);
      expect(view.retryLabel).toBe(label);
      expect(view.retry).toBe(action === "choose" ? "connect" : "import");
    },
  );

  it.each([
    "Finish or cancel the unfinished plan before refreshing your wallet balances.",
    "Live market data is required before importing wallet balances.",
  ])(
    "retries balances when a historical blocker has already cleared: %s",
    (error) => {
      const view = deriveWalletRestingView(
        fixture({
          walletImport: {
            id: "failed",
            address: "wallet-a",
            status: "error",
            error,
          },
        }),
        true,
      );
      expect(view).toMatchObject({
        step: "error",
        errorAction: "retry",
        retry: "import",
        retryLabel: "Retry balances",
      });
      expect(view.error).toContain("balances could not load");
      expect(view.error).not.toMatch(/cancel|Switch to live/);
    },
  );
});
