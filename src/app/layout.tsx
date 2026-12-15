import type { Metadata } from "next";
import "./globals.css";
import "@/components/theme.css";
import { ThemeInit } from "./theme-init";
import { Analytics } from "@/components/analytics";

export const metadata: Metadata = {
  metadataBase: new URL("https://app.oskren.space"),
  title: "Oskren — Solana entry and exit rule builder",
  description:
    "Build visual entry and exit rules for Solana. Use live prices and approve real swaps in your wallet, or explore with simulated Demo trades.",
  applicationName: "Oskren",
  robots: { index: false, follow: false },
  icons: { icon: "/brand/oskren/oskren-logo-transparent-256.png" },
  openGraph: {
    title: "Oskren — Solana entry and exit rule builder",
    description:
      "Choose a signal, set a price condition, and decide what to buy, sell, or both. Approve real swaps in your wallet, or try simulated Demo trades.",
    url: "https://app.oskren.space/",
    siteName: "Oskren",
    type: "website",
    images: [
      {
        url: "https://oskren.space/social/oskren-preview-v2.png",
        width: 1200,
        height: 630,
        type: "image/png",
        alt: "Oskren visual trading rules: a blue Signal, an amber Condition, and green Buy and red Sell actions for Solana.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    site: "@oskrendotspace",
    creator: "@crypticmetadev",
    title: "Oskren — Solana entry and exit rule builder",
    description:
      "Choose a signal, set a price condition, and decide what to buy, sell, or both. Approve real swaps in your wallet, or try simulated Demo trades.",
    images: [
      {
        url: "https://oskren.space/social/oskren-preview-v2.png",
        alt: "Oskren visual trading rules: a blue Signal, an amber Condition, and green Buy and red Sell actions for Solana.",
      },
    ],
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <ThemeInit />
      </head>
      <body>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
