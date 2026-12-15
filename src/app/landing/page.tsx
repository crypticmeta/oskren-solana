import type { Metadata } from "next";
import { LandingPage } from "@/components/landing-page";

export const metadata: Metadata = {
  metadataBase: new URL("https://oskren.space"),
  title: "Oskren — Live entry and exit rules for Solana",
  description:
    "Build automatic entry and exit rules for Solana. Approve your trading allocation and refundable execution reserve once, then let your plan monitor conditions.",
  alternates: { canonical: "https://oskren.space/" },
  robots: {
    index: true,
    follow: true,
    "max-image-preview": "large",
  },
  openGraph: {
    title: "Oskren — Set the rule. Let it run.",
    description:
      "Choose what to buy or sell on Solana, set your conditions, and approve funding once. Your plan runs while you’re away.",
    url: "https://oskren.space/",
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
    title: "Oskren — Live entry and exit rules for Solana",
    description:
      "Choose what to buy or sell on Solana, set your conditions, and approve funding once, including a refundable SOL execution reserve.",
    images: [
      {
        url: "https://oskren.space/social/oskren-preview-v2.png",
        alt: "Oskren visual trading rules: a blue Signal, an amber Condition, and green Buy and red Sell actions for Solana.",
      },
    ],
  },
};

// Describe the visible product without inventing pricing, ratings or reviews.
const structuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": "https://oskren.space/#website",
      name: "Oskren",
      url: "https://oskren.space/",
      inLanguage: "en",
      description:
        "Visual entry and exit rules for Solana tokens, with live market data and owner-authorised automatic execution.",
      sameAs: ["https://x.com/oskrendotspace"],
      about: { "@id": "https://oskren.space/#application" },
    },
    {
      "@type": "WebApplication",
      "@id": "https://oskren.space/#application",
      name: "Oskren",
      url: "https://app.oskren.space/",
      applicationCategory: "FinanceApplication",
      operatingSystem: "Any",
      inLanguage: "en",
      image: "https://oskren.space/social/oskren-preview-v2.png",
      description:
        "Build automatic entry and exit rules for Solana tokens using live CoinGecko observations, owner-controlled trading vaults and prepaid execution reserves.",
      sameAs: ["https://x.com/oskrendotspace"],
      featureList: [
        "Visual entry and exit rules for Solana",
        "Owner-approved funding for automatic trades",
        "Live CoinGecko price conditions",
        "Refundable SOL execution reserves",
        "Shareable rule templates and downloadable PNG cards",
      ],
    },
  ],
};

export default function Page() {
  return (
    <>
      <script
        id="oskren-structured-data"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(structuredData).replace(/</g, "\\u003c"),
        }}
      />
      <LandingPage />
    </>
  );
}
