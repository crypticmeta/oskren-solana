import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import type { RuleTemplate } from "../client/rule-templates";
import { ASSETS, getAsset, mintFromAssetId } from "../core/registry";
import type { Asset } from "../core/types";
import { type FlowGraph } from "../core/flow";

const WIDTH = 1200;
const HEIGHT = 630;
let logo: Promise<string> | undefined;
function brandImage() {
  return (logo ??= readFile(
    join(process.cwd(), "public/brand/oskren/oskren-logo-transparent-256.png"),
  ).then((bytes) => `data:image/png;base64,${bytes.toString("base64")}`));
}
const images = new Map<
  string,
  { until: number; value: Promise<string | null> }
>();

function cardAsset(id: string, catalog: readonly Asset[]) {
  const asset = getAsset(id, catalog);
  const mint = mintFromAssetId(id);
  const fallback = mint ? `${mint.slice(0, 5)}…${mint.slice(-5)}` : "Token";
  return (
    asset || {
      id,
      symbol: fallback,
      name: `Token ${fallback}`,
      imageUrl: undefined,
    }
  );
}

/** Prices remain exact decimal strings; no two-decimal valuation rounding. */
export function ruleCardDetails(
  template: RuleTemplate,
  catalog: readonly Asset[] = ASSETS,
) {
  const signal = cardAsset(template.signalId, catalog);
  const targets = template.basket.assetIds.map((id) => cardAsset(id, catalog));
  const entry = template.direction === "entry";
  const both = template.direction === "both";
  const buyTargets = (
    both ? template.entryBasket!.assetIds : template.basket.assetIds
  ).map((id) => cardAsset(id, catalog));
  const actions = [
    ...(entry || both
      ? [
          {
            kind: "entry" as const,
            action: `Buy with ${template.budgetUsdc} USDC`,
            targets: buyTargets.map(({ id, symbol }) => ({ id, symbol })),
            targetLabel: buyTargets.map(({ symbol }) => symbol).join(" + "),
          },
        ]
      : []),
    ...(!entry
      ? [
          {
            kind: "exit" as const,
            action: `Sell ${template.sellBps / 100}%`,
            targets: targets.map(({ id, symbol }) => ({ id, symbol })),
            targetLabel: targets.map(({ symbol }) => symbol).join(" + "),
          },
        ]
      : []),
  ];
  return {
    direction: both ? "Buy + Sell" : entry ? "Buy" : "Sell",
    actions,
    signal: { id: signal.id, name: signal.name, symbol: signal.symbol },
    condition: template.operator === "lte" ? "At or below" : "At or above",
    threshold: `$${template.threshold}`,
    action: entry
      ? `Buy with ${template.budgetUsdc} USDC`
      : `Sell ${template.sellBps / 100}%`,
    targets: targets.map(({ id, symbol }) => ({ id, symbol })),
    targetLabel: targets.map(({ symbol }) => symbol).join(" + "),
    destination: entry
      ? targets.length > 1
        ? `USDC split equally across ${targets.length} tokens`
        : "Spend USDC to buy this token"
      : "Receive USDC",
  };
}

async function tokenImage(
  assetId: string,
  catalog: readonly Asset[],
): Promise<string | null> {
  const asset = getAsset(assetId, catalog);
  if (!asset?.imageUrl) return null;
  const previous = images.get(assetId + ":" + asset.imageUrl);
  if (previous && previous.until > Date.now()) return previous.value;
  const value = (async () => {
    try {
      const url = new URL(asset.imageUrl!);
      if (
        url.protocol !== "https:" ||
        ![
          "coin-images.coingecko.com",
          "assets.coingecko.com",
          "assets.geckoterminal.com",
        ].includes(url.hostname) ||
        url.username ||
        url.password ||
        url.port
      )
        return null;
      const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(2500),
        cache: "no-store",
      });
      const type = response.headers.get("content-type")?.split(";")[0];
      if (
        !response.ok ||
        !type ||
        !["image/png", "image/jpeg", "image/webp"].includes(type)
      )
        return null;
      if (Number(response.headers.get("content-length") || 0) > 262144)
        return null;
      const reader = response.body?.getReader();
      if (!reader) return null;
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 262144) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
      return `data:${type};base64,${Buffer.concat(chunks).toString("base64")}`;
    } catch {
      return null;
    }
  })();
  if (images.size >= 500) images.clear();
  images.set(assetId + ":" + asset.imageUrl, {
    until: Date.now() + 60000,
    value,
  });
  return value;
}

