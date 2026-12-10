"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  GitBranch,
  Radio,
  Tag,
  Wallet,
} from "lucide-react";
import type { AppState, SaleBasisPoints } from "@/core/types";
import { INTRO_EXAMPLE } from "@/core/intro-example";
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
  const [sellBps, setSellBps] = useState<SaleBasisPoints>(
    INTRO_EXAMPLE.sellBps,
  );
  const ruleUrl = `/rules?mode=${executionMode === "wallet" ? "live" : "demo"}#rule=${encodeRuleTemplate({ ...INTRO_EXAMPLE, sellBps })}`;
  const signal = state.assets.find(
    (asset) => asset.id === INTRO_EXAMPLE.signalId,
  )!;
  const signalPrice = state.prices[signal.id];
  const signalFresh =
    state.market.mode === "live" &&
    signalPrice?.source === "coingecko" &&
    isPriceFresh(signalPrice, state.market.maxObservationAgeSeconds) &&
    !!signalPrice.priceUsd;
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
              : "Try a rule with live prices and simulated trades using sample holdings. No wallet needed."}
          </p>
          <div className="welcome-actions">
            {executionMode === "paper" && (
              <Link href={ruleUrl} className="button">
                Try sample rule <ArrowRight size={18} aria-hidden="true" />
              </Link>
            )}
            <button
              className={executionMode === "paper" ? "secondary" : undefined}
              onClick={connect}
              disabled={busy}
            >
              <Wallet size={18} aria-hidden="true" />
              {busy ? "Connecting…" : "Connect your wallet"}
            </button>
          </div>
        </div>

        <figure
          className="welcome-rule"
          aria-label="Illustrative Solana rule with independent Buy and Sell actions"
        >
          <figcaption>
            <strong>Illustrative rule</strong>
            <span>Not activated</span>
          </figcaption>
          <div className="welcome-rule-body">
            <div className="welcome-rule-step welcome-signal">
              <span className="welcome-block-label">
                <Radio size={16} aria-hidden="true" /> Signal
              </span>
              <div className="welcome-signal-value">
                <AssetMark asset={signal} />
                <div>
                  <strong>{signal.name}</strong>
                  <small>Watch {signal.symbol}</small>
                </div>
                <div className="welcome-signal-price">
                  {signalFresh ? (
                    <strong>{money(signalPrice.priceUsd!, true)}</strong>
                  ) : pending ? (
                    <span
                      className="skeleton-bone inline-price-skeleton"
                      aria-label={`Loading ${signal.name} price`}
                    />
                  ) : (
                    <small>Price unavailable</small>
                  )}
                  {signalFresh && <small>Live CoinGecko price</small>}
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
              <strong>At or above {money(INTRO_EXAMPLE.threshold)}</strong>
              <small>Illustrative trigger price</small>
            </div>
            <p className="welcome-branch-label">
              <GitBranch size={18} aria-hidden="true" /> Independent actions
            </p>
            <div className="welcome-action-branches">
              <div className="welcome-rule-step welcome-entry">
                <span className="welcome-block-label">
                  <ArrowDownLeft size={16} aria-hidden="true" /> Buy
                </span>
                <strong>
                  Buy {INTRO_EXAMPLE.entryBasket.name} with{" "}
                  {INTRO_EXAMPLE.budgetUsdc} USDC
                </strong>
                <small>Uses existing USDC</small>
              </div>
              <div className="welcome-rule-step welcome-exit">
                <span className="welcome-block-label">
                  <ArrowUpRight size={16} aria-hidden="true" /> Sell
                </span>
                <strong>
                  Sell {sellBps / 100}% of {INTRO_EXAMPLE.basket.name}
                </strong>
                <small>Receive USDC</small>
                <SegmentedChoice<SaleBasisPoints>
                  label={`Percentage of ${INTRO_EXAMPLE.basket.name} to sell`}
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
