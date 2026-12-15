"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Copy, Search } from "lucide-react";
import bs58 from "bs58";
import type { Asset, Prices } from "@/core/types";
import type {
  TokenSearchPurpose,
  TokenSearchResponse,
  TokenSearchResult,
} from "@/client/token-search-types";
import { isPriceFresh, money, number, quantity } from "@/client/format";
import { tradeAssetDisplay, WRAPPED_SOL_MINT } from "@/client/asset-display";
import { Modal } from "./modal";
import "./token-picker.css";

export interface TokenPickerProps {
  label: string;
  triggerId?: string;
  holdingsOnly?: boolean;
  balanceContext?: "Demo" | "Wallet snapshot";
  value: string;
  onChange: (
    assetId: string,
    token?: TokenSearchResult,
    context?: { signal: AbortSignal },
  ) => void | Promise<void>;
  purpose: TokenSearchPurpose;
  assets: Asset[];
  prices: Prices;
  /** Mode-specific available balances; callers verify wallet snapshots and reservations. */
  walletBalances?: Record<string, string>;
}

type SearchState =
  | { key: string; status: "loading" }
  | { key: string; status: "error"; message: string }
  | { key: string; status: "ready"; response: TokenSearchResponse };

export function tokenImageSource(value?: string): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      [
        "coin-images.coingecko.com",
        "assets.coingecko.com",
        "assets.geckoterminal.com",
      ].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.port
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/** Selection requests registration; only the server can approve a new mint. */
export function tokenCanBeSelected(
  token: TokenSearchResult,
  assets: Asset[],
  purpose: TokenSearchPurpose,
): boolean {
  const asset = assets.find((item) => item.id === token.id);
  if (!token.canSelect) return false;
  if (asset)
    return (
      token.mint === asset.mint &&
      token.network === (asset.id === "bitcoin" ? "bitcoin" : "solana") &&
      (purpose === "signal" || asset.canSell)
    );
  if (
    token.network !== "solana" ||
    !token.mint ||
    token.id !== `solana:${token.mint}`
  )
    return false;
  try {
    const bytes = bs58.decode(token.mint);
    return bytes.length === 32 && bs58.encode(bytes) === token.mint;
  } catch {
    return false;
  }
}

export function tokenIdentityNote(
  token: TokenSearchResult,
): string | undefined {
  if (token.id === "solana" || !token.mint || token.mint === WRAPPED_SOL_MINT)
    return;
  if (
    [token.symbol, token.name].some((label) =>
      ["sol", "solana", "wsol", "wrapped sol"].includes(
        label.normalize("NFKC").trim().toLowerCase(),
      ),
    )
  )
    return "Different mint from SOL";
}

/** Explain a disabled role without suggesting a token cannot trade anywhere. */
export function tokenSelectionHint(
  token: TokenSearchResult,
  purpose: TokenSearchPurpose,
): string {
  if (token.selectionHint) return token.selectionHint;
  if (token.id === "solana" && purpose !== "signal")
    return "Kept for network fees";
  if (token.id === "usd-coin" && purpose === "buy")
    return "Used to pay for buys";
  if (token.id === "usd-coin" && purpose === "sell") return "You receive USDC";
  return purpose === "signal"
    ? "Signal unavailable"
    : "This token is view-only";
}

function validResult(value: unknown): value is TokenSearchResult {
  if (!value || typeof value !== "object") return false;
  const token = value as Partial<TokenSearchResult>;
  return (
    typeof token.id === "string" &&
    token.id.length > 0 &&
    token.id.length <= 160 &&
    typeof token.name === "string" &&
    token.name.length <= 160 &&
    typeof token.symbol === "string" &&
    token.symbol.length <= 40 &&
    (token.mint === null ||
      (typeof token.mint === "string" &&
        /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(token.mint))) &&
    (token.network === "bitcoin" || token.network === "solana") &&
    typeof token.canSelect === "boolean" &&
    (token.selectionHint === undefined ||
      (typeof token.selectionHint === "string" &&
        token.selectionHint.length <= 240))
  );
}

