import React from "react";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { ImageResponse } from "next/og";

const directory = "/tmp/oskren-account-refresh";
await mkdir(directory, { recursive: true });
const logo = await readFile(
  new URL(
    "../public/brand/oskren/oskren-logo-transparent-256.png",
    import.meta.url,
  ),
);
const mark = `data:image/png;base64,${logo.toString("base64")}`;
const avatar = new ImageResponse(
  <div
    style={{
      width: "100%",
      height: "100%",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      background: "#f5f5e9",
    }}
  >
    <img src={mark} width={280} height={280} />
  </div>,
  { width: 400, height: 400 },
);
const header = new ImageResponse(
  <div
    style={{
      width: "100%",
      height: "100%",
      display: "flex",
      flexDirection: "column",
        padding: "65px 75px 45px 420px",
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
      <span style={{ fontSize: 65, fontWeight: 700, letterSpacing: -1 }}>
        Oskren
      </span>
      <span style={{ fontSize: 23, color: "#526049" }}>oskren.space</span>
    </div>
    <span style={{ fontSize: 44, marginTop: 12, letterSpacing: -1 }}>
      Entry and exit rules for Solana.
    </span>
    <div
      style={{ display: "flex", alignItems: "center", gap: 18, marginTop: 35 }}
    >
      {[
        { text: "Signal", color: "#e1eaf1", border: "#9fb6c7" },
        { text: "Condition", color: "#f0e8cc", border: "#bcaa70" },
        { text: "Entry / Exit", color: "#e2eacb", border: "#a4b880" },
      ].map((block, index) => (
        <React.Fragment key={block.text}>
          {index > 0 && <span style={{ fontSize: 28 }}>→</span>}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: block.color,
              border: `1px solid ${block.border}`,
              borderRadius: 15,
              width: 260,
              height: 83,
              fontSize: 29,
            }}
          >
            {block.text}
          </div>
        </React.Fragment>
      ))}
    </div>
    <span style={{ fontSize: 24, marginTop: 29, color: "#526049" }}>
      Live data. Simulated Demo. Wallet-approved Live.
    </span>
  </div>,
  { width: 1500, height: 500 },
);
await writeFile(
  `${directory}/oskren-avatar.png`,
  new Uint8Array(await avatar.arrayBuffer()),
);
await writeFile(
  `${directory}/oskren-header.png`,
  new Uint8Array(await header.arrayBuffer()),
);
console.log(
  "Created Oskren account avatar (400 × 400) and header (1500 × 500).",
);
