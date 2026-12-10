"use client";

import Decimal from "decimal.js";
import { useState } from "react";
import { ArrowRight, Plus, RefreshCw, Wallet } from "lucide-react";
import Link from "next/link";
import type { AppState, Asset } from "@/core/types";
import {
  assetValue,
  money,
  number,
  quantity,
  isPriceFresh,
  shortAddress,
  time,
} from "@/client/format";
import "./portfolio-view.css";

export function AssetMark({ asset }: { asset: Asset }) {
  const [failedUrl, setFailedUrl] = useState("");
  return (
    <span
      className={`asset-mark asset-${asset.symbol.toLowerCase()}`}
      aria-hidden="true"
    >
      {asset.imageUrl && failedUrl !== asset.imageUrl ? (
        <img
          src={asset.imageUrl}
          alt=""
          width="44"
          height="44"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(asset.imageUrl!)}
        />
      ) : (
        asset.symbol.charAt(0)
      )}
    </span>
  );
}

export function PortfolioView({
  state,
  newBasket,
  importWallet,
  busy,
  refreshing = false,
  walletDataError = "",
  executionMode,
}: {
  state: AppState;
  newBasket: () => void;
  importWallet: () => void;
  busy: boolean;
  refreshing?: boolean;
  walletDataError?: string;
  executionMode: "paper" | "wallet";
}) {
  const portfolio = state.portfolio;
  const unsettled = state.plans.some((plan) =>
    ["active", "paused", "triggered", "partial", "failed"].includes(
      plan.status,
    ),
  );
  const importIncomplete =
    state.walletImport && state.walletImport.status !== "ready";
  if (
    !portfolio ||
    refreshing ||
    walletDataError ||
    importIncomplete ||
    portfolio.source !== "wallet" ||
    portfolio.walletAddress !== state.walletAddress
  )
    return (
      <div className="portfolio-dashboard">
        <div className="page-title">
          <div>
            <h1>Portfolio</h1>
            <p>Your supported wallet holdings.</p>
          </div>
        </div>
        {refreshing && (
          <p className="sr-only" role="status">
            Loading wallet balances…
          </p>
        )}
        <section
          className="wallet-data-status"
          aria-busy={refreshing}
          aria-label="Wallet balances"
        >
          <Wallet size={28} aria-hidden="true" />
          <h2>
            {refreshing
              ? "Reading your wallet"
              : walletDataError || state.walletImport?.status === "error"
                ? "Your balances couldn’t load"
                : "Load your wallet balances"}
          </h2>
          {state.walletAddress && (
            <p className="wallet-address">
              {shortAddress(state.walletAddress)}
            </p>
          )}
          <p
            role={
              walletDataError || state.walletImport?.status === "error"
                ? "alert"
                : undefined
            }
          >
            {walletDataError ||
              state.walletImport?.error ||
              (refreshing
                ? "We’re reading your supported holdings from Solana. Their live prices will appear when available."
                : "Read supported holdings from your wallet to create a plan.")}
          </p>
          {refreshing && (
            <div className="wallet-snapshot-skeleton">
              <div aria-hidden="true">
                {[0, 1, 2].map((id) => (
                  <div className="skeleton-table-row" key={id}>
                    <span className="skeleton-bone skeleton-avatar" />
                    <span className="skeleton-bone skeleton-line long" />
                    <span className="skeleton-bone skeleton-line medium" />
                  </div>
                ))}
              </div>
            </div>
          )}
          <button onClick={importWallet} disabled={busy || unsettled}>
            <RefreshCw size={16} aria-hidden="true" />
            {refreshing ? "Loading balances…" : "Try loading balances"}
          </button>
          {unsettled && (
            <p>
              Finish or cancel your unfinished plan before refreshing balances.{" "}
              <Link href="/plans">View plans</Link>
            </p>
          )}
        </section>
      </div>
    );
  const pricesLoading =
    state.market.mode === "live" &&
    !state.market.updatedAt &&
    !state.market.error &&
    state.worker.status !== "error";
  const walletSnapshot =
    portfolio.source === "wallet" && !portfolio.paperModified;
  const held = state.assets.filter(
    (asset) => BigInt(portfolio.balances[asset.id] || "0") > 0n,
  );
  const usdc = state.assets.find((asset) => asset.id === "usd-coin")!;
  const usdcValue = assetValue(usdc, portfolio.paperUsdcAtomic, state.prices);
  const values = held.map((asset) =>
    assetValue(asset, portfolio.balances[asset.id], state.prices),
  );
  const total = values.reduce<Decimal>(
    (sum, value) => sum.add(value || 0),
    usdcValue || new Decimal(0),
  );
  const missing =
    values.some((value) => value === null) ||
    (BigInt(portfolio.paperUsdcAtomic) > 0n && !usdcValue);
  const noValuation =
    held.length > 0 &&
    values.every((value) => value === null) &&
    (BigInt(portfolio.paperUsdcAtomic) === 0n || !usdcValue);
  const stale = held.some(
    (asset) =>
      state.prices[asset.id]?.priceUsd &&
      !isPriceFresh(
        state.prices[asset.id],
        state.market.maxObservationAgeSeconds,
      ),
  );
  const active = state.plans.filter((plan) =>
    ["active", "paused", "triggered"].includes(plan.status),
  ).length;
  return (
    <div className="portfolio-dashboard">
      <div className="page-title">
        <div>
          <h1>Portfolio</h1>
          <p>Supported holdings and live prices.</p>
        </div>
        <div className="portfolio-title-actions">
          <button
            className="secondary"
            onClick={importWallet}
            disabled={busy || unsettled}
          >
            <RefreshCw size={17} aria-hidden="true" />
            Refresh balances
          </button>
          <Link className="button" href="/rules">
            <Plus size={19} aria-hidden="true" />
            Create plan
          </Link>
        </div>
      </div>
      <div className="wallet-snapshot-note">
        <span>
          <Wallet size={14} aria-hidden="true" />
          {shortAddress(state.walletAddress!)} · Balances read at{" "}
          {time(portfolio.snapshotAt)}
        </span>
        <span>
          {unsettled ? (
            <>
              Finish or cancel your plan before refreshing balances.{" "}
              <Link href="/plans">View plans</Link>
            </>
          ) : executionMode === "paper" ? (
            "Demo uses a simulated copy of these balances."
          ) : (
            "Live swaps recheck balances before submission."
          )}
        </span>
      </div>
      <section className="portfolio-overview" aria-label="Portfolio summary">
        <div className="portfolio-total">
          <p>
            {walletSnapshot
              ? "Supported holdings value"
              : "Simulated portfolio value"}
          </p>
          <div className="large-number">
            {pricesLoading ? (
              <span
                className="skeleton-bone total-value-skeleton"
                aria-label="Loading portfolio value"
              />
            ) : noValuation ? (
              "Unavailable"
            ) : (
              money(total)
            )}
            {missing && !pricesLoading && <span className="muted">*</span>}
          </div>
          <small>
            {pricesLoading
              ? "Waiting for market prices"
              : stale
                ? "Includes last-known prices"
                : missing
                  ? "Partial valuation"
                  : state.market.mode === "replay"
                    ? "Illustrative replay prices"
                    : "CoinGecko market prices"}
          </small>
        </div>
        <div className="overview-counts">
          <span>
            <small>Assets held</small>
            <strong>{held.length}</strong>
          </span>
          <span>
            <small>Plans in progress</small>
            <strong>{active}</strong>
          </span>
        </div>
      </section>
      {portfolio.paperModified && portfolio.source === "wallet" && (
        <p className="notice">
          Demo has changed this copy of your wallet snapshot. Import fresh
          balances before activating Live rules.
        </p>
      )}
      {missing && !pricesLoading && (
        <p className="notice">
          * Total includes only assets with available prices. See missing values
          below.
        </p>
      )}
      {stale && (
        <p className="notice">
          Some prices are out of date. Values below are last-known estimates;
          your rules wait for fresh market data.
        </p>
      )}
      <div className="portfolio-grid">
        <section className="panel holdings-panel">
          <div className="panel-heading">
            <h2>Holdings</h2>
            <span>
              {walletSnapshot ? "Wallet snapshot" : "Simulated balances"}
            </span>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>{walletSnapshot ? "Balance" : "Demo balance"}</th>
                  <th>Price</th>
                  <th className="numeric">Value</th>
                </tr>
              </thead>
              <tbody>
                {held.map((asset) => (
                  <tr key={asset.id}>
                    <td>
                      <div className="asset-cell">
                        <AssetMark asset={asset} />
                        <div>
                          <strong>{asset.name}</strong>
                          <small>
                            {asset.symbol}
                            {!asset.canSell ||
                            portfolio.tokenRestrictions?.[asset.id]
                              ? " · View only"
                              : ""}
                          </small>
                          {portfolio.tokenRestrictions?.[asset.id] && (
                            <small>
                              {portfolio.tokenRestrictions[asset.id]}
                            </small>
                          )}
                          <small className="mobile-balance">
                            {number(
                              quantity(
                                portfolio.balances[asset.id],
                                asset.decimals,
                              ),
                            )}{" "}
                            units
                          </small>
                        </div>
                      </div>
                    </td>
                    <td>
                      {number(
                        quantity(portfolio.balances[asset.id], asset.decimals),
                      )}
                      {BigInt(portfolio.reserved[asset.id] || "0") > 0n && (
                        <small>
                          {number(
                            quantity(
                              portfolio.reserved[asset.id],
                              asset.decimals,
                            ),
                          )}{" "}
                          reserved
                        </small>
                      )}
                    </td>
                    <td>
                      {pricesLoading ? (
                        <>
                          <span
                            className="skeleton-bone inline-price-skeleton"
                            aria-hidden="true"
                          />
                          <span className="sr-only">Loading price</span>
                        </>
                      ) : state.prices[asset.id]?.priceUsd ? (
                        money(state.prices[asset.id].priceUsd!, true)
                      ) : (
                        "Unavailable"
                      )}
                      {state.prices[asset.id]?.priceUsd &&
                        !isPriceFresh(
                          state.prices[asset.id],
                          state.market.maxObservationAgeSeconds,
                        ) && <small>Price out of date</small>}
                    </td>
                    <td className="numeric">
                      {pricesLoading ? (
                        <>
                          <span
                            className="skeleton-bone inline-value-skeleton"
                            aria-hidden="true"
                          />
                          <span className="sr-only">Loading value</span>
                        </>
                      ) : assetValue(
                          asset,
                          portfolio.balances[asset.id],
                          state.prices,
                        )?.toNumber() === undefined ? (
                        "—"
                      ) : (
                        money(
                          assetValue(
                            asset,
                            portfolio.balances[asset.id],
                            state.prices,
                          )!,
                        )
                      )}
                    </td>
                  </tr>
                ))}
                {BigInt(portfolio.paperUsdcAtomic) > 0n && (
                  <tr>
                    <td>
                      <div className="asset-cell">
                        <AssetMark asset={usdc} />
                        <div>
                          <strong>Simulated USDC</strong>
                          <small>Simulated proceeds</small>
                          <small className="mobile-balance">
                            {number(quantity(portfolio.paperUsdcAtomic, 6))}{" "}
                            units
                          </small>
                        </div>
                      </div>
                    </td>
                    <td>{number(quantity(portfolio.paperUsdcAtomic, 6))}</td>
                    <td>
                      {state.prices["usd-coin"]?.priceUsd
                        ? money(state.prices["usd-coin"].priceUsd!, true)
                        : "Unavailable"}
                    </td>
                    <td className="numeric">
                      {usdcValue ? money(usdcValue) : "—"}
                    </td>
                  </tr>
                )}
                {!held.length && !BigInt(portfolio.paperUsdcAtomic) && (
                  <tr>
                    <td colSpan={4}>
                      <div className="empty-inline">
                        <strong>No supported holdings found</strong>
                        <p>
                          No token holdings were found in this snapshot. Refresh
                          after receiving tokens.
                        </p>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="panel-footnote">
            {walletSnapshot
              ? "Some tokens may be view-only or have no current price. Refresh after transfers."
              : "Demo exits use simulated balances and never move wallet funds."}
          </div>
        </section>
      </div>
      <section className="baskets-section">
        <div className="section-heading">
          <h2>Baskets</h2>
          <button className="secondary" onClick={newBasket}>
            <Plus size={18} aria-hidden="true" />
            New basket
          </button>
        </div>
        {state.baskets.map((basket) => {
          const basketValues = basket.assetIds.map((id) => {
            const asset = state.assets.find((item) => item.id === id)!;
            return assetValue(
              asset,
              portfolio.balances[id] || "0",
              state.prices,
            );
          });
          const sum = basketValues.reduce<Decimal>(
            (value, item) => value.add(item || 0),
            new Decimal(0),
          );
          return (
            <Link
              key={basket.id}
              href={`/rules?basket=${encodeURIComponent(basket.id)}`}
              className="basket-row"
            >
              <div className="basket-name">
                <strong>{basket.name}</strong>
                <span className="count-label">
                  {basket.assetIds.length} assets
                </span>
              </div>
              <div className="basket-allocation">
                <div className="allocation-bar" aria-hidden="true">
                  {basketValues.map((value, index) => (
                    <span
                      key={basket.assetIds[index]}
                      style={{
                        flex: sum.gt(0) ? value?.div(sum).toNumber() || 0 : 0,
                      }}
                    />
                  ))}
                </div>
                <div
                  className="allocation-labels"
                  aria-label="Basket allocation by available USD values"
                >
                  {basket.assetIds.map((id, index) => {
                    const asset = state.assets.find((item) => item.id === id)!;
                    const value = basketValues[index];
                    return (
                      <span key={id}>
                        <i aria-hidden="true" />
                        <strong>{asset.symbol}</strong>{" "}
                        {pricesLoading
                          ? "Loading"
                          : value === null
                            ? "Unpriced"
                            : sum.gt(0)
                              ? `${value.div(sum).mul(100).toFixed(1)}%`
                              : "—"}
                      </span>
                    );
                  })}
                </div>
                {basketValues.some((value) => value === null) &&
                  !pricesLoading && (
                    <small className="allocation-note">
                      Allocation excludes unpriced assets.
                    </small>
                  )}
              </div>
              <span className="basket-value">
                {pricesLoading ? (
                  <>
                    <span
                      className="skeleton-bone inline-value-skeleton"
                      aria-hidden="true"
                    />
                    <span className="sr-only">Loading basket value</span>
                  </>
                ) : basketValues.every((value) => value === null) ? (
                  "Unavailable"
                ) : (
                  <>
                    {money(sum)}
                    {basketValues.some((value) => value === null) && (
                      <small>Partial value</small>
                    )}
                  </>
                )}
              </span>
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
          );
        })}
        {!state.baskets.length && (
          <div className="empty-state">
            <h3>Choose your first basket</h3>
            <p>Group the tokens you want a plan to act on.</p>
            <button onClick={newBasket}>Create basket</button>
          </div>
        )}
      </section>
    </div>
  );
}
