import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FlowBlockList } from "../src/components/visual-rule-canvas";
import { templateToFlowGraph } from "../src/client/flow-templates";
import { INTRO_EXAMPLE } from "../src/core/intro-example";

const summaries = {
  signal: { title: "Signal", value: "Solana", symbol: "SOL" },
  condition: { title: "Price condition", value: "SOL ≥ $200.00" },
  buy: { title: "Buy", value: "JUP", detail: "50 USDC" },
  sell: { title: "Sell", value: "25% of BONK", detail: "Receive USDC" },
};

describe("readable graph editing", () => {
  it("presents inputs before their dependent blocks and keeps parallel action connections explicit", () => {
    const flow = templateToFlowGraph(INTRO_EXAMPLE);
    flow.nodes.reverse();
    const before = structuredClone(flow);
    const html = renderToStaticMarkup(
      createElement(FlowBlockList, {
        flow,
        summaries,
        selected: null,
        onEdit: () => {},
      }),
    );
    expect(html.indexOf('aria-label="Edit Signal: Solana"')).toBeLessThan(
      html.indexOf('aria-label="Edit Price condition: SOL ≥ $200.00"'),
    );
    expect(html.match(/From: SOL ≥ \$200\.00/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Edit Buy: JUP"');
    expect(html).toContain('aria-label="Edit Sell: 25% of BONK"');
    expect(flow).toEqual(before);
  });

  it("keeps block settings readable but prevents edits during a pending save", () => {
    const html = renderToStaticMarkup(
      createElement(FlowBlockList, {
        flow: templateToFlowGraph(INTRO_EXAMPLE),
        summaries,
        selected: null,
        onEdit: () => {},
        readOnly: true,
      }),
    );
    expect(html.match(/disabled=""/g)).toHaveLength(4);
    expect(html).toContain("50 USDC");
    expect(html).toContain("Receive USDC");
  });
});
