"use client";

import Link from "next/link";
import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Clock,
  Info,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Wallet,
} from "lucide-react";
import { canEditPlan, planEditHref, planRevision } from "@/client/plan-edit";
import type { AppState, Plan } from "@/core/types";
import { useWorkspace, jsonRequest } from "@/client/use-workspace";
import {
  connectAndSign,
  connectWallet,
  detectWallets,
  hasWalletAccount,
  subscribeWallets,
  walletConnectionError,
  walletRecoveryAction,
  type WalletDescriptor,
} from "@/client/wallet";
import {
  runWalletConnection,
  WalletConnectionCancelled,
  type WalletSignInStage,
} from "@/client/wallet-connection-flow";
import {
  WalletRequestUncertain,
  walletOperationCanRetry,
} from "@/client/wallet-request";
import { walletImportIsReading } from "@/core/wallet-import";
import { deriveWalletRestingView } from "@/client/wallet-view";
import {
  isMobileDevice,
  walletBrowserLinks,
  type WalletBrowserLink,
} from "@/client/wallet-mobile";
import { shortAddress, time } from "@/client/format";
import { PortfolioView, AssetMark } from "./portfolio-view";
import { PortfolioWelcome } from "./portfolio-welcome";
import { RuleWorkspace } from "./rule-workspace";
import { AutomationPanel } from "./automation-panel";
import { AutomationOverview } from "./automation-overview";
import Decimal from "decimal.js";
import { flowRuleLabel } from "@/core/flow";
import { ActivityView, PlansView, FlowPlanActions } from "./plan-views";
import { Modal } from "./modal";
import {
  WalletConnection,
  type WalletConnectionStep,
} from "./wallet-connection";
import { ThemeToggle } from "./theme-toggle";
import { WorkspaceSkeleton } from "./workspace-skeleton";
import { ruleLabel } from "@/core/rule-label";
import { usdcAmount } from "@/core/money";
import "./trade-actions.css";
import "./workspace-saas.css";
import {
  ExecutionModeNavigation,
  type ModeSelection,
} from "./execution-mode-navigation";

export type View = "portfolio" | "rules" | "plans" | "activity";
const navigation = [
  {
    id: "portfolio",
    href: "/",
    title: "Portfolio",
    mobileTitle: "Portfolio",
    icon: Wallet,
  },
  {
    id: "rules",
    href: "/rules",
    title: "Rule builder",
    mobileTitle: "Rules",
    icon: SlidersHorizontal,
  },
  {
    id: "plans",
    href: "/plans",
    title: "Plans",
    mobileTitle: "Plans",
    icon: Layers,
  },
  {
    id: "activity",
    href: "/activity",
    title: "Activity",
    mobileTitle: "Activity",
    icon: Clock,
  },
] as const;