export async function requestTokenSearch(
  query: string,
  purpose: TokenSearchPurpose,
  signal: AbortSignal,
  page = 1,
): Promise<TokenSearchResponse> {
  if (!Number.isInteger(page) || page < 1 || page > 10)
    throw new Error("Invalid token page.");
  const params = new URLSearchParams({ q: query.trim(), purpose });
  if (page > 1) params.set("page", String(page));
  const response = await fetch(`/api/tokens/search?${params}`, {
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error("Token data is unavailable. Try again.");
  const body: unknown = await response.json();
  if (!body || typeof body !== "object")
    throw new Error("Invalid token response.");
  const result = body as Partial<TokenSearchResponse>;
  if (
    !Array.isArray(result.tokens) ||
    result.tokens.length > 100 ||
    !result.tokens.every(validResult) ||
    result.source !== "coingecko" ||
    typeof result.hasMore !== "boolean" ||
    (result.includesMarketResults !== undefined &&
      typeof result.includesMarketResults !== "boolean") ||
    !["wallet", "market", "search"].includes(result.defaultView || "") ||
    typeof result.fetchedAt !== "string" ||
    !Number.isFinite(Date.parse(result.fetchedAt))
  )
    throw new Error("Invalid token response.");
  return result as TokenSearchResponse;
}

/** Search quotes are display-only; explicit per-token timestamps must still be fresh. */
export function tokenQuoteIsFresh(
  token: TokenSearchResult,
  responseFetchedAt: string,
  now = Date.now(),
): boolean {
  const fresh = (at: unknown) =>
    typeof at === "string" &&
    Number.isFinite(Date.parse(at)) &&
    Date.parse(at) <= now + 5000 &&
    now - Date.parse(at) <= 120000;
  if (!fresh(responseFetchedAt)) return false;
  if (token.observedAt !== undefined && !fresh(token.observedAt)) return false;
  if (token.fetchedAt !== undefined && !fresh(token.fetchedAt)) return false;
  if (
    typeof token.observedAt === "string" &&
    token.fetchedAt &&
    Date.parse(token.observedAt) > Date.parse(token.fetchedAt) + 5000
  )
    return false;
  return true;
}

function TokenIcon({
  symbol,
  imageUrl,
}: {
  symbol: string;
  imageUrl?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const source = tokenImageSource(imageUrl);
  return (
    <span className="token-picker-icon" aria-hidden="true">
      {source && source !== failed ? (
        <img
          src={source}
          alt=""
          width={36}
          height={36}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(source)}
        />
      ) : (
        symbol.slice(0, 1).toUpperCase() || "?"
      )}
    </span>
  );
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
function formatTokenAmount(
  atomic: string | undefined,
  decimals: number,
): string | null {
  if (!atomic || !/^\d+$/.test(atomic) || BigInt(atomic) === 0n) return null;
  try {
    return number(quantity(atomic, decimals), 6);
  } catch {
    return null;
  }
}
export function TokenMintAddress({ mint }: { mint: string }) {
  const [feedback, setFeedback] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(mint);
      if (active.current) setFeedback("Copied");
    } catch {
      if (active.current) setFeedback("Select the address to copy");
    }
    if (active.current) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setFeedback(""), 2500);
    }
  }
  return (
    <div className="token-picker-address">
      <span
        className="token-picker-mint"
        aria-label={`Contract address ${mint}`}
      >
        {mint}
      </span>
      <button
        type="button"
        className="text-button token-picker-copy-address"
        onClick={() => void copy()}
        aria-label={`Copy contract address ${mint}`}
      >
        <Copy size={14} aria-hidden="true" />
      </button>
      <span className="token-picker-copy-feedback" role="status">
        {feedback}
      </span>
    </div>
  );
}

