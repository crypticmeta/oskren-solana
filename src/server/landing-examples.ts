import { encodeRuleTemplate } from "../client/rule-templates";
import { getAsset } from "../core/registry";
import type {
  LandingExampleProps,
  LandingToken,
} from "../components/landing-rule-example";

const DEMO_RULE_URL = "https://app.oskren.space/rules?mode=demo";

function token(id: string): LandingToken {
  const asset = getAsset(id)!;
  return {
    id: asset.id,
    name: asset.name,
    symbol: asset.symbol,
    imageUrl: asset.imageUrl!,
  };
}

/** Validate example settings on the server; the interactive island only receives strings. */
export function landingExamples(): LandingExampleProps {
  const signal = token("solana");
  const thresholdUsd = "200";
  const base = {
    version: 3 as const,
    signalId: "bitcoin",
    operator: "lte" as const,
    threshold: "95000",
  };
  const entryLinks = Object.fromEntries(
    ["25", "100", "250"].map((budgetUsdc) => [
      budgetUsdc,
      `${DEMO_RULE_URL}#rule=${encodeRuleTemplate({ ...base, direction: "entry", budgetUsdc, sellBps: 5000, basket: { name: "BONK", assetIds: ["bonk"] } })}`,
    ]),
  ) as LandingExampleProps["entryLinks"];
  const exitLinks = Object.fromEntries(
    ([2500, 5000, 10000] as const).map((sellBps) => [
      String(sellBps),
      `${DEMO_RULE_URL}#rule=${encodeRuleTemplate({ ...base, direction: "exit", sellBps, basket: { name: "Speculative", assetIds: ["jupiter-exchange-solana", "bonk", "dogwifcoin"] } })}`,
    ]),
  ) as LandingExampleProps["exitLinks"];
  const combinedLinks = Object.fromEntries(
    ["25", "50", "100", "250"].map((budgetUsdc) => [
      budgetUsdc,
      Object.fromEntries(
        ([2500, 5000, 10000] as const).map((sellBps) => [
          String(sellBps),
          `${DEMO_RULE_URL}#rule=${encodeRuleTemplate({
            ...base,
            version: 4,
            signalId: signal.id,
            operator: "gte",
            threshold: thresholdUsd,
            direction: "both",
            budgetUsdc,
            sellBps,
            basket: { name: "BONK", assetIds: ["bonk"] },
            entryBasket: { name: "JUP", assetIds: ["jupiter-exchange-solana"] },
          })}`,
        ]),
      ),
    ]),
  ) as LandingExampleProps["combinedLinks"];
  return {
    combinedLinks,
    combinedSellToken: token("bonk"),
    signal,
    thresholdUsd,
    buyToken: token("jupiter-exchange-solana"),
    exitTokens: [
      token("jupiter-exchange-solana"),
      token("bonk"),
      token("dogwifcoin"),
    ],
    entryLinks,
    exitLinks,
  };
}