export function Workspace({ view }: { view: View }) {
  const {
    state,
    error,
    setError,
    busy,
    command,
    walletCommand,
    refresh,
    refreshStrict,
  } = useWorkspace();
  const router = useRouter();
  const [modeSelection, setModeSelection] = useState<ModeSelection>({
    ownerId: null,
    mode: "paper",
    ready: false,
  });
  const executionMode = modeSelection.mode;
  const modeReady =
    !!state && modeSelection.ownerId === state.ownerId && modeSelection.ready;
  const [modal, setModal] = useState<
    "basket" | "wallet" | "source" | "settings" | "reset" | null
  >(null);
  const [activation, setActivation] = useState<Plan | null>(null);
  const [planEditConfirmation, setPlanEditConfirmation] = useState<Plan | null>(
    null,
  );
  const [basketName, setBasketName] = useState("");
  const [selectedAssets, setSelectedAssets] = useState<string[]>([]);
  const [wallets, setWallets] = useState<WalletDescriptor[]>([]);
  const [walletDiscoveryReady, setWalletDiscoveryReady] = useState(false);
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletStep, setWalletStep] = useState<WalletConnectionStep>("choose");
  const [selectedWallet, setSelectedWallet] = useState<WalletDescriptor | null>(
    null,
  );
  const [walletError, setWalletError] = useState("");
  const [walletErrorTitle, setWalletErrorTitle] = useState("Couldn’t connect");
  const [walletRetryLabel, setWalletRetryLabel] = useState("Try again");
  const [walletRetry, setWalletRetry] = useState<
    "connect" | "import" | "disconnect" | "check"
  >("connect");
  const [walletErrorAction, setWalletErrorAction] = useState<
    "retry" | "choose" | "plans" | "market" | "check"
  >("retry");
  const [walletOnboarding, setWalletOnboarding] = useState(false);
  const [mobileWalletLinks, setMobileWalletLinks] = useState<
    WalletBrowserLink[]
  >([]);
  const unknownWalletOperation = useRef<WalletRequestUncertain | null>(null);
  const pendingReadingEpoch = useRef<string | null>(null);
  const walletAttempt = useRef(0);
  const walletInFlight = useRef(false);
  const walletStage = useRef<WalletConnectionStep>("choose");
  const [walletDataError, setWalletDataError] = useState("");
  const [localError, setLocalError] = useState("");
  const [navigationCollapsed, setNavigationCollapsed] = useState(false);
  useEffect(() => {
    const intermediate = window.matchMedia("(max-width: 1100px)");
    const update = () => {
      try {
        const preference = localStorage.getItem("oskren-navigation-collapsed");
        setNavigationCollapsed(
          preference ? preference === "true" : intermediate.matches,
        );
      } catch {
        setNavigationCollapsed(intermediate.matches);
      }
    };
    update();
    intermediate.addEventListener("change", update);
    return () => intermediate.removeEventListener("change", update);
  }, []);
  function toggleNavigation() {
    setNavigationCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem("oskren-navigation-collapsed", String(next));
      } catch {
        /* Keep this view's preference. */
      }
      return next;
    });
  }
  useEffect(() => {
    const update = (available: WalletDescriptor[]) => {
      setWallets(available);
      setWalletDiscoveryReady(true);
    };
    update(detectWallets());
    return subscribeWallets(update);
  }, []);
  useEffect(
    () => () => {
      walletAttempt.current++;
    },
    [],
  );
  const title = navigation.find((item) => item.id === view)!.title;
  const walletConnected = hasWalletAccount(wallets, state?.walletAddress);
  const verifiedWallet =
    wallets.find((descriptor) =>
      hasWalletAccount([descriptor], state?.walletAddress),
    ) || null;
  const walletProviderLost =
    walletStep === "connected" && !!state?.walletAddress && !walletConnected;
  useEffect(() => {
    if (!isMobileDevice(navigator.userAgent, navigator.maxTouchPoints)) return;
    const target = new URL(window.location.href);
    target.searchParams.set(
      "mode",
      executionMode === "wallet" ? "live" : "demo",
    );
    setMobileWalletLinks(walletBrowserLinks(target.href));
  }, [view, executionMode]);
  useEffect(() => {
    const useDemoTemplate = () => {
      if (state)
        setModeSelection({
          ownerId: state.ownerId,
          mode: "paper",
          ready: true,
        });
      try {
        if (state)
          sessionStorage.setItem(`oskren-mode:${state.ownerId}`, "paper");
      } catch {
        /* Demo still applies to this view. */
      }
    };
    window.addEventListener("oskren:template-loaded", useDemoTemplate);
    return () =>
      window.removeEventListener("oskren:template-loaded", useDemoTemplate);
  }, [state?.ownerId]);
  async function chooseMode(mode: "paper" | "wallet") {
    if (!state) return;
    if (
      mode === "wallet" &&
      state?.market.mode !== "live" &&
      !(await command({ type: "setMarketMode", mode: "live" }))
    )
      return;
    setModeSelection({ ownerId: state.ownerId, mode, ready: true });
    try {
      if (state) sessionStorage.setItem(`oskren-mode:${state.ownerId}`, mode);
    } catch {
      /* The current mode still works. */
    }
  }
  const hasUnsettled = !!state?.plans.some((plan) =>
    ["active", "paused", "triggered", "partial", "failed"].includes(
      plan.status,
    ),
  );
  function openModal(next: typeof modal) {
    setLocalError("");
    if (
      next === "wallet" &&
      !walletInFlight.current &&
      !unknownWalletOperation.current
    ) {
      restoreWalletView(state);
      setWalletOnboarding(false);
    }
    setModal(next);
  }
  function restoreWalletView(snapshot: AppState | null | undefined) {
    const resting = deriveWalletRestingView(
      snapshot,
      hasWalletAccount(wallets, snapshot?.walletAddress),
    );
    walletStage.current = resting.step;
    setWalletStep(resting.step);
    setWalletError(resting.error);
    setWalletErrorTitle(resting.title);
    setWalletErrorAction(resting.errorAction);
    setWalletRetry(resting.retry);
    setWalletRetryLabel(resting.retryLabel);
    setSelectedWallet(null);
    pendingReadingEpoch.current = walletImportIsReading(snapshot?.walletImport)
      ? snapshot!.walletImport!.id
      : null;
    if (resting.step === "connected") setWalletDataError("");
  }
  function hasWalletServerWork() {
    return (
      walletInFlight.current &&
      ["verifying", "importing", "disconnecting", "reconnecting"].includes(
        walletStage.current,
      )
    );
  }
  function backToWallets() {
    if (hasWalletServerWork() || unknownWalletOperation.current) return;
    // Ignore late provider responses. A wallet popup itself must be closed in the wallet.
    walletAttempt.current++;
    walletInFlight.current = false;
    setWalletBusy(false);
    setSelectedWallet(null);
    setWalletError("");
    setWalletErrorAction("retry");
    walletStage.current = "choose";
    setWalletStep("choose");
  }
  function closeWalletModal() {
    // Dismissing a server operation does not cancel it or permit a duplicate.
    // Provider prompts can be abandoned before server authentication begins.
    if (walletInFlight.current && !hasWalletServerWork()) backToWallets();
    setModal(null);
  }
  function showWalletFailure(
    cause: unknown,
    phase: Parameters<typeof walletConnectionError>[1],
  ) {
    if (cause instanceof WalletRequestUncertain) {
      const recovered = cause.recoveredState;
      if (!recovered || cause.outcome(recovered) === "unknown") {
        unknownWalletOperation.current = cause;
        setWalletRetry("check");
        setWalletRetryLabel("Check status");
        setWalletErrorAction("check");
        setWalletErrorTitle("Update pending");
        setWalletError(
          "The update is not confirmed yet. Check its status before trying again.",
        );
      } else {
        unknownWalletOperation.current = null;
        restoreWalletView(recovered);
        return;
      }
    } else {
      const recovery = walletRecoveryAction(cause);
      setWalletErrorAction(recovery.kind);
      setWalletError(walletConnectionError(cause, phase));
      setWalletErrorTitle(
        recovery.kind === "check"
          ? "Loading balances"
          : recovery.kind === "plans"
            ? "Finish your plan"
            : recovery.kind === "market"
              ? "Live prices required"
              : recovery.kind === "choose"
                ? "Reconnect wallet"
                : phase === "importing"
                  ? "Balances unavailable"
                  : phase === "disconnecting"
                    ? "Couldn’t disconnect"
                    : walletConnectionError(cause, phase).startsWith(
                          "Request declined",
                        )
                      ? "Connection cancelled"
                      : "Couldn’t connect",
      );
      if (recovery.kind === "check") setWalletRetry("check");
      else if (phase === "importing") setWalletRetry("import");
      setWalletRetryLabel(
        recovery.kind === "check"
          ? "Check status"
          : phase === "importing"
            ? "Retry balances"
            : phase === "disconnecting"
              ? "Retry disconnect"
              : "Try again",
      );
    }
    walletStage.current = "error";
    setWalletStep("error");
  }
  useEffect(() => {
    const uncertain = unknownWalletOperation.current;
    if (!state || walletInFlight.current) return;
    if (
      uncertain &&
      (uncertain.outcome(state) !== "unknown" ||
        walletOperationCanRetry(uncertain.operation, state))
    ) {
      unknownWalletOperation.current = null;
      restoreWalletView(state);
    } else if (
      !uncertain &&
      pendingReadingEpoch.current &&
      (!walletImportIsReading(state.walletImport) ||
        state.walletImport?.id !== pendingReadingEpoch.current)
    ) {
      restoreWalletView(state);
    } else if (
      !uncertain &&
      walletStage.current === "error" &&
      walletErrorAction === "check" &&
      walletImportIsReading(state.walletImport) &&
      !pendingReadingEpoch.current
    ) {
      restoreWalletView(state);
    } else if (!uncertain && walletStage.current === "connected") {
      const resting = deriveWalletRestingView(state, walletConnected);
      if (resting.step !== "connected") restoreWalletView(state);
    }
  }, [state, walletBusy, walletConnected, walletErrorAction]);
  async function checkWalletStatus() {
    if (walletInFlight.current || busy) return;
    walletInFlight.current = true;
    const attempt = ++walletAttempt.current;
    const isCurrent = () => walletAttempt.current === attempt;
    setWalletBusy(true);
    walletStage.current = "reconnecting";
    setWalletStep("reconnecting");
    try {
      const snapshot = await refreshStrict();
      if (!isCurrent()) return;
      const uncertain = unknownWalletOperation.current;
      if (
        uncertain &&
        uncertain.outcome(snapshot) === "unknown" &&
        !walletOperationCanRetry(uncertain.operation, snapshot)
      ) {
        setWalletError("The update is still pending. Check again shortly.");
        setWalletErrorAction("check");
        setWalletErrorTitle("Update pending");
        setWalletRetry("check");
        setWalletRetryLabel("Check status");
        walletStage.current = "error";
        setWalletStep("error");
      } else {
        unknownWalletOperation.current = null;
        restoreWalletView(snapshot);
      }
    } catch (cause) {
      if (!isCurrent()) return;
      setWalletError(walletConnectionError(cause, "reconnecting"));
      setWalletErrorAction("check");
      setWalletErrorTitle("Couldn’t check status");
      setWalletRetry("check");
      setWalletRetryLabel("Check status");
      walletStage.current = "error";
      setWalletStep("error");
    } finally {
      if (isCurrent()) {
        walletInFlight.current = false;
        setWalletBusy(false);
      }
    }
  }
  async function saveBasket(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedAssets.length) {
      setLocalError("Choose at least one supported holding.");
      return;
    }
    if (
      await command({
        type: "createBasket",
        name: basketName,
        assetIds: selectedAssets,
      })
    ) {
      setModal(null);
      setBasketName("");
      setSelectedAssets([]);
    }
  }
  async function signIn(descriptor: WalletDescriptor) {
    if (walletInFlight.current || busy || unknownWalletOperation.current)
      return;
    walletInFlight.current = true;
    const attempt = ++walletAttempt.current;
    const isCurrent = () => walletAttempt.current === attempt;
    setSelectedWallet(descriptor);
    setWalletBusy(true);
    setWalletError("");
    setWalletRetry("connect");
    setWalletRetryLabel("Try again");
    setWalletErrorAction("retry");
    setWalletOnboarding(true);
    setLocalError("");
    setWalletDataError("");
    try {
      const result = await runWalletConnection({
        isCurrent,
        onStage: (stage) => {
          walletStage.current = stage;
          setWalletStep(stage);
        },
        verifiedAddress: state?.walletAddress,
        hasUnsettled,
        connect: () => connectWallet(descriptor.wallet),
        challenge: async (address) => {
          const { challengeText } = await jsonRequest<{
            challengeText: string;
          }>("/api/wallet/challenge", {
            method: "POST",
            body: JSON.stringify({ address }),
            signal: AbortSignal.timeout(20000),
          });
          return challengeText;
        },
        sign: (challenge, address) =>
          connectAndSign(descriptor.wallet, challenge, address),
        verify: (proof) => walletCommand("verify", proof),
        importBalances: () => walletCommand("import"),
        refresh: refreshStrict,
      });
      if (isCurrent()) {
        walletStage.current = "connected";
        setWalletStep("connected");
        setWalletOnboarding(result === "connected");
      }
    } catch (cause) {
      if (!isCurrent() || cause instanceof WalletConnectionCancelled) return;
      const phase = walletStage.current as WalletSignInStage;
      if (phase === "importing") {
        setWalletDataError(walletConnectionError(cause, phase));
        setWalletRetry("import");
      }
      showWalletFailure(cause, phase);
    } finally {
      if (isCurrent()) {
        walletInFlight.current = false;
        setWalletBusy(false);
      }
    }
  }
  async function importWallet() {
    if (
      walletInFlight.current ||
      busy ||
      hasUnsettled ||
      unknownWalletOperation.current
    )
      return;
    if (walletImportIsReading(state?.walletImport)) {
      restoreWalletView(state);
      setModal("wallet");
      return;
    }
    walletInFlight.current = true;
    const attempt = ++walletAttempt.current;
    const isCurrent = () => walletAttempt.current === attempt;
    setWalletBusy(true);
    walletStage.current = "importing";
    setWalletStep("importing");
    setWalletError("");
    setWalletRetry("import");
    setWalletRetryLabel("Retry balances");
    setWalletErrorAction("retry");
    setLocalError("");
    setWalletDataError("");
    try {
      await walletCommand("import");
      if (isCurrent()) {
        walletStage.current = "connected";
        setWalletStep("connected");
      }
    } catch (cause) {
      if (!isCurrent()) return;
      setWalletDataError(walletConnectionError(cause, "importing"));
      showWalletFailure(cause, "importing");
    } finally {
      if (isCurrent()) {
        walletInFlight.current = false;
        setWalletBusy(false);
      }
    }
  }
  async function disconnectWallet() {
    if (
      walletInFlight.current ||
      busy ||
      hasUnsettled ||
      unknownWalletOperation.current
    )
      return;
    walletInFlight.current = true;
    const attempt = ++walletAttempt.current;
    const isCurrent = () => walletAttempt.current === attempt;
    setWalletBusy(true);
    walletStage.current = "disconnecting";
    setWalletStep("disconnecting");
    setWalletError("");
    setWalletRetry("disconnect");
    setWalletRetryLabel("Retry disconnect");
    setWalletErrorAction("retry");
    setLocalError("");
    try {
      await walletCommand("disconnect");
      if (!isCurrent()) return;
      setWalletDataError("");
      setSelectedWallet(null);
      walletStage.current = "choose";
      setWalletStep("choose");
    } catch (cause) {
      if (!isCurrent()) return;
      showWalletFailure(cause, "disconnecting");
    } finally {
      if (isCurrent()) {
        walletInFlight.current = false;
        setWalletBusy(false);
      }
    }
  }
  const heartbeat =
    state?.worker.status === "healthy" && state.worker.lastSeenAt
      ? Date.now() - new Date(state.worker.lastSeenAt).getTime() < 15000
      : false;
  const walletViewStep = walletProviderLost ? "error" : walletStep;
  const walletViewAction = walletProviderLost ? "choose" : walletErrorAction;
  const walletViewError = walletProviderLost
    ? "Reconnect the wallet linked to this workspace."
    : walletError;
  const walletTitles: Record<WalletConnectionStep, string> = {
    choose: "Connect wallet",
    connecting: "Allow connection",
    preparing: "Preparing sign-in",
    signing: "Confirm in wallet",
    verifying: "Verifying wallet",
    reconnecting: "Checking wallet",
    importing: "Loading balances",
    connected: walletOnboarding ? "Wallet connected" : "Your wallet",
    disconnecting: "Disconnecting",
    error: walletProviderLost ? "Reconnect wallet" : walletErrorTitle,
  };
  // An unsuccessful connection attempt must never label an older verified
  // account with the attempted provider's name or icon.
  const walletAccountContext =
    ["connected", "importing", "disconnecting", "reconnecting"].includes(
      walletViewStep,
    ) ||
    (walletViewStep === "error" &&
      walletRetry !== "connect" &&
      !walletProviderLost);
  const walletViewAddress = walletAccountContext
    ? state?.walletAddress
    : undefined;
  return (
    <div
      className={`app-shell ${navigationCollapsed ? "navigation-collapsed" : ""}`}
    >
      <Suspense fallback={null}>
        <ExecutionModeNavigation
          ownerId={state?.ownerId}
          marketMode={state?.market.mode}
          command={command}
          selection={modeSelection}
          setSelection={setModeSelection}
        />
      </Suspense>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <aside className="sidebar">
        <Link href="/" className="wordmark">
          <span className="oskren-mark">
            <img
              src="/brand/oskren/oskren-logo-transparent-256.png"
              width="34"
              height="34"
              alt=""
            />
          </span>
          <span className="wordmark-text">Oskren</span>
        </Link>
        <nav id="oskren-navigation" aria-label="Main navigation">
          {navigation.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              className={`nav-item ${view === item.id ? "selected" : ""}`}
              aria-current={view === item.id ? "page" : undefined}
              aria-label={item.title}
              title={item.title}
            >
              <item.icon size={19} strokeWidth={1.7} aria-hidden="true" />
              <span>{item.title}</span>
            </Link>
          ))}
        </nav>
        <Link href="/landing" className="sidebar-product-link">
          <Info size={17} aria-hidden="true" />
          <span>About Oskren</span>
        </Link>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <Link href="/" className="mobile-wordmark" aria-label="Oskren home">
            <span className="oskren-mark">
              <img
                src="/brand/oskren/oskren-logo-transparent-256.png"
                width="20"
                height="20"
                alt=""
              />
            </span>
            <span>Oskren</span>
          </Link>
          <div className="workspace-heading">
            <button
              type="button"
              className="secondary panel-toggle navigation-toggle"
              onClick={toggleNavigation}
              aria-expanded={!navigationCollapsed}
              aria-controls="oskren-navigation"
              aria-label={
                navigationCollapsed
                  ? "Expand navigation"
                  : "Collapse navigation"
              }
              title={
                navigationCollapsed
                  ? "Expand navigation"
                  : "Collapse navigation"
              }
            >
              {navigationCollapsed ? (
                <PanelLeftOpen size={20} />
              ) : (
                <PanelLeftClose size={20} />
              )}
            </button>
            <div className="breadcrumb">
              <strong>{title}</strong>
            </div>
          </div>
          <div className="header-actions">
            <div
              className="execution-mode-switch"
              role="group"
              aria-label="Mode for new rules"
              title="Existing plans retain their execution mode"
            >
              <span className="execution-mode-label">New rules</span>
              <button
                type="button"
                aria-pressed={executionMode === "paper"}
                onClick={() => void chooseMode("paper")}
                disabled={busy || !modeReady}
              >
                Demo
              </button>
              <button
                type="button"
                aria-pressed={executionMode === "wallet"}
                className={
                  executionMode === "wallet" ? "mode-live-selected" : ""
                }
                onClick={() => void chooseMode("wallet")}
                disabled={busy || !modeReady}
              >
                Live
              </button>
            </div>
            <ThemeToggle />
            <button
              className="header-wallet"
              onClick={() => openModal("wallet")}
              disabled={!state}
              aria-label={
                walletBusy
                  ? "View wallet progress"
                  : walletConnected && state?.walletAddress
                    ? `Wallet ${shortAddress(state.walletAddress)}`
                    : "Connect wallet"
              }
            >
              <Wallet
                className="mobile-wallet-icon"
                size={20}
                aria-hidden="true"
              />
              <span>
                {walletBusy
                  ? "Wallet in progress"
                  : walletConnected && state?.walletAddress
                    ? shortAddress(state.walletAddress)
                    : "Connect wallet"}
              </span>
            </button>
          </div>
        </header>
        <main id="main" className="main-content">
          <div aria-live="polite">
            {state && modeReady && (error || state.market.error) && (
              <div className="error-banner" role="alert">
                <Info size={20} />
                <span>{error || state?.market.error}</span>
                <button
                  className="text-button"
                  onClick={() => {
                    setError("");
                    void refresh();
                  }}
                >
                  Try again
                </button>
              </div>
            )}
          </div>
          {!state || !modeReady ? (
            error ? (
              <section className="loading-state workspace-unavailable">
                <Info size={32} />
                <h1>Workspace unavailable</h1>
                <p>{error}</p>
                <button className="secondary" onClick={() => void refresh()}>
                  <RefreshCw size={16} />
                  Retry connection
                </button>
              </section>
            ) : (
              <WorkspaceSkeleton view={view} />
            )
          ) : (
            <div className="workspace-content" key={view}>
              {state.market.mode === "live" &&
                !state.market.updatedAt &&
                !state.market.error &&
                state.worker.status !== "error" && (
                  <div className="market-loading-notice" role="status">
                    <span className="loading-dot" />
                    Loading live prices…
                  </div>
                )}
              {state.market.mode === "live" &&
                !state.market.updatedAt &&
                !state.market.error &&
                state.worker.status === "error" && (
                  <p className="notice" role="alert">
                    Live prices are temporarily unavailable. Your rules will
                    wait until fresh market data returns.
                  </p>
                )}
              {view === "portfolio" && (
                <AutomationOverview accountId={state.ownerId} />
              )}
              {view === "portfolio" && !walletConnected && (
                <PortfolioWelcome state={state} executionMode={executionMode} />
              )}
              {view === "portfolio" && walletConnected && (
                <PortfolioView
                  state={state}
                  executionMode={executionMode}
                  busy={
                    busy ||
                    walletBusy ||
                    walletImportIsReading(state.walletImport)
                  }
                  refreshing={
                    walletBusy || walletImportIsReading(state.walletImport)
                  }
                  walletDataError={walletDataError}
                  newBasket={() => openModal("basket")}
                  importWallet={() => void importWallet()}
                />
              )}
              {view === "rules" && (
                <Suspense fallback={<WorkspaceSkeleton view="rules" />}>
                  <RuleWorkspace
                    state={state}
                    command={command}
                    busy={busy}
                    executionMode={executionMode}
                    newBasket={() => openModal("basket")}
                    refresh={refresh}
                  />
                </Suspense>
              )}
              {view === "plans" && (
                <>
                  <AutomationPanel
                    state={state}
                    executionMode={executionMode}
                    view="plans"
                    refresh={refresh}
                  />
                  {!!state.plans.length && (
                    <PlansView
                      embedded
                      state={state}
                      command={command}
                      busy={busy}
                      activate={setActivation}
                      edit={(plan) => {
                        if (!canEditPlan(plan, state.runs)) {
                          router.push(planEditHref("copy", plan.id));
                          return;
                        }
                        if (plan.status === "draft")
                          router.push(planEditHref("edit", plan.id));
                        else setPlanEditConfirmation(plan);
                      }}
                    />
                  )}
                </>
              )}
              {view === "activity" && (
                <>
                  <AutomationPanel
                    state={state}
                    executionMode={executionMode}
                    view="activity"
                    refresh={refresh}
                  />
                  {!!state.runs.length && (
                    <ActivityView
                      embedded
                      state={state}
                      command={command}
                      busy={busy}
                      refresh={async () => {
                        await refresh();
                      }}
                    />
                  )}
                </>
              )}
              <footer className="workspace-footer">
                <div>
                  <strong>
                    {state.market.mode === "live"
                      ? "Live CoinGecko data"
                      : "Sample market data"}
                  </strong>
                  <span>
                    {state.market.mode === "live"
                      ? state.market.updatedAt
                        ? `Updated ${time(state.market.updatedAt)}`
                        : "Waiting for prices"
                      : "Use live prices to continue"}
                  </span>
                </div>
                <div className="footer-controls">
                  {!heartbeat &&
                    state.plans.some((plan) => plan.status === "active") && (
                      <span className="worker-indicator" role="status">
                        <span /> Monitoring unavailable
                      </span>
                    )}
                  <button
                    className="text-button"
                    onClick={() => openModal("settings")}
                  >
                    <Settings2 size={16} />
                    Workspace settings
                  </button>
                </div>
              </footer>
            </div>
          )}
        </main>
      </div>
      {modal === "basket" && state && (
        <Modal
          title="Create a basket"
          error={error}
          onClose={() => setModal(null)}
        >
          <form onSubmit={saveBasket}>
            <p className="muted">Choose tokens to trade together.</p>
            <label htmlFor="basket-name">Basket name</label>
            <input
              id="basket-name"
              value={basketName}
              onChange={(event) => setBasketName(event.target.value)}
              placeholder="e.g. Long tail"
              required
              maxLength={60}
              autoFocus
            />
            <fieldset className="asset-checks">
              <legend>Tokens</legend>
              {state.assets
                .filter((asset) => asset.canSell)
                .map((asset) => (
                  <label key={asset.id}>
                    <input
                      type="checkbox"
                      checked={selectedAssets.includes(asset.id)}
                      onChange={(event) =>
                        setSelectedAssets((current) =>
                          event.target.checked
                            ? [...current, asset.id]
                            : current.filter((id) => id !== asset.id),
                        )
                      }
                    />
                    <AssetMark asset={asset} />
                    <span>
                      {asset.name}
                      <small>{asset.symbol}</small>
                    </span>
                  </label>
                ))}
            </fieldset>
            {localError && (
              <p role="alert" className="field-error">
                {localError}
              </p>
            )}
            <div className="form-actions">
              <button disabled={busy}>Create basket</button>
              <button
                type="button"
                className="secondary"
                onClick={() => setModal(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
      {modal === "wallet" && (
        <Modal
          title={walletTitles[walletViewStep]}
          className="wallet-connection-modal"
          focusHeading
          animateSize
          focusKey={`${walletViewStep}:${walletViewAction}:${walletViewError}`}
          onClose={closeWalletModal}
        >
          <WalletConnection
            wallets={wallets}
            discoveryReady={walletDiscoveryReady}
            step={walletViewStep}
            selectedWallet={selectedWallet}
            verifiedWallet={verifiedWallet}
            walletAddress={walletViewAddress}
            error={walletViewError}
            errorAction={walletViewAction}
            recoveryPending={!!unknownWalletOperation.current}
            onboarding={walletOnboarding}
            mobileLinks={mobileWalletLinks}
            disabled={busy && !walletBusy}
            hasUnsettled={hasUnsettled}
            canRefresh={
              !walletBusy &&
              !busy &&
              state?.market.mode === "live" &&
              !hasUnsettled
            }
            refreshDisabledReason={
              hasUnsettled
                ? "Finish or cancel the unfinished plan before refreshing or disconnecting."
                : state?.market.mode !== "live"
                  ? "Enable live prices in Market data before refreshing balances."
                  : busy
                    ? "Wait for the current action to finish."
                    : undefined
            }
            retryLabel={
              walletProviderLost
                ? "Choose a wallet"
                : walletRetry === "check"
                  ? "Check status"
                  : walletViewAction === "choose"
                    ? "Choose a wallet"
                    : walletViewAction === "plans"
                      ? "View plans"
                      : walletViewAction === "market"
                        ? "Enable live prices"
                        : walletRetryLabel
            }
            onConnect={(descriptor) => void signIn(descriptor)}
            onRetry={() => {
              if (walletRetry === "check") void checkWalletStatus();
              else if (walletProviderLost || walletViewAction === "choose")
                backToWallets();
              else if (walletRetry === "import") void importWallet();
              else if (walletRetry === "disconnect") void disconnectWallet();
              else if (selectedWallet) void signIn(selectedWallet);
              else backToWallets();
            }}
            onBack={
              hasWalletServerWork() || unknownWalletOperation.current
                ? undefined
                : backToWallets
            }
            onDone={closeWalletModal}
            onViewPlans={() => {
              if (hasUnsettled) {
                closeWalletModal();
                router.push("/plans");
              } else void importWallet();
            }}
            onEnableLiveData={() => {
              void (async () => {
                if (
                  state?.market.mode !== "live" &&
                  !(await command({ type: "setMarketMode", mode: "live" }))
                )
                  return;
                void importWallet();
              })();
            }}
            onRefresh={() => void importWallet()}
            onDisconnect={() => void disconnectWallet()}
            onDemo={() => {
              closeWalletModal();
              void chooseMode("paper");
              router.push("/rules?mode=demo");
            }}
            onRefreshWallets={() => {
              setWallets(detectWallets());
              setWalletDiscoveryReady(true);
            }}
          />
        </Modal>
      )}
      {planEditConfirmation && state && (
        <Modal
          title="Stop monitoring to edit?"
          error={error}
          preventClose={busy}
          onClose={() => setPlanEditConfirmation(null)}
        >
          <p>
            Monitoring will stop and reserved amounts will be released. This
            plan returns to a draft until you activate it again.
          </p>
          <div className="inline-actions">
            <button
              disabled={busy}
              onClick={async () => {
                const plan = planEditConfirmation;
                if (
                  await command({
                    type: "beginPlanEdit",
                    planId: plan.id,
                    expectedRevision: planRevision(plan),
                  })
                ) {
                  setPlanEditConfirmation(null);
                  router.push(planEditHref("edit", plan.id));
                }
              }}
            >
              {busy ? "Stopping…" : "Stop monitoring and edit"}
            </button>
            <button
              className="secondary"
              disabled={busy}
              onClick={() => setPlanEditConfirmation(null)}
            >
              Keep monitoring
            </button>
          </div>
        </Modal>
      )}
      {activation && state && (
        <Modal
          title={
            activation.executionMode === "wallet"
              ? "Activate live monitoring"
              : "Activate demo plan"
          }
          error={error}
          onClose={() => setActivation(null)}
        >
          <p>
            <strong>
              {activation.flow
                ? flowRuleLabel(activation.flow, state.assets)
                : ruleLabel(
                    activation,
                    state.baskets.find(
                      (basket) => basket.id === activation.basketId,
                    )?.name || "saved basket",
                    state.baskets.find(
                      (basket) => basket.id === activation.entryBasketId,
                    )?.name,
                  )}
            </strong>
          </p>
          {activation.flow ? (
            <FlowPlanActions flow={activation.flow} state={state} />
          ) : (
            <div className="trade-action-legs">
              {(activation.direction === "entry" ||
                activation.direction === "both") && (
                <div className="trade-action-card trade-action-entry">
                  <strong className="trade-action-label">
                    <ArrowDownLeft size={18} aria-hidden="true" /> Buy
                  </strong>
                  <p>
                    {activation.executionMode === "wallet"
                      ? "Request approval to spend"
                      : "Simulate spending"}{" "}
                    {usdcAmount(activation.budgetUsdc || "0")} USDC to buy{" "}
                    {state.baskets.find(
                      (basket) =>
                        basket.id ===
                        (activation.direction === "both"
                          ? activation.entryBasketId
                          : activation.basketId),
                    )?.name || "the selected tokens"}
                    , split equally across the selected tokens.
                  </p>
                </div>
              )}
              {activation.direction !== "entry" && (
                <div className="trade-action-card trade-action-exit">
                  <strong className="trade-action-label">
                    <ArrowUpRight size={18} aria-hidden="true" /> Sell
                  </strong>
                  <p>
                    {activation.executionMode === "wallet"
                      ? "Request approval to sell"
                      : "Simulate selling"}{" "}
                    {activation.sellBps / 100}% of{" "}
                    {state.baskets.find(
                      (basket) => basket.id === activation.basketId,
                    )?.name || "the selected holdings"}{" "}
                    for USDC.
                  </p>
                </div>
              )}
            </div>
          )}
          {activation.flow ? (
            <>
              <p className="notice">
                All action amounts are reserved together at activation.{" "}
                {activation.flow.nodes.some((node) => node.type === "buy") && (
                  <>
                    Total Buy budget:{" "}
                    {usdcAmount(
                      activation.flow.nodes
                        .reduce(
                          (sum, node) =>
                            node.type === "buy"
                              ? sum.plus(node.budgetUsdc)
                              : sum,
                          new Decimal(0),
                        )
                        .toFixed(),
                    )}{" "}
                    USDC.{" "}
                  </>
                )}
                {activation.flow.nodes.some((node) => node.type === "sell") && (
                  <>
                    Sell percentages use the holdings available at
                    activation.{" "}
                  </>
                )}
                An action can trigger immediately if its connected conditions
                are already met.
              </p>
              <p>
                Each action triggers once, independently.{" "}
                {activation.flow.nodes.some((node) => node.type === "buy") &&
                  activation.flow.nodes.some(
                    (node) => node.type === "sell",
                  ) && <>Buy actions use existing USDC, not sale proceeds. </>}
                Monitoring continues for actions that have not triggered; each
                swap can finish or need recovery separately.
              </p>
            </>
          ) : (
            <>
              <p className="notice">
                {activation.direction === "both"
                  ? "Your existing USDC budget and the quantities to sell are reserved together"
                  : activation.direction === "entry"
                    ? "Your USDC budget is reserved"
                    : "The quantities to sell are fixed"}{" "}
                when you activate this rule. It can trigger immediately if the
                live price already meets your condition.
              </p>
              {activation.direction === "both" && (
                <p>
                  The Buy action uses existing USDC. Sale proceeds are not
                  reinvested. Each swap runs separately, so one action may
                  finish while another still needs approval or recovery.
                </p>
              )}
            </>
          )}
          <p>
            {activation.executionMode === "wallet"
              ? "Activation starts monitoring. If triggered, review a fresh quote and approve each swap in your wallet. Funds move only after approval on Solana mainnet."
              : "Demo trades are simulated. Your wallet funds stay untouched."}{" "}
            Only one plan can use this portfolio at a time.
          </p>
          <div className="form-actions">
            <button
              disabled={busy}
              onClick={async () => {
                if (
                  await command({
                    type: "activate",
                    planId: activation.id,
                    expectedRevision: planRevision(activation),
                  })
                )
                  setActivation(null);
              }}
            >
              {busy
                ? "Activating…"
                : activation.executionMode === "wallet"
                  ? "Activate live monitoring"
                  : "Activate demo plan"}
            </button>
            <button className="secondary" onClick={() => setActivation(null)}>
              Keep as draft
            </button>
          </div>
        </Modal>
      )}
      {modal === "settings" && (
        <Modal title="Workspace settings" onClose={() => setModal(null)}>
          <div className="workspace-settings-actions">
            <button className="secondary" onClick={() => openModal("source")}>
              Market data
            </button>
            <button
              className="text-button danger-text"
              onClick={() => openModal("reset")}
            >
              Reset workspace to Demo
            </button>
          </div>
        </Modal>
      )}
      {modal === "source" && state && (
        <Modal title="Market data" error={error} onClose={() => setModal(null)}>
          <div className="source-setting">
            <div>
              <h3>Live CoinGecko prices</h3>
              <p>
                Fresh prices drive your rules. When data is unavailable or out
                of date, your rules wait.
              </p>
            </div>
            {state.market.mode !== "live" && (
              <button
                className="secondary"
                disabled={busy || hasUnsettled}
                onClick={async () => {
                  if (await command({ type: "setMarketMode", mode: "live" }))
                    setModal(null);
                }}
              >
                Use live prices
              </button>
            )}
          </div>
          {state.market.mode !== "live" && hasUnsettled && (
            <p className="notice">
              Finish or cancel your existing practice plan before switching its
              market data.
            </p>
          )}
          <dl className="source-diagnostics">
            <div>
              <dt>Last data update</dt>
              <dd>{time(state.market.updatedAt)}</dd>
            </div>
            <div>
              <dt>Monitoring updated</dt>
              <dd>{time(state.worker.lastSeenAt)}</dd>
            </div>
            <div>
              <dt>Rules last checked</dt>
              <dd>{time(state.worker.lastEvaluatedAt)}</dd>
            </div>
          </dl>
        </Modal>
      )}
      <nav className="mobile-bottom-nav" aria-label="Main navigation">
        {navigation.map((item) => (
          <Link
            key={item.id}
            href={item.href}
            className={`mobile-tab ${view === item.id ? "selected" : ""}`}
            aria-current={view === item.id ? "page" : undefined}
          >
            <item.icon
              size={22}
              strokeWidth={view === item.id ? 2 : 1.7}
              aria-hidden="true"
            />
            <span>{item.mobileTitle}</span>
          </Link>
        ))}
      </nav>
      {modal === "reset" && (
        <Modal
          title="Reset workspace to Demo?"
          error={error}
          onClose={() => setModal(null)}
        >
          <p>
            This cancels all unfinished Demo and Live plans, clears the
            connected wallet snapshot, and restores the sample portfolio in
            Demo. History remains available. Reset does not reverse confirmed
            swaps; any submitted transaction must be reconciled first.
          </p>
          <div className="form-actions">
            <button
              disabled={busy}
              onClick={async () => {
                if (await command({ type: "reset" })) {
                  await chooseMode("paper");
                  setModal(null);
                  router.push("/");
                }
              }}
            >
              Reset to Demo
            </button>
            <button className="secondary" onClick={() => setModal(null)}>
              Keep workspace
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
