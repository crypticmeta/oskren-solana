"use client";

import { useLayoutEffect, useRef, useState } from "react";
import {
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  ChevronRight,
  Info,
  ArrowRight,
  Radio,
  ArrowDownLeft,
  ArrowUpRight,
} from "lucide-react";

export interface LandingToken {
  id: string;
  name: string;
  symbol: string;
  imageUrl: string;
}
export interface LandingExampleProps {
  signal: LandingToken;
  thresholdUsd: string;
  buyToken: LandingToken;
  exitTokens: LandingToken[];
  entryLinks: Record<"25" | "100" | "250", string>;
  exitLinks: Record<"2500" | "5000" | "10000", string>;
  combinedLinks: Record<
    "25" | "50" | "100" | "250",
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

type Point = { x: number; y: number };
type Route = {
  signal: string;
  condition: string;
  buy: string;
  sell: string;
  ports: Point[];
  junction: Point;
  width: number;
  height: number;
};
const path = (...parts: (string | number)[]) => parts.join(" ");

export function LandingRuleExample({
  signal,
  thresholdUsd,
  buyToken,
  combinedLinks,
  combinedSellToken,
}: Pick<
  LandingExampleProps,
  "signal" | "thresholdUsd" | "buyToken" | "combinedLinks" | "combinedSellToken"
>) {
  const [budget, setBudget] = useState<"25" | "50" | "100" | "250">("50");
  const [sellBps, setSellBps] = useState<"2500" | "5000" | "10000">("2500");
  const [route, setRoute] = useState<Route | null>(null);
  const figure = useRef<HTMLElement>(null);
  const signalControl = useRef<HTMLAnchorElement>(null);
  const conditionControl = useRef<HTMLAnchorElement>(null);
  const buyControl = useRef<HTMLLabelElement>(null);
  const sellControl = useRef<HTMLLabelElement>(null);
  const href = combinedLinks[budget][sellBps];

  useLayoutEffect(() => {
    const root = figure.current;
    const controls = [
      signalControl.current,
      conditionControl.current,
      buyControl.current,
      sellControl.current,
    ];
    if (!root || controls.some((control) => !control)) return;
    let frame = 0;
    let disposed = false;
    function measure() {
      if (disposed || !root) return;
      const bounds = root.getBoundingClientRect();
      const boxes = controls.map((control) => {
        const box = control!.getBoundingClientRect();
        return {
          left: box.left - bounds.left,
          right: box.right - bounds.left,
          top: box.top - bounds.top,
          bottom: box.bottom - bounds.top,
          cx: box.left - bounds.left + box.width / 2,
          cy: box.top - bounds.top + box.height / 2,
        };
      });
      const [s, c, b, e] = boxes;
      const mobile = window.matchMedia("(max-width: 600px)").matches;
      if (mobile) {
        const channel = Math.max(12, b.left - 22);
        const turnY = c.bottom + 18;
        setRoute({
          width: bounds.width,
          height: bounds.height,
          signal: path("M", s.cx, s.bottom, "V", c.top),
          condition: path(
            "M",
            c.cx,
            c.bottom,
            "V",
            turnY,
            "H",
            channel,
            "V",
            b.cy,
          ),
          buy: path("M", channel, b.cy, "H", b.left),
          sell: path(
            "M",
            channel,
            b.cy,
            "V",
            e.cy - 12,
            "Q",
            channel,
            e.cy,
            channel + 12,
            e.cy,
            "H",
            e.left,
          ),
          junction: { x: channel, y: b.cy },
          ports: [
            { x: s.cx, y: s.bottom },
            { x: c.cx, y: c.top },
            { x: c.cx, y: c.bottom },
            { x: b.left, y: b.cy },
            { x: e.left, y: e.cy },
          ],
        });
      } else {
        const junction = {
          x: (b.cx + e.cx) / 2,
          y: c.bottom + (b.top - c.bottom) * 0.5,
        };
        setRoute({
          width: bounds.width,
          height: bounds.height,
          signal: path("M", s.right, s.cy, "H", c.left),
          condition: path(
            "M",
            c.cx,
            c.bottom,
            "V",
            junction.y - 14,
            "H",
            junction.x,
            "V",
            junction.y,
          ),
          buy: path("M", junction.x, junction.y, "H", b.cx, "V", b.top),
          sell: path("M", junction.x, junction.y, "H", e.cx, "V", e.top),
          junction,
          ports: [
            { x: s.right, y: s.cy },
            { x: c.left, y: c.cy },
            { x: c.cx, y: c.bottom },
            { x: b.cx, y: b.top },
            { x: e.cx, y: e.top },
          ],
        });
      }
    }
    function schedule() {
      if (disposed) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    }
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    controls.forEach((control) => observer.observe(control!));
    measure();
    void document.fonts.ready.then(schedule);
    window.addEventListener("resize", schedule);
    return () => {
      disposed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
    };
  }, []);

  return (
    <div className="landing-hero-grid">
      <div className="landing-hero-copy">
        <h1 id="landing-title">
          Set the signal.
          <br />
          Approve the trade.
        </h1>
        <p className="landing-hero-description">
          Visual entry and exit rules for Solana. Connect market conditions to
          the tokens you want to buy or sell.
        </p>
        <div className="landing-hero-actions">
          <a className="landing-cta" href={href}>
            <ArrowRight size={18} aria-hidden="true" />
            Try Demo
          </a>
          <a
            className="landing-cta landing-cta-secondary"
            href="https://app.oskren.space/rules?mode=live"
          >
            <Radio size={18} aria-hidden="true" />
            Build a Live rule
          </a>
        </div>
        <p className="landing-hero-note">
          <Info size={22} aria-hidden="true" />
          Real market data. Simulated Demo trades.
        </p>
        <p className="landing-live-note">
          Live is experimental. You review and approve every real swap.
        </p>
      </div>
      <div className="landing-product-stage">
        <div className="landing-stage-header">
          <span>
            <Radio size={16} aria-hidden="true" /> Rule preview
          </span>
          <span>Illustrative · Not activated</span>
        </div>
        <figure
          ref={figure}
          className="landing-preview"
          aria-label="An illustrative condition connected to independent Buy and Sell actions"
        >
          <figcaption className="sr-only">Illustrative rule</figcaption>
          {route && (
            <svg
              className="landing-routes"
              width={route.width}
              height={route.height}
              viewBox={path(0, 0, route.width, route.height)}
              aria-hidden="true"
            >
              <path className="landing-route route-signal" d={route.signal} />
              <path
                className="landing-route route-condition"
                d={route.condition}
              />
              <path
                key={"buy-" + budget}
                className="landing-route route-buy"
                pathLength={1}
                d={route.buy}
              />
              <path
                key={"sell-" + sellBps}
                className="landing-route route-sell"
                pathLength={1}
                d={route.sell}
              />
              {route.ports.map((point, index) => (
                <circle
                  key={index}
                  className="landing-route-port"
                  cx={point.x}
                  cy={point.y}
                  r={6}
                />
              ))}
              <circle
                className="landing-route-junction"
                cx={route.junction.x}
                cy={route.junction.y}
                r={13}
              />
            </svg>
          )}
          <div className="landing-example-flow">
            <a
              ref={signalControl}
              className="landing-example-control landing-signal"
              href={href}
              aria-label={`Edit ${signal.name} signal in Demo`}
            >
              <span className="landing-node-label">
                <Radio size={14} aria-hidden="true" />
                Signal
              </span>
              <LandingTokenMark token={signal} size={32} />
              <strong>{signal.name}</strong>
              <ChevronRight
                className="landing-control-chevron"
                size={23}
                aria-hidden="true"
              />
            </a>
            <div className="landing-condition-group">
              <a
                ref={conditionControl}
                className="landing-example-control landing-condition"
                href={href}
                aria-label={`Edit ${signal.name} price condition: at or above ${thresholdUsd} US dollars in Demo`}
              >
                <span className="landing-node-label">
                  <ChartNoAxesColumnIncreasing size={14} aria-hidden="true" />
                  Condition
                </span>
                <strong>Price ≥ ${thresholdUsd}</strong>
                <ChevronRight
                  className="landing-control-chevron"
                  size={23}
                  aria-hidden="true"
                />
              </a>
            </div>
            <div className="landing-action-branches">
              <label
                ref={buyControl}
                className="landing-example-control landing-buy"
              >
                <span className="landing-node-label">
                  <ArrowDownLeft size={14} aria-hidden="true" />
                  Buy
                </span>
                <LandingTokenMark token={buyToken} size={32} />
                <span>
                  Buy <strong>{buyToken.symbol}</strong> with
                </span>
                <span className="landing-inline-select">
                  <select
                    aria-label="Example Buy budget in USDC"
                    value={budget}
                    onChange={(event) =>
                      setBudget(event.target.value as typeof budget)
                    }
                  >
                    {(["25", "50", "100", "250"] as const).map((amount) => (
                      <option key={amount} value={amount}>
                        {amount} USDC
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={20} aria-hidden="true" />
                </span>
              </label>
              <label
                ref={sellControl}
                className="landing-example-control landing-sell"
              >
                <span className="landing-node-label">
                  <ArrowUpRight size={14} aria-hidden="true" />
                  Sell
                </span>
                <LandingTokenMark token={combinedSellToken} size={32} />
                <span>Sell</span>
                <span className="landing-inline-select">
                  <select
                    aria-label={`Example percentage of ${combinedSellToken.symbol} to sell`}
                    value={sellBps}
                    onChange={(event) =>
                      setSellBps(event.target.value as typeof sellBps)
                    }
                  >
                    {(["2500", "5000", "10000"] as const).map((amount) => (
                      <option key={amount} value={amount}>
                        {Number(amount) / 100}%
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={20} aria-hidden="true" />
                </span>
                <span>
                  of <strong>{combinedSellToken.symbol}</strong>
                </span>
              </label>
            </div>
          </div>
          <p className="landing-cross-asset-caption">
            Watch one token. Trade another. Each action follows its own
            conditions.
          </p>
          <p className="sr-only" role="status">
            Illustrative rule: when {signal.name} is at or above {thresholdUsd}{" "}
            US dollars, buy {buyToken.symbol} with {budget} USDC and sell{" "}
            {Number(sellBps) / 100}% of {combinedSellToken.symbol}. Actions run
            independently. Try Demo opens these settings without activating
            them.
          </p>
        </figure>
        <div className="landing-stage-footer">
          <span>Change the amounts, then try this rule in Demo.</span>
          <a href={href} aria-label="Open this example rule in Demo">
            <ArrowRight size={18} aria-hidden="true" />
          </a>
        </div>
      </div>
    </div>
  );
}
