import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDemoState } from "../src/core";
import { INTRO_EXAMPLE } from "../src/core/intro-example";
import { decodeRuleTemplate } from "../src/client/rule-templates";
import { PortfolioWelcome } from "../src/components/portfolio-welcome";

function renderWelcome(
  executionMode: "paper" | "wallet",
  state = createDemoState("welcome-ui"),
) {
  return renderToStaticMarkup(
    createElement(PortfolioWelcome, {
      state,
      executionMode,
      connect: () => {},
      busy: false,
    }),
  );
}

function ruleLinks(html: string) {
  return [...html.matchAll(/href="([^"]+)"/g)]
    .map((match) => new URL(match[1], "https://app.oskren.space"))
    .filter((url) => url.pathname === "/rules");
}

describe("Portfolio introductory rule", () => {
  it("offers the canonical sample rule before wallet connection in Demo", () => {
    const html = renderWelcome("paper");
    expect(html).toContain("No wallet needed.");
    expect(html.indexOf("Try sample rule")).toBeLessThan(
      html.indexOf("Connect your wallet"),
    );
    expect(html).toContain('<button class="secondary"');
    expect(html).toContain("Illustrative trigger price");
    expect(html).toContain("Independent actions");
    expect(html).toContain("Buy JUP with 50 USDC");
    expect(html).toContain("Sell 25% of BONK");
    expect(html).toContain("At or above $200.00");

    const links = ruleLinks(html);
    expect(links).toHaveLength(2);
    for (const url of links) {
      expect(url.searchParams.get("mode")).toBe("demo");
      const template = decodeRuleTemplate(
        new URLSearchParams(url.hash.slice(1)).get("rule"),
      );
      expect(template).toEqual(INTRO_EXAMPLE);
      expect(template).not.toHaveProperty("activate");
      expect(template).not.toHaveProperty("walletAddress");
    }
  });

  it("keeps wallet connection primary in Live and opens reviewable settings", () => {
    const html = renderWelcome("wallet");
    expect(html).not.toContain("Try sample rule");
    expect(html).toContain("Connect your wallet");
    expect(html).toContain("approve real swaps");
    expect(html).not.toContain('<button class="secondary"');
    const links = ruleLinks(html);
    expect(links).toHaveLength(1);
    expect(links[0].searchParams.get("mode")).toBe("live");
    expect(
      decodeRuleTemplate(
        new URLSearchParams(links[0].hash.slice(1)).get("rule"),
      ),
    ).toEqual(INTRO_EXAMPLE);
  });

  it("keeps sample settings available when live prices are unavailable", () => {
    const state = createDemoState("welcome-no-prices");
    state.market.error = "Market data unavailable";
    const html = renderWelcome("paper", state);
    expect(html).toContain("Price unavailable");
    expect(html).not.toContain("Live CoinGecko price");
    expect(html).toContain("Illustrative trigger price");
    for (const url of ruleLinks(html))
      expect(
        decodeRuleTemplate(new URLSearchParams(url.hash.slice(1)).get("rule")),
      ).toEqual(INTRO_EXAMPLE);
  });
});
