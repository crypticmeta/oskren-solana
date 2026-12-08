"use client";

import { useState } from "react";
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Radio,
  Tag,
} from "lucide-react";

export interface LandingToken {
  id: string;
  name: string;
  symbol: string;
  imageUrl: string;
}
export interface LandingExampleProps {
  signal: LandingToken;
  buyToken: LandingToken;
  exitTokens: LandingToken[];
  entryLinks: Record<"25" | "100" | "250", string>;
  exitLinks: Record<"2500" | "5000" | "10000", string>;
  combinedLinks: Record<
    "25" | "100" | "250",
    Record<"2500" | "5000" | "10000", string>
  >;
  combinedSellToken: LandingToken;
}

export function LandingTokenMark({
  token,
  size = 32,
}: {
  token: LandingToken;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <span
      className="landing-token-mark"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {failed ? (
        <span>{token.symbol.slice(0, 1)}</span>
      ) : (
        <img
          src={token.imageUrl}
          width={size}
          height={size}
          alt=""
          decoding="async"
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
}

export function LandingRuleExample({
  signal,
  buyToken,
  combinedLinks,
  combinedSellToken,
}: LandingExampleProps) {
  const [budget, setBudget] = useState<"25" | "100" | "250">("100");
  const [sellBps, setSellBps] = useState<"2500" | "5000" | "10000">("5000");
  const href = combinedLinks[budget][sellBps];
  function action(kind: "entry" | "exit") {
    const buy = kind === "entry";
    const targets = buy ? [buyToken] : [combinedSellToken];
    return (
      <div
        className={`landing-example-step landing-action landing-${buy ? "buy" : "sell"}`}
      >
        <i className="landing-port landing-port-in" aria-hidden="true" />
        <div className="landing-action-top">
          <div className="landing-block-label">
            {buy ? (
              <ArrowDownLeft aria-hidden="true" />
            ) : (
              <ArrowUpRight aria-hidden="true" />
            )}
            <span>{buy ? "Buy" : "Sell"}</span>
          </div>
          <div className="landing-action-description">
            <div className="landing-action-targets">
              {targets.map((token) => (
                <span key={token.id}>
                  <LandingTokenMark token={token} size={24} />
                  <strong>{token.symbol}</strong>
                </span>
              ))}
              {!buy && <small>→ USDC</small>}
            </div>
          </div>
        </div>
        <div
          className="landing-example-amounts"
          role="group"
          aria-label={
            buy ? "Example USDC budget" : "Example percentage to sell"
          }
        >
          {buy
            ? (["25", "100", "250"] as const).map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={budget === value}
                  onClick={() => setBudget(value)}
                >
                  {value} USDC
                </button>
              ))
            : (["2500", "5000", "10000"] as const).map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={sellBps === value}
                  onClick={() => setSellBps(value)}
                >
                  {Number(value) / 100}%
                </button>
              ))}
        </div>
      </div>
    );
  }
  return (
    <figure
      className="landing-preview"
      aria-label="An illustrative condition connected to Buy and Sell actions"
    >
      <figcaption>Example rule</figcaption>
      <ol className="landing-example-flow">
        <li className="landing-example-step landing-signal">
          <div className="landing-block-label">
            <Radio aria-hidden="true" />
            <span>Signal</span>
          </div>
          <div className="landing-example-value">
            <LandingTokenMark token={signal} size={36} />
            <span>
              <strong>Bitcoin</strong>
              <small>BTC</small>
            </span>
          </div>
          <i className="landing-port landing-port-out" aria-hidden="true" />
        </li>
        <li className="landing-example-step landing-condition">
          <i className="landing-port landing-port-in" aria-hidden="true" />
          <div className="landing-block-label">
            <Tag aria-hidden="true" />
            <span>When</span>
          </div>
          <span className="landing-example-condition-value">
            <strong className="landing-example-threshold">BTC ≤ $95,000</strong>
            <small>Illustrative price</small>
          </span>
          <i className="landing-port landing-port-out" aria-hidden="true" />
        </li>
        <li
          className="landing-action-branches is-combined"
          aria-live="polite"
          aria-atomic="true"
        >
          {action("entry")}
          {action("exit")}
        </li>
      </ol>
      <div className="landing-example-foot">
        <a className="landing-build-link" href={href}>
          Try this rule in Demo <ArrowRight size={18} aria-hidden="true" />
        </a>
        <div className="landing-example-caption">
          <p>Buy uses existing USDC, not Sell proceeds.</p>
        </div>
      </div>
    </figure>
  );
}