export async function renderRuleCard(
  template: RuleTemplate,
  catalog: readonly Asset[] = ASSETS,
) {
  if (template.version === 5 && template.flow)
    return renderFlowRuleCard(template.flow, catalog);
  const card = ruleCardDetails(template, catalog);
  const ids = [
    ...new Set([
      card.signal.id,
      ...card.actions.flatMap((action) => action.targets.map((t) => t.id)),
    ]),
  ];
  const pictures = new Map(
    await Promise.all(
      ids.map(async (id) => [id, await tokenImage(id, catalog)] as const),
    ),
  );
  const brand = await brandImage();
  const label = {
    fontSize: 15,
    letterSpacing: 2,
    marginBottom: 23,
    color: "#43513c",
  };
  const panel = {
    display: "flex",
    flexDirection: "column" as const,
    width: 340,
    height: 283,
    borderRadius: 19,
    padding: 25,
    border: "1px solid #aeb6a4",
  };
  function mark(id: string, symbol: string, size: number) {
    const image = pictures.get(id);
    return image ? (
      <img
        key={id}
        src={image}
        width={size}
        height={size}
        style={{ borderRadius: size / 2 }}
      />
    ) : (
      <span
        key={id}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: size,
          height: size,
          borderRadius: size / 2,
          background: "#d1dbc0",
          color: "#24351e",
          fontSize: size / 2,
        }}
      >
        {symbol[0]}
      </span>
    );
  }
  const response = new ImageResponse(
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: WIDTH,
        height: HEIGHT,
        padding: "36px 48px",
        background: "#f5f5e9",
        color: "#273824",
        fontFamily: "sans-serif",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <img src={brand} width={49} height={49} />
          <span style={{ fontSize: 33, fontWeight: 700 }}>Oskren</span>
        </div>
        <span
          style={{
            fontSize: 16,
            border: "1px solid #859378",
            borderRadius: 24,
            padding: "10px 18px",
          }}
        >
          {card.direction.toUpperCase()} RULE
        </span>
      </div>
      <div
        style={{
          display: "flex",
          fontSize: 39,
          fontWeight: 700,
          marginTop: 25,
          marginBottom: 27,
        }}
      >
        A signal. A condition. Your next move.
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div
          style={{ ...panel, background: "#e1eaf1", borderColor: "#a1b5c5" }}
        >
          <span style={label}>SIGNAL</span>
          <div style={{ display: "flex", alignItems: "center", gap: 15 }}>
            {mark(card.signal.id, card.signal.symbol, 55)}
            <span style={{ fontSize: 31, fontWeight: 700 }}>
              {card.signal.name}
            </span>
          </div>
          <span style={{ fontSize: 22, marginTop: 13 }}>
            {card.signal.symbol}
          </span>
          <span style={{ fontSize: 16, marginTop: "auto", color: "#4d6170" }}>
            Watch this market price
          </span>
        </div>
        <span style={{ fontSize: 25 }}>→</span>
        <div
          style={{ ...panel, background: "#f0e8cc", borderColor: "#b8a56d" }}
        >
          <span style={label}>WHEN</span>
          <span style={{ fontSize: 25 }}>{card.signal.symbol} is</span>
          <span style={{ fontSize: 26, marginTop: 7 }}>
            {card.condition.toLowerCase()}
          </span>
          <span
            style={{
              fontWeight: 700,
              fontSize:
                card.threshold.length > 40
                  ? 16
                  : card.threshold.length > 21
                    ? 23
                    : 34,
              marginTop: 13,
              wordBreak: "break-all",
              lineHeight: 1.25,
            }}
          >
            {card.threshold}
          </span>
          <span style={{ fontSize: 16, marginTop: "auto", color: "#6d603b" }}>
            Price in USD
          </span>
        </div>
        <span style={{ fontSize: 25 }}>→</span>
        <div style={{ ...panel, background: "#f7f7ee", padding: 15, gap: 10 }}>
          {card.actions.map((action) => (
            <div
              key={action.kind}
              style={{
                display: "flex",
                flexDirection: "column",
                flexGrow: 1,
                flexBasis: 0,
                minHeight: 0,
                padding: card.actions.length > 1 ? 13 : 10,
                borderRadius: 12,
                background: action.kind === "entry" ? "#dcebdc" : "#fee2e2",
                border: `1px solid ${action.kind === "entry" ? "#91b19a" : "#dc8b8b"}`,
                color: action.kind === "entry" ? "#204c32" : "#991b1b",
              }}
            >
              <span style={{ fontSize: 13, letterSpacing: 1, marginBottom: 7 }}>
                {action.kind === "entry" ? "BUY" : "SELL"}
              </span>
              <span
                style={{
                  fontSize:
                    card.actions.length > 1
                      ? 20
                      : action.action.length > 24
                        ? 21
                        : 26,
                  fontWeight: 700,
                  lineHeight: 1.2,
                }}
              >
                {action.action}
              </span>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 7,
                  marginTop: 10,
                }}
              >
                {action.targets.map((t) =>
                  mark(t.id, t.symbol, card.actions.length > 1 ? 18 : 33),
                )}
                <span style={{ fontSize: card.actions.length > 1 ? 13 : 17 }}>
                  {action.targetLabel}
                </span>
              </div>
              {card.actions.length === 1 && (
                <span style={{ fontSize: 15, marginTop: "auto" }}>
                  {card.destination}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginTop: 28,
          borderTop: "1px solid #c8cfbb",
          paddingTop: 19,
        }}
      >
        <span style={{ fontSize: 18, fontWeight: 700 }}>app.oskren.space</span>
        <span style={{ fontSize: 17 }}>
          Shared settings · Not an active plan
        </span>
      </div>
      <span style={{ fontSize: 15, marginTop: 10, color: "#65705e" }}>
        Review the rule and choose your own holdings before activating.
      </span>
    </div>,
    {
      width: WIDTH,
      height: HEIGHT,
      headers: {
        "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="oskren-rule.png"',
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
  // Consume the render here so a renderer failure produces a safe JSON response.
  const bytes = await response.arrayBuffer();
  return new Response(bytes, { headers: response.headers });
}

export function flowCardDetails(
  flow: FlowGraph,
  catalog: readonly Asset[] = ASSETS,
) {
  const nodes = new Map(flow.nodes.map((node) => [node.id, node]));
  const memo = new Map<string, string>();
  const bound = (value: string, limit: number) =>
    value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
  function expression(id: string): string {
    if (memo.has(id)) return memo.get(id)!;
    const node = nodes.get(id)!;
    const parents = flow.edges
      .filter((edge) => edge.target === id)
      .map((edge) => edge.source);
    let text: string;
    if (node.type === "signal") text = cardAsset(node.assetId, catalog).symbol;
    else if (node.type === "condition")
      text = `${expression(parents[0])} ${node.operator === "lte" ? "≤" : "≥"} $${node.threshold}`;
    else if (node.type === "not") text = `NOT (${expression(parents[0])})`;
    else
      text = `(${parents.map(expression).join(node.type === "and" ? " AND " : " OR ")})`;
    const result = bound(text, 150);
    memo.set(id, result);
    return result;
  }
  const actions = flow.nodes.filter(
    (node) => node.type === "buy" || node.type === "sell",
  );
  return {
    summary: bound(
      actions
        .slice(0, 3)
        .map(
          (node) =>
            `${expression(flow.edges.find((edge) => edge.target === node.id)!.source)} → ${node.type === "buy" ? "Buy" : "Sell"}`,
        )
        .join("; "),
      240,
    ),
    conditionCount: flow.nodes.filter((node) => node.type === "condition")
      .length,
    actionCount: actions.length,
    actions: actions.slice(0, 3).map((node) => ({
      id: node.id,
      kind: node.type,
      label:
        node.type === "buy"
          ? `Buy with ${node.budgetUsdc} USDC`
          : `Sell ${node.sellBps / 100}%`,
      targets: node.assetIds.map((id) => ({
        id,
        symbol: cardAsset(id, catalog).symbol,
      })),
    })),
    omittedActions: Math.max(0, actions.length - 3),
  };
}

async function renderFlowRuleCard(flow: FlowGraph, catalog: readonly Asset[]) {
  const card = flowCardDetails(flow, catalog);
  const brand = await brandImage();
  const pictures = new Map(
    await Promise.all(
      [
        ...new Set(
          card.actions.flatMap((action) =>
            action.targets.map((target) => target.id),
          ),
        ),
      ].map(async (id) => [id, await tokenImage(id, catalog)] as const),
    ),
  );
  const response = new ImageResponse(
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: WIDTH,
        height: HEIGHT,
        background: "#edf0e5",
        color: "#24351e",
        padding: 48,
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <img src={brand} width={48} height={48} />
        <span style={{ fontSize: 32, fontWeight: 700 }}>Oskren</span>
        <span style={{ marginLeft: "auto", fontSize: 18 }}>
          Shared rule · Settings only
        </span>
      </div>
      <div
        style={{
          display: "flex",
          marginTop: 30,
          fontSize: 18,
          color: "#526148",
        }}
      >
        {card.conditionCount}{" "}
        {card.conditionCount === 1 ? "condition" : "conditions"} ·{" "}
        {card.actionCount} {card.actionCount === 1 ? "action" : "actions"}
      </div>
      <div
        style={{
          display: "flex",
          fontSize: 29,
          lineHeight: 1.3,
          marginTop: 12,
          height: 120,
        }}
      >
        {card.summary}
      </div>
      <div style={{ display: "flex", gap: 14, marginTop: 20 }}>
        {card.actions.map((action) => (
          <div
            key={action.id}
            style={{
              display: "flex",
              flexDirection: "column",
              flex: 1,
              borderRadius: 16,
              border: `1px solid ${action.kind === "buy" ? "#8ca77b" : "#c79b95"}`,
              background: action.kind === "buy" ? "#dfe9d5" : "#f1dfdb",
              padding: 22,
              height: 150,
            }}
          >
            <span style={{ fontSize: 23, fontWeight: 600 }}>
              {action.label}
            </span>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                marginTop: 16,
              }}
            >
              {action.targets.map((target) => (
                <div
                  key={target.id}
                  style={{ display: "flex", alignItems: "center", gap: 5 }}
                >
                  {pictures.get(target.id) ? (
                    <img
                      src={pictures.get(target.id)!}
                      width={25}
                      height={25}
                      style={{ borderRadius: 13 }}
                    />
                  ) : null}
                  <span style={{ fontSize: 17 }}>{target.symbol}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <span style={{ fontSize: 16, marginTop: 18, color: "#526148" }}>
        {card.omittedActions
          ? `${card.omittedActions} more actions · Open the shared rule for the full graph.`
          : "Open the shared rule to review its complete connections."}
      </span>
      <span style={{ fontSize: 17, marginTop: "auto" }}>
        Not an active plan · Review settings before activating.
      </span>
    </div>,
    {
      width: WIDTH,
      height: HEIGHT,
      headers: {
        "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="oskren-rule.png"',
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
  return new Response(await response.arrayBuffer(), {
    headers: response.headers,
  });
}
