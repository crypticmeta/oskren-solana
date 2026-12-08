import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Wallet } from "@wallet-standard/base";
import { describe, expect, it, vi } from "vitest";
import {
  WalletConnection,
  type WalletConnectionProps,
} from "../src/components/wallet-connection";
import type { WalletDescriptor } from "../src/client/wallet";

function descriptor(
  name: string,
  icon = "data:image/png;base64,AA==",
): WalletDescriptor {
  return { name, icon, wallet: { name } as Wallet } as WalletDescriptor;
}
function render(overrides: Partial<WalletConnectionProps> = {}) {
  return renderToStaticMarkup(
    createElement(WalletConnection, {
      wallets: [descriptor("Phantom"), descriptor("Solflare")],
      discoveryReady: true,
      step: "choose",
      onConnect: vi.fn(),
      onRefresh: vi.fn(),
      onDisconnect: vi.fn(),
      onDone: vi.fn(),
      onDemo: vi.fn(),
      ...overrides,
    }),
  );
}

describe("wallet connection presentation boundaries", () => {
  it("keeps the chooser to actual wallet rows and the optional Demo action", () => {
    const html = render();
    expect(html).toContain('aria-label="Connect Phantom"');
    expect(html).toContain('src="data:image/png;base64,AA=="');
    expect(html).toContain("Try Demo");
    for (const removed of [
      "Detected",
      "Installed",
      "Available in this browser",
      "Your wallet. Your control.",
      "Sign a message to connect",
      "Don’t see your wallet?",
      "Solana</span>",
    ])
      expect(html).not.toContain(removed);
    expect(html).not.toContain("Sign in with Google");
  });

  it("keeps additional providers in a keyboard-accessible button disclosure", () => {
    const html = render({
      wallets: ["Phantom", "Solflare", "Backpack", "Zerion", "MPCVault"].map(
        (name) => descriptor(name),
      ),
    });
    expect(html).toContain("More wallets");
    expect(html).toContain('aria-label="Connect MPCVault"');
    expect(html).toContain('aria-label="Connect Zerion"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("<summary");
    expect(html).not.toContain("<details");
    const controlId = html.match(/aria-controls="([^"]+)"/)?.[1];
    expect(controlId).toBeTruthy();
    expect(html).toContain(`id="${controlId}"`);
    expect(html).toContain('hidden=""');
  });

  it("does not show extra wallet controls for a short list", () => {
    const html = render();
    expect(html).not.toContain("More wallets");
    expect(html).not.toContain('type="search"');
    expect(
      render({
        wallets: Array.from({ length: 7 }, (_, i) => descriptor(`Wallet ${i}`)),
      }),
    ).toContain('aria-label="Search wallets"');
  });

  it("distinguishes unfinished discovery from no available wallet", () => {
    const pending = render({ wallets: [], discoveryReady: false });
    expect(pending).toContain("Looking for wallets");
    expect(pending).not.toContain("No Solana wallet detected");
    const absent = render({ wallets: [], onRefreshWallets: vi.fn() });
    expect(absent).toContain("No Solana wallet detected");
    expect(absent).toContain("enable a Solana wallet extension");
    expect(absent).toContain('href="https://phantom.com/download"');
    expect(absent).toContain("Check again");
    expect(absent).not.toContain('aria-label="Connect Phantom"');
  });

  it("shows the current message-signing step without claiming balances are ready", () => {
    const html = render({
      step: "signing",
      selectedWallet: descriptor("Phantom"),
      onBack: vi.fn(),
    });
    expect(html).toContain("Sign once to verify this wallet.");
    expect(html).toContain("Back to wallets");
    expect(html).not.toContain("Refresh balances");
    expect(html).not.toContain("Load balances");
    expect(html).not.toContain("Your wallet. Your control.");
  });

  it("preserves verified identity when balance import failed without reconnecting", () => {
    const html = render({
      step: "error",
      selectedWallet: descriptor("Phantom"),
      walletAddress: "TestAddressNotARealWallet123456789",
      error: "Balances could not be loaded.",
      retryLabel: "Retry balance import",
      onRetry: vi.fn(),
    });
    expect(html).toContain("TestAddressNotARealWallet123456789");
    expect(html).toContain("Balances could not be loaded.");
    expect(html).toContain("Retry balance import");
    expect(html).not.toContain('aria-label="Connect Phantom"');
    expect(html).not.toContain("balances are ready");
  });

  it("preserves unfinished-plan restrictions in the connected state", () => {
    const html = render({
      step: "connected",
      walletAddress: "TestAddressNotARealWallet123456789",
      hasUnsettled: true,
      onViewPlans: vi.fn(),
    });
    expect(html).toContain("Finish or cancel the unfinished plan");
    expect(html).toContain("View plan");
    expect(html).toContain("Done");
    expect(html).not.toContain("Refresh balances");
    expect(html).not.toContain("Disconnect");
  });

  it("does not load remote provider icons or interpret provider names as markup", () => {
    const html = render({
      wallets: [
        descriptor(
          '<img src="bad" onerror="alert(1)">',
          "https://example.com/track.png",
        ),
      ],
    });
    expect(html).not.toContain('src="https://example.com/track.png"');
    expect(html).toContain("&lt;img");
    expect(html).not.toContain('<img src="bad"');
  });

  it("disables mutation controls during another workspace request", () => {
    const choose = render({ disabled: true });
    expect((choose.match(/disabled=""/g) || []).length).toBe(2);
    expect(choose).toContain('aria-busy="true"');
    const connected = render({
      step: "connected",
      walletAddress: "TestAddress",
      disabled: true,
    });
    expect((connected.match(/disabled=""/g) || []).length).toBe(2);
  });

  it("keeps the verified address bound to its provider after a different wallet attempt fails", () => {
    const html = render({
      step: "error",
      selectedWallet: descriptor("Solflare"),
      verifiedWallet: descriptor("Phantom"),
      walletAddress: "VERIFIED-ADDRESS-FOR-PROVIDER-A-ONLY",
      error: "Request declined.",
      onRetry: vi.fn(),
    });
    expect(html).toContain('aria-label="Verified wallet"');
    expect(html).toContain("Phantom");
    expect(html).not.toContain("Solflare");
    expect(html).toContain(
      "Wallet address: VERIFIED-ADDRESS-FOR-PROVIDER-A-ONLY",
    );
  });

  it("has a Done action after success, while refresh and disconnect remain secondary", () => {
    const html = render({
      step: "connected",
      verifiedWallet: descriptor("Phantom"),
      walletAddress: "VERIFIED-ADDRESS-FOR-UI-ONLY",
    });
    expect(html).toMatch(/class="wallet-primary-action"[^>]*>Done<\/button>/);
    expect(html).toMatch(
      /class="wallet-quiet-button"[^>]*>Refresh balances<\/button>/,
    );
    expect(html).toMatch(
      /class="wallet-quiet-button"[^>]*>Disconnect<\/button>/,
    );
  });

  it("provides one chooser recovery instead of duplicate actions for a lost provider", () => {
    const html = render({
      step: "error",
      selectedWallet: descriptor("Phantom"),
      errorAction: "choose",
      error: "Your wallet connection changed.",
      onRetry: vi.fn(),
      onBack: vi.fn(),
    });
    expect(html).toContain("Choose a wallet");
    expect(html).not.toContain("Choose another wallet");
    expect(html).not.toContain("Phantom");
  });

  it("requires status recovery before exposing another connection after an uncertain timeout", () => {
    const html = render({
      step: "error",
      recoveryPending: true,
      error: "Sign-in confirmation timed out.",
      onRetry: vi.fn(),
      onBack: vi.fn(),
    });
    expect(html).toContain("Check wallet status");
    expect(html).not.toContain("Choose another wallet");
    expect(html).not.toContain("Try again</button>");
  });

  it("announces recovery guidance calmly while preserving alerts for retryable failures", () => {
    for (const errorAction of ["check", "plans", "market", "choose"] as const) {
      const html = render({
        step: "error",
        errorAction,
        error: "Recovery is available.",
      });
      expect(html).toContain(
        'data-tone="neutral" role="status" aria-live="polite"',
      );
      expect(html).not.toContain('role="alert"');
    }
    expect(
      render({
        step: "error",
        error: "Request declined. Try again when ready.",
      }),
    ).toContain('data-tone="neutral" role="status"');
    expect(
      render({ step: "error", error: "Balance service unavailable." }),
    ).toContain('data-tone="danger" role="alert"');
  });

  it("shows distinct preparation and reconnection status without duplicating provider identity", () => {
    expect(render({ step: "preparing" })).toContain(
      "Preparing your sign-in message",
    );
    const html = render({
      step: "reconnecting",
      selectedWallet: descriptor("Solflare"),
      verifiedWallet: descriptor("Phantom"),
      walletAddress: "VERIFIED-ADDRESS-FOR-UI-ONLY",
    });
    expect(html).toContain("Checking your wallet status");
    expect(html).not.toContain("Solflare");
    expect((html.match(/Phantom/g) || []).length).toBe(1);
  });

  it("keeps the waiting announcement outside the busy identity subtree", () => {
    const html = render({
      step: "verifying",
      selectedWallet: descriptor("Phantom"),
    });
    const openTags: { tag: string; busy: boolean }[] = [];
    const voidTags = new Set([
      "area",
      "base",
      "br",
      "col",
      "embed",
      "hr",
      "img",
      "input",
      "link",
      "meta",
      "param",
      "source",
      "track",
      "wbr",
      "path",
      "circle",
    ]);
    let statuses = 0;
    for (const match of html.matchAll(/<\/?([a-z][a-z0-9]*)\b[^>]*>/gi)) {
      const [markup, tag] = match;
      if (markup.startsWith("</")) {
        const index = openTags.map((item) => item.tag).lastIndexOf(tag);
        if (index >= 0) openTags.splice(index);
        continue;
      }
      if (/role="status"/.test(markup)) {
        statuses += 1;
        expect(openTags.some((item) => item.busy)).toBe(false);
      }
      if (!voidTags.has(tag) && !markup.endsWith("/>"))
        openTags.push({ tag, busy: /aria-busy="true"/.test(markup) });
    }
    expect(statuses).toBe(1);
  });

  it("offers wallet-browser links only in the supplied mobile no-wallet state", () => {
    const html = render({
      wallets: [],
      mobileLinks: [
        { name: "Phantom", href: "https://phantom.com/ul/browse/fixture" },
        { name: "Solflare", href: "https://solflare.com/ul/v1/browse/fixture" },
      ],
    });
    expect(html).toContain("Open Phantom");
    expect(html).toContain("Open Solflare");
    expect(html).not.toContain("Get Phantom");
    expect(html).not.toContain("Detected");
  });
});
