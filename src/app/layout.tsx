import type { Metadata } from "next";
import "./globals.css";
import "@/components/theme.css";
import { ThemeInit } from "./theme-init";
import { Analytics } from "@/components/analytics";

export const metadata: Metadata = {
  metadataBase: new URL("https://app.oskren.space"),
  title: "Oskren — Solana entry and exit rule builder",
  description:
    "Set conditions for Solana buys and sells. Approve a plan’s funding once for automatic execution, with a refundable SOL execution reserve.",
  applicationName: "Oskren",
  robots: { index: false, follow: false },
  icons: { icon: "/brand/oskren/oskren-logo-transparent-256.png" },
  openGraph: {
    title: "Oskren — Solana entry and exit rule builder",
    description:
      "Choose a signal and conditions for automatic Solana buys and sells. Approve funding once, including a refundable SOL execution reserve.",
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
      "Choose a signal and conditions for automatic Solana buys and sells. Approve funding once, including a refundable SOL execution reserve.",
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
