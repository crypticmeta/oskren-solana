import { ArrowRight, ChevronDown, ExternalLink } from "lucide-react";
import { ThemeToggle } from "./theme-toggle";
import { LandingRuleExample } from "./landing-rule-example";
import { landingExamples } from "@/server/landing-examples";
import "./landing-page.css";

const LIVE_URL = "https://app.oskren.space/rules?mode=live";
const DEMO_URL = "https://app.oskren.space/rules?mode=demo";

function Brand() {
  return (
    <span className="landing-brand">
      <span className="landing-brand-mark">
        <img
          src="/brand/oskren/oskren-logo-transparent-256.png"
          width="40"
          height="40"
          alt=""
        />
      </span>
      <span>Oskren</span>
    </span>
  );
}

const workflow = [
  {
    title: "Connect your wallet",
    answer: "Connect a Solana wallet to use its supported holdings.",
  },
  {
    title: "Set your rule",
    answer:
      "Connect signals and conditions to Buy and Sell actions. Combine conditions with AND, OR or NOT.",
  },
  {
    title: "Review each swap",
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
  const examples = landingExamples();
  return (
    <div className="landing-page">
      <a className="landing-skip" href="#landing-main">
        Skip to content
      </a>
      <header className="landing-header">
        <div className="landing-container landing-header-inner">
          <a href="/" aria-label="Oskren home">
            <Brand />
          </a>
          <nav className="landing-nav" aria-label="Main navigation">
            <a href="#how-it-works">How it works</a>
            <a href="#live-and-demo">Demo</a>
            <a href="#questions">Questions</a>
          </nav>
          <div className="landing-header-actions">
            <ThemeToggle />
            <a className="landing-cta landing-header-cta" href={LIVE_URL}>
              Build a Live rule
            </a>
          </div>
        </div>
      </header>
      <main id="landing-main">
        <section
          className="landing-hero landing-container"
          aria-labelledby="landing-title"
        >
          <div className="landing-hero-copy">
            <h1 id="landing-title">
              <span>Set the signal.</span>
              <span>Approve the trade.</span>
            </h1>
            <p>
              Connect price signals, conditions and Buy or Sell actions on a
              visual canvas for Solana.
            </p>
            <div className="landing-hero-actions">
              <a className="landing-cta" href={LIVE_URL}>
                Build a Live rule <ArrowRight size={22} aria-hidden="true" />
              </a>
              <a className="landing-demo-link" href={DEMO_URL}>
                Try the demo
              </a>
            </div>
            <p className="landing-hero-note">
              Live beta · Every swap needs your approval.
            </p>
          </div>
          <LandingRuleExample {...examples} />
        </section>
        <section
          className="landing-container landing-workflow landing-section"
          id="how-it-works"
          aria-labelledby="landing-workflow-title"
        >
          <h2 id="landing-workflow-title">From signal to swap.</h2>
          <div className="landing-workflow-content">
            <div className="landing-workflow-accordion">
              {workflow.map((item, index) => (
                <details
                  name="live-workflow"
                  key={item.title}
                  open={index === 1}
                >
                  <summary>
                    <span className="landing-step-number">{index + 1}</span>
                    <span>{item.title}</span>
                    <ChevronDown aria-hidden="true" />
                  </summary>
                  <div className="landing-disclosure-content">
                    <p>{item.answer}</p>
                  </div>
                </details>
              ))}
            </div>
          </div>
        </section>
        <section
          className="landing-container landing-live-demo landing-section"
          id="live-and-demo"
          aria-labelledby="landing-modes-title"
        >
          <div className="landing-demo-band">
            <h2 id="landing-modes-title">Try it in Demo.</h2>
            <p>Live prices. Simulated trades.</p>
            <a className="landing-demo-link" href={DEMO_URL}>
              Try Demo <ArrowRight size={18} aria-hidden="true" />
            </a>
          </div>
        </section>
        <section
          className="landing-container landing-questions landing-section"
          id="questions"
          aria-labelledby="landing-questions-title"
        >
          <h2 id="landing-questions-title">A few things to know.</h2>
          <div className="landing-faq-list">
            {questions.map((item) => (
              <details key={item.question}>
                <summary>
                  <span>{item.question}</span>
                  <ChevronDown aria-hidden="true" />
                </summary>
                <div className="landing-disclosure-content">
                  <p>{item.answer}</p>
                </div>
              </details>
            ))}
          </div>
        </section>
        <section
          className="landing-final-cta"
          aria-labelledby="landing-final-title"
        >
          <div className="landing-container landing-final-inner">
            <h2 id="landing-final-title">Ready to build your next rule?</h2>
            <a className="landing-cta" href={LIVE_URL}>
              Build a Live rule <ArrowRight size={22} aria-hidden="true" />
            </a>
          </div>
        </section>
      </main>
      <footer className="landing-container landing-footer">
        <a href="/" aria-label="Oskren home">
          <Brand />
        </a>
        <a className="landing-social-link" href="https://x.com/oskrendotspace">
          @oskrendotspace <ExternalLink size={18} aria-hidden="true" />
        </a>
      </footer>
    </div>
  );
}
