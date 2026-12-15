import type { Metadata } from "next";
import { LandingPage } from "@/components/landing-page";

export const metadata: Metadata = {
  metadataBase: new URL("https://oskren.space"),
  title: "Oskren — Live entry and exit rules for Solana",
  description:
    "Build visual entry and exit rules for Solana. Set a price condition, watch live CoinGecko data and approve each real swap in your wallet. Demo is also available.",
  alternates: { canonical: "https://oskren.space/" },
  robots: {
    index: true,
    follow: true,
    "max-image-preview": "large",
  },
  openGraph: {
    title: "Oskren — Set the signal. Approve the trade.",
    description:
      "Choose what to buy, sell, or both on Solana, set your price condition and approve each real swap in your wallet. Explore the rules in Demo before moving funds.",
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
      "Choose what to buy, sell, or both on Solana, set your price condition and approve each real swap in your wallet. Demo is also available.",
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
        "Build visual entry and exit rules for Solana tokens. Set a price condition, watch live CoinGecko data and approve each real swap in your wallet. Live is in beta; simulated Demo trades are also available.",
      sameAs: ["https://x.com/oskrendotspace"],
      featureList: [
        "Visual entry and exit rules for Solana",
        "Wallet-approved Live swaps in beta",
        "Live CoinGecko price conditions",
        "Optional simulated Demo trades",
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
