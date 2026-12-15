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

const APP_URL = "https://app.oskren.space/rules";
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
    title: "Connect your wallet",
    icon: Wallet,
    answer:
      "Use your Solana wallet to choose a trading allocation. Connecting alone gives no spending permission.",
  },
  {
    title: "Set your rule",
    icon: Workflow,
    answer:
      "Connect signals and conditions to Buy and Sell actions. Combine conditions with AND, OR or NOT.",
  },
  {
    title: "Activate and step away",
    icon: Network,
    answer:
      "Approve your allocation and a small refundable SOL execution reserve. Oskren monitors conditions and executes matching trades while you’re away.",
  },
];
const questions = [
  {
    question: "Can a rule trade without me?",
    answer:
      "Yes. Once funding is confirmed, the worker monitors conditions and executes within your plan’s limits, even with the app closed. The visual and form editors use the same execution engine.",
  },
  {
    question: "What does execution cost?",
    answer:
      "Activation includes a small SOL reserve for automated transactions. Actual network fees, including landed failed attempts, come from that reserve. Unused SOL is refundable after the plan ends and pending transactions settle.",
  },
  {
    question: "Which tokens can I trade?",
    answer:
      "Start with JUP, BONK or WIF, or search supported Solana tokens. Buy uses USDC; Sell receives USDC. In the visual editor, a Buy budget is split equally across its selected tokens.",
  },
  {
    question: "Who holds my funds?",
    answer:
      "Your trading allocation is in an owner-controlled strategy vault. Oskren holds the separate SOL execution reserve to pay transaction fees. You can stop trading, recover vault assets and request unused execution SOL back.",
  },
  {
    question: "Can I share a rule?",
    answer:
      "Copy the settings or download a PNG. Shared links open an unactivated draft; funding always requires your wallet approval.",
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
          <a href="#activation">Activation</a>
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
            <p>Connect a market signal to the action you want.</p>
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
          id="activation"
          aria-labelledby="landing-modes-title"
        >
          <div>
            <h2 id="landing-modes-title">Fund once. Let your rule run.</h2>
            <p className="landing-section-intro">
              Your rule keeps running while you’re away.
            </p>
            <a className="landing-text-link" href={APP_URL}>
              Build a rule
              <ArrowRight size={21} aria-hidden="true" />
            </a>
          </div>
          <div className="landing-demo-explanation">
            <p>
              Choose what to trade, set its conditions, then review the full
              allocation and execution reserve before signing.
            </p>
            <p>
              Each action follows its own conditions. Buy uses existing USDC.
              Execution costs are charged against your plan’s prepaid SOL
              reserve.
            </p>
            <small>
              Unused execution SOL is refundable. Routing, slippage and network
              conditions can affect whether a trade fills.
            </small>
          </div>
        </section>
        <section
          className="landing-container landing-questions landing-section"
          id="questions"
          aria-labelledby="landing-questions-title"
        >
          <div className="landing-section-heading">
            <h2 id="landing-questions-title">Common questions.</h2>
            <p>Trading permissions, execution costs and fund recovery.</p>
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
          <a className="landing-cta" href={APP_URL}>
            Build your rule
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
