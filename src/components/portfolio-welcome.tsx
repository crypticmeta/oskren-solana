"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowRight, Radio, Tag, Wallet, Zap } from "lucide-react";
import type { AppState, SaleBasisPoints } from "@/core/types";
import { isPriceFresh, money, time } from "@/client/format";
import { encodeRuleTemplate } from "@/client/rule-templates";
import { AssetMark } from "./portfolio-view";
import { SegmentedChoice } from "./ui/segmented-choice";
import "./ui/rule-controls.css";
import "./portfolio-welcome.css";

/** A product preview, never a substitute for a connected wallet's balances. */
export function PortfolioWelcome({
  state,
  connect,
  busy,
  executionMode,
}: {
  state: AppState;
  connect: () => void;
  busy: boolean;
  executionMode: "paper" | "wallet";
}) {
  const [sellBps, setSellBps] = useState<SaleBasisPoints>(5000);
  const currentBtc = state.prices.bitcoin;
  const exampleThreshold =
    currentBtc?.priceUsd &&
    isPriceFresh(currentBtc, state.market.maxObservationAgeSeconds)
      ? currentBtc.priceUsd
      : null;
  const ruleUrl = exampleThreshold
    ? `/rules?mode=${executionMode === "wallet" ? "live" : "demo"}#rule=${encodeRuleTemplate(
        {
          version: 2,
          signalId: "bitcoin",
          operator: "lte",
          threshold: exampleThreshold,
          sellBps,
          basket: {
            name: "Speculative",
            assetIds: ["jupiter-exchange-solana", "bonk", "dogwifcoin"],
          },
        },
      )}`
    : `/rules?mode=${executionMode === "wallet" ? "live" : "demo"}`;
  const bitcoin = state.assets.find((asset) => asset.id === "bitcoin")!;
  const btcPrice = state.prices.bitcoin;
  const btcFresh =
    state.market.mode === "live" &&
    btcPrice?.source === "coingecko" &&
    isPriceFresh(btcPrice, state.market.maxObservationAgeSeconds) &&
    !!btcPrice.priceUsd;
  const pending =
    state.market.mode === "live" &&
    !state.market.updatedAt &&
    !state.market.error &&
    state.worker.status !== "error";
  return (
    <div className="portfolio-welcome">
      <section className="welcome-intro" aria-labelledby="welcome-title">
        <div className="welcome-copy">
          <h1 id="welcome-title">Plan your next trade.</h1>
          <p className="welcome-description">
            {executionMode === "wallet"
              ? "Set a price condition and choose what to buy or sell. Connect your wallet to use your holdings and approve real swaps."
              : "Try price-based rules with live data and simulated trades. Connect your wallet to practice with your holdings."}
          </p>
          <div className="welcome-actions">
            <button onClick={connect} disabled={busy}>
              <Wallet size={18} aria-hidden="true" />
              {busy ? "Connecting…" : "Connect your wallet"}
            </button>
          </div>
        </div>

        <figure
          className="welcome-rule"
          aria-label="Interactive example sell rule"
        >
          <figcaption>
            <strong>Example rule</strong>
            <span>Example · no trade</span>
          </figcaption>
          <div className="welcome-rule-body">
            <div className="welcome-rule-step welcome-signal">
              <span className="welcome-block-label">
                <Radio size={16} aria-hidden="true" /> Signal
              </span>
              <div className="welcome-signal-value">
                <AssetMark asset={bitcoin} />
                <div>
                  <strong>Bitcoin</strong>
                  <small>Watch BTC</small>
                </div>
                <div className="welcome-signal-price">
                  {btcFresh ? (
                    <strong>{money(btcPrice.priceUsd!, true)}</strong>
                  ) : pending ? (
                    <span
                      className="skeleton-bone inline-price-skeleton"
                      aria-label="Loading Bitcoin price"
                    />
                  ) : (
                    <small>Price unavailable</small>
                  )}
                  {btcFresh && <small>Live CoinGecko price</small>}
                </div>
              </div>
            </div>
            <ArrowDown
              className="welcome-connector"
              size={22}
              aria-hidden="true"
            />
            <div className="welcome-rule-step welcome-condition">
              <span className="welcome-block-label">
                <Tag size={16} aria-hidden="true" /> Condition
              </span>
              <strong>
                {exampleThreshold
                  ? `At or below ${money(exampleThreshold, true)}`
                  : "Choose a trigger price"}
              </strong>
              <small>
                {exampleThreshold
                  ? "Current price"
                  : "Set your price in the builder"}
              </small>
            </div>
            <ArrowDown
              className="welcome-connector"
              size={22}
              aria-hidden="true"
            />
            <div className="welcome-rule-step welcome-exit">
              <span className="welcome-block-label">
                <Zap size={16} aria-hidden="true" /> Sell
              </span>
              <strong>Sell {sellBps / 100}% of a basket</strong>
              <small>JUP + BONK + WIF → USDC</small>
              <SegmentedChoice<SaleBasisPoints>
                label="Example percentage to sell"
                value={sellBps}
                onChange={setSellBps}
                options={[
                  { value: 2500, label: "25%" },
                  { value: 5000, label: "50%" },
                  { value: 10000, label: "100%" },
                ]}
              />
            </div>
          </div>
          <Link href={ruleUrl} className="welcome-open-rule">
            Try this rule <ArrowRight size={18} aria-hidden="true" />
          </Link>
        </figure>
      </section>

      <section
        className="welcome-market"
        aria-labelledby="welcome-market-title"
      >
        <div className="welcome-market-heading">
          <div>
            <h2 id="welcome-market-title">Market prices</h2>
            <p>Live prices from CoinGecko.</p>
          </div>
          <span>
            {state.market.updatedAt
              ? `Updated ${time(state.market.updatedAt)}`
              : pending
                ? "Loading live prices…"
                : "Waiting for fresh prices"}
          </span>
        </div>
        <ul className="welcome-price-list">
          {state.assets
            .filter((asset) => asset.id !== "usd-coin")
            .map((asset) => {
              const observation = state.prices[asset.id];
              const fresh =
                state.market.mode === "live" &&
                observation?.source === "coingecko" &&
                isPriceFresh(
                  observation,
                  state.market.maxObservationAgeSeconds,
                ) &&
                !!observation.priceUsd;
              return (
                <li key={asset.id}>
                  <div>
                    <AssetMark asset={asset} />
                    <span>
                      <strong>{asset.symbol}</strong>
                      <small>{asset.name}</small>
                    </span>
                  </div>
                  {fresh ? (
                    <strong>{money(observation.priceUsd!, true)}</strong>
                  ) : pending ? (
                    <span
                      className="skeleton-bone inline-price-skeleton"
                      aria-label={`Loading ${asset.name} price`}
                    />
                  ) : (
                    <span className="muted">Unavailable</span>
                  )}
                </li>
              );
            })}
        </ul>
      </section>
      <p className="welcome-footnote">
        {executionMode === "wallet"
          ? "Live plans monitor your condition. Each triggered swap needs your wallet approval."
          : "Demo never moves funds. The builder uses labeled sample holdings until you connect a wallet."}
      </p>
    </div>
  );
}
