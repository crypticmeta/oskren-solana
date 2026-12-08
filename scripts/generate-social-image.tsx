import React from "react";
import { readFile, writeFile } from "node:fs/promises";
import { ImageResponse } from "next/og";

// A static public card: no wallet state, market requests or runtime rendering.
// Versioned output keeps previously published preview URLs available.
const logo = await readFile(
  new URL(
    "../public/brand/oskren/oskren-logo-transparent-256.png",
    import.meta.url,
  ),
);
const card = new ImageResponse(
  <div
    style={{
      width: "100%",
      height: "100%",
      display: "flex",
      flexDirection: "column",
      background: "#f5f5e9",
      color: "#273824",
      padding: "36px 48px",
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
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <img
          src={`data:image/png;base64,${logo.toString("base64")}`}
          width={52}
          height={52}
        />
        <span style={{ fontSize: 36, fontWeight: 700 }}>Oskren</span>
      </div>
      <span style={{ fontSize: 22, color: "#526049" }}>oskren.space</span>
    </div>
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        marginTop: 23,
        marginBottom: 25,
        fontSize: 53,
        lineHeight: 1.1,
        fontWeight: 700,
        letterSpacing: -1.3,
      }}
    >
      <span>Your signal. Buy, sell, or both.</span>
      <span>Real Solana swaps. Your approval.</span>
    </div>
    <div style={{ display: "flex", alignItems: "center", gap: 13 }}>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: 330,
          height: 206,
          padding: "24px",
          borderRadius: 18,
          background: "#e1eaf1",
          border: "1px solid #9fb6c7",
          color: "#254b68",
        }}
      >
        <span style={{ fontSize: 15, letterSpacing: 1.5, marginBottom: 24 }}>
          01 SIGNAL
        </span>
        <span style={{ fontSize: 30, fontWeight: 700 }}>Choose a token</span>
        <span style={{ fontSize: 24, marginTop: 9 }}>Watch its live price</span>
      </div>
      <span style={{ fontSize: 28, color: "#536449" }}>→</span>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: 330,
          height: 206,
          padding: "24px",
          borderRadius: 18,
          background: "#f0e8cc",
          border: "1px solid #bcaa70",
          color: "#72510f",
        }}
      >
        <span style={{ fontSize: 15, letterSpacing: 1.5, marginBottom: 24 }}>
          02 CONDITION
        </span>
        <span style={{ fontSize: 30, fontWeight: 700 }}>Set a price</span>
        <span style={{ fontSize: 24, marginTop: 9 }}>At or above / below</span>
      </div>
      <span style={{ fontSize: 28, color: "#536449" }}>→</span>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: 350,
          height: 206,
          gap: 12,
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            height: 97,
            padding: "14px 20px",
            borderRadius: 14,
            background: "#dcebdc",
            border: "1px solid #91b19a",
            color: "#204c32",
          }}
        >
          <span style={{ fontSize: 15, letterSpacing: 1.5, marginBottom: 7 }}>
            BUY · ENTRY
          </span>
          <span style={{ fontSize: 25, fontWeight: 700 }}>
            Spend your USDC budget
          </span>
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            height: 97,
            padding: "14px 20px",
            borderRadius: 14,
            background: "#fee2e2",
            border: "1px solid #dc8b8b",
            color: "#991b1b",
          }}
        >
          <span style={{ fontSize: 15, letterSpacing: 1.5, marginBottom: 7 }}>
            SELL · EXIT
          </span>
          <span style={{ fontSize: 25, fontWeight: 700 }}>
            Sell a chosen percentage
          </span>
        </div>
      </div>
    </div>
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 9,
        marginTop: "auto",
        borderTop: "1px solid #c8cfbb",
        paddingTop: 18,
      }}
    >
      <span style={{ fontSize: 23, fontWeight: 700 }}>
        Connect your wallet. Review and approve each swap.
      </span>
      <span style={{ fontSize: 19, color: "#526049" }}>
        Live prices from CoinGecko · Practice first with simulated Demo trades
      </span>
    </div>
  </div>,
  { width: 1200, height: 630 },
);
const output = new URL(
  "../public/social/oskren-preview-v2.png",
  import.meta.url,
);
const bytes = new Uint8Array(await card.arrayBuffer());
await writeFile(output, bytes);
console.log(`Wrote Oskren preview v2: 1200 × 630 PNG, ${bytes.length} bytes`);