export function TokenPicker({
  label,
  triggerId,
  holdingsOnly = false,
  balanceContext,
  value,
  onChange,
  purpose,
  assets,
  prices,
  walletBalances,
}: TokenPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [retry, setRetry] = useState(0);
  const [selection, setSelection] = useState<{
    id: string;
    status: "saving" | "error";
    message: string;
  } | null>(null);
  const selectionController = useRef<AbortController | null>(null);
  const [more, setMore] = useState<"idle" | "loading" | "error">("idle");
  const page = useRef(1);
  const moreController = useRef<AbortController | null>(null);
  const [state, setState] = useState<SearchState>({
    key: "",
    status: "loading",
  });
  const sequence = useRef(0);
  const inputId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const focusAfterCancel = useRef(false);
  const resultsId = useId();
  const normalized = query.trim();
  const key = `${purpose}:${normalized}`;
  const active: SearchState =
    state.key === key ? state : { key, status: "loading" };
  const selected = assets.find((asset) => asset.id === value);
  const displayContext = purpose === "signal" ? "signal" : "trade";
  const selectedDisplay =
    selected && tradeAssetDisplay(selected, displayContext);
  const selectedPrice =
    selected && isPriceFresh(prices[selected.id])
      ? prices[selected.id]?.priceUsd
      : undefined;
  const selectedResult =
    active.status === "ready"
      ? active.response.tokens.find((token) => token.id === value)
      : undefined;
  const selectedQuoteFresh =
    selectedResult &&
    active.status === "ready" &&
    tokenQuoteIsFresh(selectedResult, active.response.fetchedAt);
  const balance =
    selected && walletBalances
      ? formatTokenAmount(walletBalances[selected.id], selected.decimals)
      : null;

  const holdingsKey = holdingsOnly
    ? JSON.stringify([assets, walletBalances, prices])
    : "";
  useEffect(() => {
    if (!open) return;
    const id = ++sequence.current;
    if (holdingsOnly) {
      const tokens = assets
        .filter((asset) => {
          const balance = walletBalances?.[asset.id];
          return (
            asset.canSell &&
            asset.mint &&
            balance &&
            /^\d+$/.test(balance) &&
            BigInt(balance) > 0n &&
            [asset.name, asset.symbol, asset.mint].some((value) =>
              value.toLowerCase().includes(normalized.toLowerCase()),
            )
          );
        })
        .map((asset): TokenSearchResult => ({
          ...asset,
          network: "solana",
          canSelect: true,
          owned: true,
          balanceAtomic: walletBalances![asset.id],
          priceUsd: prices[asset.id]?.priceUsd
            ? Number(prices[asset.id].priceUsd)
            : undefined,
          observedAt: prices[asset.id]?.observedAt,
        }));
      setState({
        key,
        status: "ready",
        response: {
          tokens,
          source: "coingecko",
          fetchedAt: new Date().toISOString(),
          hasMore: false,
          defaultView: "wallet",
        },
      });
      return;
    }
    const controller = new AbortController();
    setState({ key, status: "loading" });
    page.current = 1;
    setMore("idle");
    moreController.current?.abort();
    const timer = window.setTimeout(async () => {
      try {
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(12_000),
        ]);
        const response = await requestTokenSearch(normalized, purpose, signal);
        if (!controller.signal.aborted && sequence.current === id)
          setState({ key, status: "ready", response });
      } catch (cause) {
        if (controller.signal.aborted || sequence.current !== id) return;
        setState({
          key,
          status: "error",
          message:
            cause instanceof Error && cause.name === "TimeoutError"
              ? "Token search timed out. Try again."
              : "Token data is unavailable. Try again.",
        });
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, key, normalized, purpose, retry, holdingsOnly, holdingsKey]);

  useEffect(() => {
    if (
      selection?.status === "error" ||
      (!selection && focusAfterCancel.current)
    ) {
      focusAfterCancel.current = false;
      searchInput.current?.focus({ preventScroll: true });
    }
  }, [selection]);

  useEffect(
    () => () => {
      selectionController.current?.abort();
      moreController.current?.abort();
    },
    [],
  );
  function closePicker() {
    sequence.current++;
    selectionController.current?.abort();
    selectionController.current = null;
    moreController.current?.abort();
    moreController.current = null;
    setSelection(null);
    setOpen(false);
  }
  async function chooseToken(token: TokenSearchResult) {
    if (selectionController.current) return;
    const controller = new AbortController();
    selectionController.current = controller;
    setSelection({
      id: token.id,
      status: "saving",
      message: `Adding ${tradeAssetDisplay(token, displayContext).symbol}…`,
    });
    try {
      await onChange(token.id, token, { signal: controller.signal });
      if (!controller.signal.aborted) closePicker();
    } catch {
      if (!controller.signal.aborted)
        setSelection({
          id: token.id,
          status: "error",
          message: "Could not add this token. Try again.",
        });
    } finally {
      if (selectionController.current === controller)
        selectionController.current = null;
    }
  }
  async function loadMore() {
    if (
      active.status !== "ready" ||
      more === "loading" ||
      moreController.current ||
      !active.response.hasMore ||
      page.current >= 10
    )
      return;
    const controller = new AbortController();
    moreController.current = controller;
    const generation = sequence.current;
    setMore("loading");
    try {
      const response = await requestTokenSearch(
        normalized,
        purpose,
        AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        page.current + 1,
      );
      if (controller.signal.aborted || sequence.current !== generation) return;
      page.current += 1;
      setState((current) =>
        current.status === "ready" && current.key === key
          ? {
              ...current,
              response: {
                ...response,
                tokens: [
                  ...new Map(
                    [...current.response.tokens, ...response.tokens].map(
                      (token) => [token.id, token],
                    ),
                  ).values(),
                ],
              },
            }
          : current,
      );
      setMore("idle");
    } catch {
      if (!controller.signal.aborted && sequence.current === generation)
        setMore("error");
    } finally {
      if (moreController.current === controller) moreController.current = null;
    }
  }

  const status =
    holdingsOnly && active.status === "ready" && !active.response.tokens.length
      ? normalized
        ? "No held tokens match your search."
        : "No tokens available to sell. Add holdings or refresh your wallet balances."
      : active.status === "loading"
        ? "Loading tokens…"
        : active.status === "error"
          ? active.message
          : !active.response.tokens.length
            ? active.response.defaultView === "wallet"
              ? "No tokens in this wallet."
              : "No tokens match your search."
            : active.response.includesMarketResults
              ? "Solana tokens"
              : active.response.defaultView === "wallet"
                ? active.response.tokens.some((token) => !token.owned)
                  ? "Your tokens and market"
                  : "Your tokens"
                : active.response.defaultView === "market"
                  ? "Trending on Solana"
                  : "Search results";

  const displayStatus =
    holdingsOnly && active.status === "ready" && active.response.tokens.length
      ? `${balanceContext || "Your"} holdings · available to sell`
      : status;
  return (
    <div className="token-picker">
      <span className="token-picker-label">{label}</span>
      <button
        type="button"
        id={triggerId}
        className="token-picker-trigger secondary"
        aria-label={
          selected
            ? `${label}: ${selectedDisplay!.symbol}. Change token`
            : `Choose ${label.toLowerCase()}`
        }
        aria-describedby={
          selectedDisplay?.detail ? `${inputId}-trade-detail` : undefined
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setQuery("");
          setSelection(null);
          setOpen(true);
        }}
      >
        {selected ? (
          <>
            <TokenIcon
              symbol={selectedDisplay!.symbol}
              imageUrl={selected.imageUrl}
            />
            <span className="token-picker-selected-copy">
              <strong>{selectedDisplay!.symbol}</strong>
              {selectedDisplay!.name !== selectedDisplay!.symbol && (
                <span>{selectedDisplay!.name}</span>
              )}
            </span>
            {(selectedPrice ||
              (selectedQuoteFresh && finite(selectedResult?.priceUsd)) ||
              balance !== null) && (
              <span className="token-picker-selected-value">
                {(selectedPrice ||
                  (selectedQuoteFresh && finite(selectedResult?.priceUsd))) && (
                  <strong>
                    {selectedQuoteFresh && finite(selectedResult?.priceUsd)
                      ? money(selectedResult.priceUsd, true)
                      : money(selectedPrice!, true)}
                  </strong>
                )}
                {balance !== null && (
                  <small>
                    {holdingsOnly ? "Available" : "Balance"} {balance}{" "}
                    {selectedDisplay!.symbol}
                  </small>
                )}
              </span>
            )}
          </>
        ) : (
          <span className="token-picker-placeholder">Select token</span>
        )}
        <ChevronDown
          size={16}
          aria-hidden="true"
          className="token-picker-trigger-chevron"
        />
      </button>
      {selectedDisplay?.detail && (
        <p id={`${inputId}-trade-detail`} className="field-help">
          {selectedDisplay.detail}
        </p>
      )}
      {open && (
        <Modal
          title="Select token"
          className="token-picker-modal"
          initialFocusSelector=".token-picker-input"
          onClose={closePicker}
        >
          <div className="token-picker-chooser">
            <div className="token-picker-search">
              <Search size={18} aria-hidden="true" />
              <input
                id={inputId}
                ref={searchInput}
                aria-label="Search tokens"
                autoFocus
                className="token-picker-input"
                type="search"
                placeholder="Name, symbol or mint"
                value={query}
                maxLength={128}
                autoComplete="off"
                disabled={selection?.status === "saving"}
                spellCheck={false}
                aria-controls={resultsId}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closePicker();
                  }
                }}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <p
              className="token-picker-status"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              {displayStatus}
              {active.status === "ready" &&
                active.response.tokens.length > 0 && (
                  <span className="token-picker-sr-only">
                    . {active.response.tokens.length} matching tokens.
                  </span>
                )}
            </p>
            {active.status === "ready" && active.response.dataError && (
              <p className="token-picker-data-note">
                Some market data is unavailable. Tokens without prices are
                labelled below.
              </p>
            )}
            {selection && (
              <div className="token-picker-selection">
                <p role="status">{selection.message}</p>
                {selection.status === "saving" && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      selectionController.current?.abort();
                      selectionController.current = null;
                      focusAfterCancel.current = true;
                      setSelection(null);
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>
            )}
            <div
              id={resultsId}
              className="token-picker-results"
              aria-label="Token results"
              aria-busy={active.status === "loading"}
            >
              {active.status === "loading" && (
                <div className="token-picker-skeletons" aria-hidden="true">
                  {[0, 1, 2, 3].map((index) => (
                    <div className="token-picker-skeleton-row" key={index}>
                      <span className="token-picker-skeleton-icon" />
                      <span className="token-picker-skeleton-copy">
                        <i />
                        <i />
                      </span>
                      <span className="token-picker-skeleton-price" />
                      <span className="token-picker-skeleton-meta" />
                    </div>
                  ))}
                </div>
              )}
              {active.status === "error" && (
                <div className="token-picker-recovery">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setRetry((value) => value + 1);
                      searchInput.current?.focus({ preventScroll: true });
                    }}
                  >
                    Retry search
                  </button>
                </div>
              )}
              {active.status === "ready" &&
                active.response.tokens.map((token) => {
                  const asset = assets.find((item) => item.id === token.id);
                  const selectable = tokenCanBeSelected(token, assets, purpose);
                  const selected = token.id === value;
                  const quoteFresh = tokenQuoteIsFresh(
                    token,
                    active.response.fetchedAt,
                  );
                  const change = finite(token.change24hPercent)
                    ? token.change24hPercent
                    : undefined;
                  const display = tradeAssetDisplay(token, displayContext);
                  const displayName =
                    token.identity === "native-sol" && token.id === "solana"
                      ? "Native SOL"
                      : display.name;
                  const held =
                    asset && walletBalances
                      ? formatTokenAmount(
                          walletBalances[token.id],
                          asset.decimals,
                        )
                      : walletBalances &&
                          token.owned &&
                          Number.isInteger(token.decimals) &&
                          token.decimals! >= 0 &&
                          token.decimals! <= 18
                        ? formatTokenAmount(
                            token.balanceAtomic,
                            token.decimals!,
                          )
                        : null;
                  return (
                    <div className="token-picker-row" key={token.id}>
                      <button
                        type="button"
                        className="token-picker-result"
                        disabled={!selectable || selection?.status === "saving"}
                        aria-pressed={selected}
                        onClick={() => {
                          if (selectable) void chooseToken(token);
                        }}
                      >
                        <TokenIcon
                          symbol={display.symbol}
                          imageUrl={token.imageUrl}
                        />
                        <span className="token-picker-copy">
                          <strong>
                            {display.symbol}
                            {selected && <Check size={14} aria-hidden="true" />}
                          </strong>
                          {displayName !== display.symbol && (
                            <span>{displayName}</span>
                          )}
                        </span>
                        <span className="token-picker-quote">
                          <strong>
                            {quoteFresh &&
                            finite(token.priceUsd) &&
                            token.priceUsd > 0
                              ? money(token.priceUsd, true)
                              : "Price unavailable"}
                          </strong>
                          {quoteFresh && change !== undefined && (
                            <small
                              className={
                                change > 0
                                  ? "is-up"
                                  : change < 0
                                    ? "is-down"
                                    : undefined
                              }
                              aria-label={`24 hour change ${number(change, 2)} percent`}
                            >
                              {change > 0 ? "+" : ""}
                              {number(change, 2)}% · 24h
                            </small>
                          )}
                        </span>
                        <span className="token-picker-meta">
                          {display.detail && (
                            <span>
                              Wrapped for trading · network fees separate
                            </span>
                          )}
                          {tokenIdentityNote(token) && (
                            <span>{tokenIdentityNote(token)}</span>
                          )}
                          {finite(token.marketCapUsd) ? (
                            <span>Cap {money(token.marketCapUsd)}</span>
                          ) : finite(token.marketCapRank) ? (
                            <span>Rank #{number(token.marketCapRank, 0)}</span>
                          ) : null}
                          {held !== null && (
                            <span>
                              {holdingsOnly ? "Available" : "Balance"} {held}
                            </span>
                          )}
                          {!selectable && (
                            <span>{tokenSelectionHint(token, purpose)}</span>
                          )}
                        </span>
                      </button>
                      {token.mint && (
                        <TokenMintAddress key={token.mint} mint={token.mint} />
                      )}
                    </div>
                  );
                })}
            </div>
            {active.status === "ready" &&
              active.response.hasMore &&
              page.current < 10 && (
                <div className="token-picker-more">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void loadMore()}
                    disabled={
                      more === "loading" || selection?.status === "saving"
                    }
                  >
                    {more === "loading"
                      ? "Loading more…"
                      : more === "error"
                        ? "Retry loading more"
                        : "Load more"}
                  </button>
                  <span role="status">
                    {more === "error"
                      ? "More tokens could not be loaded."
                      : more === "loading"
                        ? "Loading more tokens…"
                        : ""}
                  </span>
                </div>
              )}
          </div>
        </Modal>
      )}
    </div>
  );
}
