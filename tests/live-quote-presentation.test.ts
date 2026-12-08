import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { createReplayState, type ExitRun } from "../src/core";

const fixture = vi.hoisted(() => ({ values: [] as unknown[], index: 0 }));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = fixture.index++;
      const value =
        index < fixture.values.length
          ? fixture.values[index]
          : typeof initial === "function"
            ? initial()
            : initial;
      return [value, vi.fn()];
    },
  };
});
import { LiveExecution } from "../src/components/live-execution";
beforeEach(() => {
  fixture.index = 0;
});
function renderQuote(expired: boolean, unresolved = false) {
  const state = createReplayState("quote-presentation");
  const now = Date.now();
  const provider = {
    name: "Phantom",
    wallet: { accounts: [{ address: "verified-account" }] },
  };
  fixture.values = [
    [provider],
    "Phantom",
    false,
    {
      itemId: "item",
      value: {
        walletAddress: "verified-account",
        inputAmount: "1000000",
        outAmount: "1000000",
        minOutAmount: "990000",
        slippageBps: 50,
        priceImpactPct: "0.01",
        feeBps: 0,
        signatureFeeLamports: 5000,
        priorityFeeLamports: 0,
        rentFeeLamports: 0,
        expiresAt: new Date(now + (expired ? -1000 : 60000)).toISOString(),
        inputMint: "input-address",
        outputMint: "output-address",
      },
    },
    "",
    "",
    "",
    now,
  ];
  const run = {
    id: "run",
    direction: "entry",
    items: [
      {
        id: "item",
        assetId: "bonk",
        direction: "entry",
        quantityAtomic: "1000000",
        status: "awaiting_approval",
      },
      ...(unresolved
        ? [
            {
              id: "other",
              assetId: "bonk",
              direction: "exit",
              quantityAtomic: "1000000",
              status: "outcome_unknown",
            },
          ]
        : []),
    ],
  } as ExitRun;
  return renderToStaticMarkup(
    createElement(LiveExecution, { state, run, refresh: async () => {} }),
  );
}
it("offers an explicit fresh quote instead of an expired approval while retaining trade terms", () => {
  const html = renderQuote(true);
  expect(html).toContain("Request new quote");
  expect(html).not.toContain("Approve real swap in wallet");
  for (const label of [
    "Minimum received",
    "Slippage limit",
    "Price impact",
    "Swap fee",
    "Quoted fees &amp; rent",
    "Verify token addresses",
    "input-address",
    "output-address",
    "verified-account",
  ])
    expect(html).toContain(label);
});
it("keeps fresh approval explicit and presents the unique matching provider with Change", () => {
  const html = renderQuote(false);
  expect(html).toContain("Approve real swap in wallet");
  expect(html).toContain("Change wallet");
  expect(html).not.toContain("<select");
});
it("blocks requesting a replacement while another chain outcome is unresolved", () => {
  const html = renderQuote(true, true);
  expect(html).toMatch(
    /<button type="button" disabled="">[^]*?Request new quote/,
  );
});
