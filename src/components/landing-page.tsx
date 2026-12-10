import {
  ArrowRight,
  ChevronDown,
  ExternalLink,
  Network,
  Wallet,
  Workflow,
} from "lucide-react";
import { ThemeToggle } from "./theme-toggle";
import { LandingRuleExample } from "./landing-rule-example";
import { landingExamples } from "@/server/landing-examples";
import "./landing-page.css";

const DEMO_URL = "https://app.oskren.space/rules?mode=demo";
function Brand() {
  return (
    <span className="landing-brand">
      <img
        src="/brand/oskren/oskren-logo-transparent-256.png"
        width="48"
        height="48"
        alt=""
      />
      <span>Oskren</span>
    </span>
  );
}
const workflow = [
  {
    title: "Choose Demo or Live",
    icon: Wallet,
    answer:
      "Try Demo with sample holdings, no wallet needed. For Live, connect a Solana wallet to use its supported holdings and approve real swaps.",
  },
  {
    title: "Set your rule",
    icon: Workflow,
    answer:
      "Connect signals and conditions to Buy and Sell actions. Combine conditions with AND, OR or NOT.",
  },
  {
    title: "Review each swap",
    icon: Network,
    answer:
      "Each action follows its connected conditions. When it triggers, review a fresh quote and approve each swap. A trigger does not guarantee a fill.",
  },
];
const questions = [
  {
    question: "Can a Live rule trade without me?",
    answer:
      "No. A trigger prepares the trade. You review a fresh quote and approve every real swap.",
  },
  {
    question: "What does Live beta mean?",
    answer:
      "A complete funded user-wallet trade has not yet been verified. Use Demo to explore the flow before moving funds.",
  },
  {
    question: "Which tokens can I trade?",
    answer:
      "Buy JUP, BONK or WIF with USDC, or sell them for USDC. Each Buy action splits its budget equally across its tokens. Supported balance snapshots also include SOL and USDC.",
  },
  {
    question: "Can I practice without a wallet?",
    answer:
      "Yes. Demo uses live CoinGecko prices with sample or connected-wallet holdings and simulated trades. Estimates exclude fees, slippage, liquidity, routing, price impact and network costs.",
  },
  {
    question: "Can I share a rule?",
    answer:
      "Copy the settings or download a PNG. Links open in Demo for review; sharing never activates the rule.",
  },
];
export function LandingPage() {
  const { signal, thresholdUsd, buyToken, combinedLinks, combinedSellToken } =
    landingExamples();
  return (
    <div className="landing-page">
      <a className="landing-skip" href="#landing-main">
        Skip to content
      </a>
      <header className="landing-header landing-container">
        <a className="landing-home" href="/" aria-label="Oskren home">
          <Brand />
        </a>
        <nav className="landing-nav" aria-label="Main navigation">
          <a href="#how-it-works">How it works</a>
          <a href="#live-and-demo">Demo</a>
          <a href="#questions">Questions</a>
        </nav>
        <div className="landing-header-actions">
          <ThemeToggle defaultTheme="light" />
          <a
            className="landing-cta landing-header-cta"
            href="https://app.oskren.space/"
          >
            Open app
            <ExternalLink size={23} aria-hidden="true" />
          </a>
        </div>
      </header>
      <main id="landing-main">
        <section
          className="landing-hero landing-container"
          aria-labelledby="landing-title"
        >
          <LandingRuleExample
            signal={signal}
            thresholdUsd={thresholdUsd}
            buyToken={buyToken}
            combinedLinks={combinedLinks}
            combinedSellToken={combinedSellToken}
          />
        </section>
        <section
          className="landing-container landing-workflow landing-section"
          id="how-it-works"
          aria-labelledby="landing-workflow-title"
        >
          <div className="landing-section-heading">
            <h2 id="landing-workflow-title">From signal to swap.</h2>
            <p>A rule you can follow. A trade you control.</p>
          </div>
          <div className="landing-workflow-steps">
            {workflow.map(({ title, icon: Icon, answer }, index) => (
              <details key={title} name="landing-workflow" open={index === 0}>
                <summary>
                  <Icon
                    className="landing-workflow-icon"
                    size={33}
                    aria-hidden="true"
                  />
                  <span className="landing-step-number">{index + 1}</span>
                  <span>{title}</span>
                  <ChevronDown
                    className="landing-disclosure-chevron"
                    size={21}
                    aria-hidden="true"
                  />
                </summary>
                <div className="landing-disclosure-content">
                  <p>{answer}</p>
                </div>
              </details>
            ))}
          </div>
        </section>
        <section
          className="landing-container landing-demo-section landing-section"
          id="live-and-demo"
          aria-labelledby="landing-modes-title"
        >
          <div>
            <h2 id="landing-modes-title">Start with a simulation.</h2>
            <p className="landing-section-intro">
              Live prices. Simulated trades.
            </p>
            <a className="landing-text-link" href={DEMO_URL}>
              Open Demo
              <ArrowRight size={21} aria-hidden="true" />
            </a>
          </div>
          <div className="landing-demo-explanation">
            <p>
              Start with sample holdings or a connected-wallet snapshot. Watch
              your rules use real market observations, with simulated outcomes.
            </p>
            <p>
              Each action follows its own conditions. Buy uses existing USDC,
              not Sell proceeds.
            </p>
            <small>
              Demo estimates exclude fees, slippage, routing, liquidity, price
              impact and network costs.
            </small>
          </div>
        </section>
        <section
          className="landing-container landing-questions landing-section"
          id="questions"
          aria-labelledby="landing-questions-title"
        >
          <div className="landing-section-heading">
            <h2 id="landing-questions-title">Before you build.</h2>
            <p>Clear limits. Explicit approval.</p>
          </div>
          <div className="landing-faq-list">
            {questions.map(({ question, answer }) => (
              <details key={question}>
                <summary>
                  <span>{question}</span>
                  <ChevronDown
                    className="landing-disclosure-chevron"
                    size={21}
                    aria-hidden="true"
                  />
                </summary>
                <div className="landing-disclosure-content">
                  <p>{answer}</p>
                </div>
              </details>
            ))}
          </div>
        </section>
        <section
          className="landing-container landing-final-cta landing-section"
          aria-labelledby="landing-final-title"
        >
          <h2 id="landing-final-title">Build your next rule.</h2>
          <a className="landing-cta" href={DEMO_URL}>
            Try Demo
            <ArrowRight size={23} aria-hidden="true" />
          </a>
        </section>
      </main>
      <footer className="landing-container landing-footer">
        <a href="/" aria-label="Oskren home">
          <Brand />
        </a>
        <a
          className="landing-data-credit"
          href="https://www.coingecko.com/en/api"
        >
          Market data by CoinGecko
        </a>
        <a className="landing-social-link" href="https://x.com/oskrendotspace">
          @oskrendotspace
          <ExternalLink size={17} aria-hidden="true" />
        </a>
      </footer>
    </div>
  );
}
